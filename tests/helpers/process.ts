import { execFile } from "node:child_process"
import type { ExecFileException } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const exec = promisify(execFile)

export interface CLIResult {
  exitCode: number
  stdout: string
  stderr: string
}

export async function runProcess(
  binary: string, args: string[], timeoutMs = 15_000,
): Promise<CLIResult> {
  try {
    const { stdout, stderr } = await exec(binary, args, {
      // Test deadlines must hold even when the child handles SIGTERM.
      encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024,
    })
    return { exitCode: 0, stdout, stderr }
  } catch (error) {
    const failure = error as ExecFileException & { stdout: string; stderr: string }
    if (typeof failure.code === "number" && !failure.killed && !failure.signal) {
      return { exitCode: failure.code, stdout: failure.stdout, stderr: failure.stderr }
    }
    throw new Error(`Could not execute ${binary} ${args.join(" ")} (launch, timeout, signal, or output limit)`, { cause: error })
  }
}

export async function buildCLI() {
  const directory = await mkdtemp(join(tmpdir(), "pmrest-cli-test-"))
  const binary = join(directory, process.platform === "win32" ? "prosemirror-rest.exe" : "prosemirror-rest")
  const close = () => rm(directory, { recursive: true, force: true })
  try {
    const result = await runProcess("go", [
      "-C", fileURLToPath(new URL("../../packages/cli", import.meta.url)),
      "build", "-o", binary, "./cmd/prosemirror-rest",
    ], 90_000)
    if (result.exitCode !== 0) throw new Error(`Go CLI build failed:\n${result.stderr}`)
    return { binary, close }
  } catch (error) {
    await close()
    throw error
  }
}
