import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Report } from "../src/types.js";

export const CLI = path.join(import.meta.dirname, "../dist/bin.js");
export const FIXTURES = path.join(import.meta.dirname, "fixtures");

/** Two test runs at the same time must not delete each other's files. setup.ts imports this first, the workers inherit it. */
const RUN = (process.env.TEST_RUN ??= String(process.pid));
/** Below the repository, so that packages resolve from there; setup.ts removes it after the run. */
export const SCRATCH = path.join(import.meta.dirname, ".tmp", RUN);
/** Where no folder above has any packages. */
export const OUTSIDE = path.join(tmpdir(), `120fps-test-${RUN}`);

export type Files = Record<string, string>;

export function write(root: string, files: Files): string {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

export function tempDir(files: Files, parent = SCRATCH): string {
  mkdirSync(parent, { recursive: true });
  // The top of a repository of its own: else 120fps would look into the files of all tests that run beside it.
  const top: Files = parent === SCRATCH ? { ".git/HEAD": "ref: refs/heads/main\n" } : {};
  return write(mkdtempSync(path.join(parent, "case-")), { ...top, ...files });
}

export const manifest = (dependencies: Files, rest: object = {}) => JSON.stringify({ dependencies, ...rest });
export const REACT = { "package.json": manifest({ react: "*", "react-dom": "*" }) };

/** The same files one folder further down. */
export const at = (folder: string, files: Files): Files =>
  Object.fromEntries(Object.entries(files).map(([file, text]) => [`${folder}/${file}`, text]));

export const installed = (name: string, code: string, rest: object = { type: "module", exports: "./index.js" }) =>
  at(`node_modules/${name}`, { "package.json": JSON.stringify({ name, ...rest }), "index.js": code });

const IDENTITY = ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"];

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", [...IDENTITY, ...args], { cwd, encoding: "utf8", stdio: "pipe" });

export function commitAll(cwd: string): string {
  git(cwd, "init", "-q", "-b", "main");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", "base");
  return cwd;
}

interface Result {
  code: unknown;
  stdout: string;
  stderr: string;
  output: string;
}

/** Code that runs in the process of 120fps before its own. */
export const preload = (code: string) => ({
  NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(code)}`,
});

/** The built command line as a user starts it. */
export function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<Result> {
  const { GITHUB_STEP_SUMMARY: _, ...inherited } = process.env;
  return new Promise((resolve) =>
    execFile(process.execPath, [CLI, ...args], { cwd, env: { ...inherited, ...env } }, (error, stdout, stderr) => {
      const code = error?.code ?? 0;
      resolve({ code, stdout, stderr, output: `exit ${code}\n${stderr}${stdout}` });
    }),
  );
}

/** True or not, it says nothing about the component, and the tests keep the machine busy by themselves. */
const IS_ABOUT_MACHINE = /^The processor was over 90 % in use/;

export function reportsOf({ code, stdout, output }: Result) {
  let reports: Report[];
  try {
    reports = JSON.parse(stdout);
  } catch {
    throw new Error(`no report, ${output}`);
  }
  if (process.env.DUMP)
    for (const r of reports)
      appendFileSync(
        process.env.DUMP,
        `${r.file} ${r.environment?.deviceFactor} ${r.metrics.map((m) => `${m.name}=${m.total}`).join(" ")}\n`,
  for (const report of reports) report.notes = report.notes.filter((note) => !IS_ABOUT_MACHINE.test(note));
  return { code, output, reports };
}

export const measure = async (cwd: string, ...args: string[]) => reportsOf(await run(cwd, [...args, "--json"]));

export const byName = <Named extends { file: string }>(reports: Named[]) =>
  reports.toSorted((a, b) => a.file.localeCompare(b.file));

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

/** What a reader sees of a component besides its numbers. */
export const shown = ({ file, verdict, error, notes }: Report) =>
  [
    `${file} ${verdict}`,
    error && `${error.message}${error.at ? ` at ${error.at.file}:${error.at.line}` : ""} → ${error.fix}`,
    ...notes.filter((note) => !/varies by/.test(note)),
  ].filter(Boolean);
