import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Report } from "../src/types.js";

const CLI = path.join(import.meta.dirname, "../dist/bin.js");

/** Two test runs at the same time must not delete each other's files. setup.ts imports this first, the workers inherit it. */
const RUN = (process.env.TEST_RUN ??= String(process.pid));
/** Below the repository, so that packages resolve from there; setup.ts removes it after the run. */
export const SCRATCH = path.join(import.meta.dirname, ".tmp", RUN);
/** For Vue sources: `vue` has to resolve from them. */
export const VUE_SCRATCH = path.join(import.meta.dirname, "fixtures/vue/.tmp", RUN);

export function write(root: string, files: Record<string, string>): string {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

export function tempDir(files: Record<string, string>, parent = SCRATCH): string {
  mkdirSync(parent, { recursive: true });
  return write(mkdtempSync(path.join(parent, "case-")), files);
}

interface Result {
  code: unknown;
  stdout: string;
  stderr: string;
}

/** The built command line as a user starts it. */
export function run(cwd: string, args: string[], { env = {}, timeout = 500_000 } = {}): Promise<Result> {
  const { GITHUB_STEP_SUMMARY: _, ...inherited } = process.env;
  return new Promise((resolve) =>
    execFile(
      process.execPath,
      [CLI, ...args],
      { cwd, env: { ...inherited, ...env }, timeout },
      (error, stdout, stderr) =>
        resolve({
          code: error?.code ?? 0,
          stdout,
          stderr: error?.killed ? `${stderr}Killed: still running after ${timeout / 1000} s.` : stderr,
        }),
    ),
  );
}

export function reportsOf({ code, stdout, stderr }: Result): { code: unknown; reports: Report[] } {
  try {
    return { code, reports: JSON.parse(stdout) };
  } catch {
    throw new Error(`no report, exit ${code}: ${stderr}${stdout}`);
  }
}

export const measure = async (cwd: string, ...args: string[]) => reportsOf(await run(cwd, [...args, "--json"]));

export function lineOf(file: string, text: string): number {
  return (
    readFileSync(file, "utf8")
      .split("\n")
      .findIndex((line) => line.includes(text)) + 1
  );
}

/** For the message of an assertion that only compares a part of the report. */
export const reasons = ({ error, findings, notes, untried }: Report) =>
  JSON.stringify({ error, findings, notes, untried });

/** What a reader needs from each finding: what kind, and where. */
export const causes = ({ findings }: Report) => findings.map(({ id, at }) => `${id} ${at && `${at.file}:${at.line}`}`);
