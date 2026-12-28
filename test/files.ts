import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Report } from "../src/types.js";
import { inTurn } from "./turns.js";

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
    // Not `join`: from another drive, a relative path is an absolute one.
    const file = path.resolve(root, name);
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

/** Stands in for Tailwind: names like \`on-red\` are its classes, and each sets a variable of that name on the page. */
const TAILWIND = `const { readdirSync, readFileSync } = require("node:fs"); const path = require("node:path");
exports.namesIn = (text) => text.match(/\\bon-\\w+/g) ?? [];
exports.sheet = (names) => names.map((name) => "body { --" + name + ": 1 }").join("\\n");
exports.Scanner = class {
  constructor({ sources: [{ base }, ...others] }) {
    const left = others.filter(({ negated }) => negated).map((one) => path.join(one.base, one.pattern));
    const files = readdirSync(base).map((name) => path.join(base, name));
    this.files = files.filter((file) => file.endsWith("x") && !left.includes(file));
  }
  scan() { return this.scanFiles(this.files.map((file) => ({ content: readFileSync(file, "utf8") }))); }
  scanFiles(files) { return files.flatMap(({ content }) => exports.namesIn(content)); }
};
exports.compile = async (css, { base, onDependency }) => {
  const imported = [...css.matchAll(/@import "(\\..*?)"/g)].map(([, name]) => path.join(base, name));
  imported.forEach(onDependency);
  const found = imported.map((file) => require("node:fs").readFileSync(file, "utf8"));
  return { root: null, sources: [], build: (names) => [...found, exports.sheet(names)].join("\\n") };
};`;
const PLUGIN = `const { namesIn, sheet } = require("./index.js"); const { readFileSync } = require("node:fs");
module.exports = (given) => ({ postcssPlugin: "tailwindcss", AtRule: { tailwind(rule) {
  const { content } = given?.content ? given : require(process.cwd() + "/tailwind.config.js");
  rule.replaceWith(sheet((content.files ?? content).flatMap((one) => namesIn(one.raw ?? readFileSync(one, "utf8")))));
} } });`;
const packed = (name: string, version: string, main: string) =>
  at(`node_modules/${name}`, { "package.json": JSON.stringify({ version, main }), "index.js": TAILWIND });
/** As Vite and Next.js projects have it, by its major version. */
export const TAILWINDS: Record<string, Files> = {
  3: {
    ...packed("tailwindcss", "3.4.0", "./plugin.js"),
    "node_modules/tailwindcss/plugin.js": PLUGIN,
    "node_modules/tailwindcss/loadConfig.js": "module.exports = require;",
    "tailwind.config.js": `module.exports = { content: ["./Card.tsx"] };`,
    "postcss.config.cjs": "module.exports = { plugins: { tailwindcss: {} } };",
    "main.css": "@tailwind utilities;",
    "main.tsx": `import "./main.css";`,
  },
  4: {
    ...["tailwindcss", "@tailwindcss/vite", "@tailwindcss/node", "@tailwindcss/oxide"].reduce(
      (all, name) => ({ ...all, ...packed(name, "4.0.0", "./index.js") }),
      {},
    ),
    "main.css": `@import "tailwindcss";`,
    "main.tsx": `import "./main.css";`,
  },
};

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

/** Changes the driver of the browser before 120fps gets it; `context` is a new page's, `first` runs before a start and `early` before all else. */
export const driving = (change: string, early = "", first = "") =>
  preload(
    `import { createRequire } from "node:module"; ${early} const { chromium } = createRequire(${JSON.stringify(CLI)})("playwright-core");
const launch = chromium.launch; chromium.launch = async function (options) {
  ${first}
  const browser = await launch.call(this, options); const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => { const context = await newContext(options); ${change} return context; }; return browser; };`,
  );

/** The built command line as a build log shows it; with an empty `CI` as a coding agent sees it. */
export function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<Result> {
  const { GITHUB_STEP_SUMMARY: _, ...inherited } = process.env;
  const options = { cwd, env: { ...inherited, CI: "1", ...env } };
  const start = () =>
    new Promise<Result>((resolve) =>
      execFile(process.execPath, [CLI, ...args], options, (error, stdout, stderr) => {
        const code = error?.code ?? 0;
        resolve({ code, stdout, stderr, output: `exit ${code}\n${stderr}${stdout}` });
      }),
    );
  return inTurn(start);
}

export function reportsOf({ code, stdout, output }: Result) {
  let reports: Report[];
  try {
    reports = JSON.parse(stdout);
  } catch {
    throw new Error(`no report, ${output}`);
  }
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

/** Without what a slower or busier machine adds to any report. */
export const onEveryMachine = (notes: string[]) =>
  notes.filter(
    (note) =>
      !/varies by .* from round to round|^Close to budget, |^Other programs kept |^Fonts did not load within/.test(
        note,
      ),
  );

/** What a reader sees of a component besides its numbers. */
export const shown = ({ file, verdict, error, notes }: Report) =>
  [
    `${file} ${verdict}`,
    error && `${error.message}${error.at ? ` at ${error.at.file}:${error.at.line}` : ""} → ${error.fix}`,
    ...onEveryMachine(notes),
  ].filter(Boolean);
