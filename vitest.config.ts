import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

const cores = availableParallelism();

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
          // Nearly every test is a browser, and more of them than cores would starve each other.
          maxWorkers: Math.ceil(cores / 5),
          maxConcurrency: Math.min(5, Math.ceil(cores / 2)),
        },
}));
