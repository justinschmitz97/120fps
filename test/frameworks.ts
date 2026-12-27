import { exec, execSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { lineOf, reportsOf } from "./files.js";

const REPOSITORY = path.join(import.meta.dirname, "..");

/** Per project in frameworks/: its slow component, and the file of the slow function that one calls. */
const PROJECTS: Record<string, [component: string, slowFunction: string]> = {
  "next-app": ["src/components/Slow.tsx", "src/lib/total.ts"],
  "next-pages": ["src/components/Slow.js", "src/lib/total.js"],
  nuxt: ["app/components/Slow.vue", "app/composables/total.ts"],
  "astro-react": ["src/components/Slow.tsx", "src/lib/total.ts"],
  "tanstack-start": ["src/components/Slow.tsx", "src/lib/total.ts"],
  "react-router": ["app/components/Slow.tsx", "app/lib/total.ts"],
  "preact-vite": ["src/components/Slow.tsx", "src/lib/total.ts"],
  lit: ["src/components/Slow.ts", "src/lib/total.ts"],
  solid: ["src/components/Slow.tsx", "src/lib/total.ts"],
  svelte: ["src/lib/Slow.svelte", "src/lib/total.ts"],
  angular: ["src/app/Slow.ts", "src/app/total.ts"],
  "angular-17": ["src/app/Slow.ts", "src/app/total.ts"],
  "webpack-react": ["src/components/Slow.tsx", "src/lib/total.ts"],
};

const work = mkdtempSync(path.join(tmpdir(), "120fps-frameworks-"));
let tarball: string;

beforeAll(() => {
  execSync(`npm pack --pack-destination "${work}"`, { cwd: REPOSITORY, stdio: "pipe" });
  tarball = path.join(work, readdirSync(work)[0]!);
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

// CI sets PROJECT, so that every project has a job of its own.
it.each(process.env.PROJECT ? [process.env.PROJECT] : Object.keys(PROJECTS))(
  "measures %s with the packed package",
  async (name) => {
    const [slow, slowFunction] = PROJECTS[name]!;
    const fast = slow.replace("Slow", "Fast");
    const root = path.join(work, name);
    cpSync(path.join(import.meta.dirname, "frameworks", name), root, { recursive: true });
    for (const command of ["ci", `install --no-save "${tarball}"`])
      execSync(`npm ${command} --no-audit --no-fund`, { cwd: root, stdio: "pipe" });

    const { code, reports } = reportsOf(
      await new Promise((resolve) =>
        exec(`npx --no-install 120fps ${slow} ${fast} --json`, { cwd: root }, (error, stdout, stderr) =>
          resolve({ code: error?.code ?? 0, stdout, stderr, output: stderr }),
        ),
      ),
    );
    expect(
      reports.map(({ file, verdict }) => [file, verdict]),
      JSON.stringify(reports),
    ).toEqual([
      [slow, "fail"],
      [fast, "pass"],
    ]);
    expect(reports[0]!.findings).toContainEqual(
      expect.objectContaining({
        // Its busiest call may follow, depending on where the samples fell.
        title: expect.stringMatching(/^total is slow/),
        at: expect.objectContaining({
          file: slowFunction,
          line: lineOf(path.join(root, slowFunction), "while ("),
        }),
      }),
    );
    expect(code).toBe(1);
  },
);
