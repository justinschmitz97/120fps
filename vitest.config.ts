import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => ({
  test:
    mode === "frameworks"
      ? // Installs the packed package into projects from the registry, so it is not part of the normal run.
        { include: ["test/frameworks.ts"], testTimeout: 600_000, hookTimeout: 600_000 }
      : {
          include: ["test/*.test.ts"],
          globalSetup: "test/setup.ts",
          testTimeout: 120_000,
          hookTimeout: 120_000,
          // Per file, and every one of these is a browser: more than half the cores starves them.
          maxConcurrency: Math.min(5, Math.ceil(availableParallelism() / 2)),
        },
}));
