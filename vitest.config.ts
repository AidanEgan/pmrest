import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@pmrest/tools-basic/tables",
        replacement: fileURLToPath(
          new URL("./packages/tools-basic/src/tables.ts", import.meta.url),
        ),
      },
      {
        find: "@pmrest/tools-basic/lists",
        replacement: fileURLToPath(new URL("./packages/tools-basic/src/lists.ts", import.meta.url)),
      },
      {
        find: "@pmrest/tools-basic/nodes",
        replacement: fileURLToPath(new URL("./packages/tools-basic/src/nodes.ts", import.meta.url)),
      },
      {
        find: "@pmrest/tools-basic/marks",
        replacement: fileURLToPath(new URL("./packages/tools-basic/src/marks.ts", import.meta.url)),
      },
      {
        find: "@pmrest/core/protocol",
        replacement: fileURLToPath(new URL("./packages/core/src/protocol.ts", import.meta.url)),
      },
      {
        find: "@pmrest/core",
        replacement: fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)),
      },
      {
        find: "@pmrest/server-vanilla",
        replacement: fileURLToPath(
          new URL("./packages/server-vanilla/src/index.ts", import.meta.url),
        ),
      },
    ],
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 90_000,
    watchTriggerPatterns: [
      {
        pattern: /packages\/cli\/.*(?:\.go|go\.mod|go\.sum)$/,
        testsToRun: () => ["./tests/integration/cli.test.ts"],
      },
      {
        pattern: /protocol\/fixtures\/.*\.json$/,
        testsToRun: () => ["./tests/unit/protocol.test.ts"],
      },
    ],
  },
})
