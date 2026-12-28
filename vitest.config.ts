import { availableParallelism } from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { SIDE_BY_SIDE } from "./test/turns.js";

const cores = availableParallelism();

/** On GitHub's Mac, the slowest machine, so that all parts of a split run take equally long. */
const SECONDS: Record<string, number> = {
  causes: 450,
  versions: 284,
  page: 243,
  "old-files": 227,
  build: 167,
  mcp: 151,
  interactions: 138,
  browser: 103,
  around: 84,
  advice: 84,
  scenes: 77,
  hang: 68,
  data: 63,
  report: 50,
};
const secondsOf = ({ moduleId }: TestSpecification) => SECONDS[path.basename(moduleId, ".test.ts")] ?? 10;

/** Vitest itself puts as many files into each part, whatever they take. */
class EvenParts extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const parts = Array.from({ length: count }, () => ({ seconds: 0, files: [] as TestSpecification[] }));
    const byName = files.toSorted((a, b) => a.moduleId.localeCompare(b.moduleId));
    for (const file of byName.toSorted((a, b) => secondsOf(b) - secondsOf(a))) {
      const shortest = parts.reduce((least, part) => (part.seconds < least.seconds ? part : least));
      shortest.seconds += secondsOf(file);
      shortest.files.push(file);
    }
    return parts[index - 1]!.files;
  }
}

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
          maxConcurrency: SIDE_BY_SIDE,
          sequence: { sequencer: EvenParts },
        },
}));
