import { execFile } from "node:child_process"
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
  binary: string,
  args: string[],
  timeoutMs = 15_000,
  input?: string,
): Promise<CLIResult> {
  try {
    const running = exec(binary, args, {
      // Test deadlines must hold even when the child handles SIGTERM.
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      maxBuffer: 4 * 1024 * 1024,
    })
    let inputFailure: Error | undefined
    running.child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      // An early CLI rejection may close stdin before the batch is fully written.
      if (error.code !== "EPIPE") inputFailure = error
    })
    running.child.stdin?.end(input)
    const { stdout, stderr } = await running
    if (inputFailure) throw inputFailure
    return { exitCode: 0, stdout, stderr }
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "number" &&
      !("killed" in error && error.killed) &&
      !("signal" in error && error.signal) &&
      "stdout" in error &&
      typeof error.stdout === "string" &&
      "stderr" in error &&
      typeof error.stderr === "string"
    ) {
      return { exitCode: error.code, stdout: error.stdout, stderr: error.stderr }
    }
    throw new Error(
      `Could not execute ${binary} ${args.join(" ")} (launch, timeout, signal, or output limit)`,
      { cause: error },
    )
  }
}

export async function buildCLI() {
  const directory = await mkdtemp(join(tmpdir(), "pmrest-cli-test-"))
  const binary = join(directory, process.platform === "win32" ? "pmrest.exe" : "pmrest")
  const close = () => rm(directory, { recursive: true, force: true })
  try {
    const result = await runProcess(
      "go",
      [
        "-C",
        fileURLToPath(new URL("../../packages/cli", import.meta.url)),
        "build",
        "-o",
        binary,
        "./cmd/pmrest",
      ],
      90_000,
    )
    if (result.exitCode !== 0) throw new Error(`Go CLI build failed:\n${result.stderr}`)
    return { binary, close }
  } catch (error) {
    await close()
    throw error
  }
}
