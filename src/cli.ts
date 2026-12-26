import { appendFileSync, existsSync, globSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs, styleText } from "node:util";
import type { Device } from "./browser.js";
import { argument, COMMAND, relative } from "./command.js";
import { secretsAbove } from "./env.js";
import { isFile } from "./files.js";
import { DEFAULT_BUDGETS } from "./limits.js";
import * as format from "./report.js";
import { UserError, type Budgets, type Report } from "./types.js";

const HELP = `120fps finds out why a UI component is slow: it mounts and uses it in a real
browser and points at the code.

  npx 120fps                        components changed since the last commit
  npx 120fps src/Table.tsx          one file; Table.tsx#Row: that export
  npx 120fps src "app/**/*.tsx"     folders and globs
  npx 120fps Table.tsx --vs HEAD    did my change help?
  npx 120fps --vs main --json       CI: fails on what got slower than on main
  npx 120fps Table.tsx --init       writes Table.120fps.tsx to edit its props
  npx 120fps src --budget mount=99  limits in ms, default mount=${DEFAULT_BUDGETS.mount},
                                    update=${DEFAULT_BUDGETS.update},interaction=${DEFAULT_BUDGETS.interaction}; with --vs
                                    the defaults only count for what is new
Options: --vs <ref>, --json, --init, --budget <list>, -v, --version, -h, --help

Props: Table.120fps.tsx, else Table.stories.tsx, else the component's types.
Providers: a file beside package.json,
  120fps.setup.tsx: export default ({ children }) => <App>{children}</App>
  120fps.setup.ts for Vue: export const install = (app) => app.use(plugin)
Times are main-thread milliseconds on a mid-range phone: JavaScript with
effects, style, layout and paint, median of up to 12 warm rounds.
Exit code: 0 fine, 1 too slow/slower/hangs/leaks/throws, 2 could not measure
(throws or never ends while rendering, or a file you name has no component).
Changed files that are skipped are listed and leave the exit code.`;

const OPTIONS = {
  vs: { type: "string" },
  json: { type: "boolean" },
  init: { type: "boolean" },
  budget: { type: "string", multiple: true },
  version: { type: "boolean", short: "v" },
  help: { type: "boolean", short: "h" },
} as const;

const toStdout = process.stdout.write.bind(process.stdout);
const toStderr = process.stderr.write.bind(process.stderr);
const print = (text: string) => (toStdout(`${text}\n`), 0);

let device: Promise<Device> | undefined;
const REFS_HINT = "For example: --vs HEAD or --vs main";

async function main(): Promise<number> {
  const { values, positionals } = parseOptions();
  if (values.help) return print(HELP.replaceAll("npx 120fps", COMMAND));
  if (values.version) return print(format.VERSION);
  const budgets = parseBudgets(values.budget?.join(","));
  if (values.vs === "") throw new UserError("--vs needs a git ref, but got an empty one.", { fix: REFS_HINT });
  if (values.init && Object.keys(values).length > 1)
    throw new UserError("--init only writes a file with props. Leave out the other options.");

  // Loads the browser driver, which the texts above should not wait for.
  const compare = await import("./compare.js");
  const { changesSince, isBeside, isComponent } = compare;
  const example = () => {
    const files = sourcesIn(".").filter((file) => isComponent(file, ""));
    const file = files.find((file) => /components[\\/]/.test(file)) ?? files[0];
    return file && argument(file);
  };
  const changes = values.vs || !positionals.length ? changesSince(values.vs ?? "HEAD", example) : undefined;
  const base = changes && (values.vs ?? "the last commit");
  const { components, leftOut } = (!positionals.length && changes) || { components: [], leftOut: [] };
  const none = { users: [], unused: [], framing: [] };
  // Reads the whole repository, which a component that was named does not need.
  const { users, unused, framing } = (!positionals.length && changes?.affected()) || none;
  const expanded = positionals.flatMap((target) => expand(target, compare, example));
  const matched = [...new Map(expanded.map((one) => [`${one.file}#${one.exportName}`, one])).values()];
  // The shell also puts tests and stories in when it expands a pattern; alone they were named on purpose.
  const tests = matched.filter(({ file }) => isBeside(file) && !matched.every((one) => isBeside(one.file)));
  const targets: Target[] = [
    ...matched.filter((target) => !tests.includes(target)),
    ...[...components, ...users.slice(0, MAX_USERS)].map((file) => ({ file })),
  ];
  const measureOne = () => `Measure one with: ${COMMAND} ${example() ?? "<file>"}`;
  if (!targets.length && !unused.length && !leftOut.length && !changes?.uncomparable.length) {
    const message = `No component changed since ${base}.`;
    const branch = !values.vs && compare.mainBranch();
    const fix = `${measureOne()}${branch ? `\nMeasure what this branch changed with: ${COMMAND} --vs ${branch}` : ""}`;
    const nothing: Report = { ...format.emptyReport(""), verdict: "skip", error: { message, fix } };
    return print(values.json ? format.toJson([nothing], base) : `${message}\n\n${fix}`);
  }
  if (values.init) {
    const { writeSidecar } = await import("./sidecar.js");
    let code = 0;
    for (const target of targets) {
      try {
        const sidecar = relative(writeSidecar(target.file, target.exportName));
        print(`Wrote ${sidecar}. Edit the props, then: ${COMMAND} ${argument(target.file, target.exportName)}`);
      } catch (error) {
        code = 2;
        toStderr(`${relative(target.file)}: ${explain(format.describeError(error))}`);
      }
    }
    return code;
  }

  // The project's own config files and plugins print what they like, Sass for example its deprecations.
  process.stdout.write = process.stderr.write = silence;
  // The browser starts while the compiler and the bundler still load.
  const browser = await import("./browser.js");
  const scratch = useScratch();
  if (targets.length) device = browser.Device.start();
  // Added after the browser driver's own exit handler, which ends the browser first.
  void Promise.resolve(device)
    .then(() => process.on("exit", () => remove(scratch)))
    .catch(() => {});
  const hasColor = styleText("bold", "", { stream: process.stdout }) !== "";
  const { isTTY, columns } = process.stdout;
  const show = (text: string) => print(isTTY ? format.wrap(text, Math.max(40, columns)) : text);
  const reports: Report[] = [];
  const skip = (file: string, message: string) =>
    reports.push({ ...format.emptyReport(relative(file)), verdict: "skip", error: { message } });
  const forOne = `${COMMAND} <file> --vs ${values.vs ?? "HEAD"}`;
  const tooFar = `Uses code that changed. Only the ${MAX_USERS} nearest such components are measured, and none is started after ${USERS_MS / 1000} s. Measure it with: ${forOne}`;
  for (const [index, target] of targets.entries()) {
    const isUser = users.includes(target.file);
    if (!positionals.length && performance.now() > (isUser ? USERS_MS : CHANGES_MS)) {
      const tooLate = `Changed, but no component is started after ${CHANGES_MS / 60_000} minutes. Measure it with: ${forOne}`;
      skip(target.file, isUser ? tooFar : tooLate);
      continue;
    }
    const label = `${targets.length > 1 ? `${index + 1} of ${targets.length} ` : ""}${relative(target.file)}`;
    status(`${label}…`, true);
    const { measure } = await import("./measure.js");
    const progress = (step: string) => status(`${label}: ${step}…`);
    const options = { device: device!, budgets, exportName: target.exportName, before: changes?.overlay, progress };
    const report = format.tidy(await measure(target.file, options), secretsAbove(target.file));
    status("");
    const name = argument(target.file, target.exportName);
    if (!index && tests.length) report.notes.push(`Not measured: ${tests.length} tests, stories and 120fps files.`);
    if (isUser) report.notes.unshift("Measured because it uses code that changed.");
    const isStillOver = report.metrics.some(({ total, budget, change }) => change && total > budget);
    if (isStillOver && !report.metrics.some(({ change }) => change === "slower"))
      report.notes.push(
        `Not slower, but still over budget.${report.findings.some(({ status }) => status !== "fixed") ? "" : ` To see why: ${COMMAND} ${name}`}`,
      );
    if (positionals.length && targets.length === 1 && !changes && report.metrics.length) {
      if (report.verdict === "pass" && report.props.startsWith("made up"))
        report.next.push(`The props were made up. To measure with real ones: ${COMMAND} ${name} --init`);
      report.next.push(`After a change: ${COMMAND} ${name} --vs HEAD`);
    }
    const { base: fileName, name: stem } = path.parse(target.file);
    const imports = [stem, fileName].flatMap((end) => [`/${end}"`, `/${end}'`]);
    const imported = (file: string) => imports.some((end) => readFileSync(file, "utf8").includes(end));
    const isHelper = report.verdict === "skip" && target.isNamed && !report.error?.fix;
    const user = isHelper && sourcesIn(".").find((file) => isComponent(file, "") && imported(file));
    if (user) report.error!.fix = `Measure a component that uses it: ${COMMAND} ${argument(user)}`;
    reports.push(report);
    if (!values.json) show(`${format.formatReport(report, hasColor)}\n`);
  }
  for (const file of users.slice(MAX_USERS)) skip(file, tooFar);
  const frame = "Changed, but only the frame around the pages uses it (entry, layout, _app or root), which is skipped.";
  const alone = `Changed, but no component is known to use it. If one does: ${forOne}`;
  for (const file of unused) skip(file, framing.includes(file) ? frame : alone);
  for (const file of leftOut)
    skip(file, `Changed, but left out as build output. To measure it: ${COMMAND} ${argument(file)}`);
  for (const file of changes?.uncomparable ?? [])
    skip(file, "Cannot be compared: both sides use today's packages and config.");
  if (values.json) print(format.toJson(reports, base));
  else {
    if (reports.length > 1 || !positionals.length) show(format.formatSummary(reports, base, hasColor));
    show(targets.length ? format.environmentLine(reports) : measureOne());
  }
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, format.formatMarkdown(reports, base));
  const verdicts = new Set(reports.map(({ verdict }) => verdict));
  if (verdicts.has("fail")) return 1;
  const isMissing = reports.some(({ verdict }, index) => verdict === "skip" && targets[index]?.isNamed);
  // A folder may hold files without a component, but not only those.
  const isEmpty = positionals.length > 0 && !verdicts.has("pass");
  return verdicts.has("error") || isMissing || isEmpty ? 2 : 0;
}

const explain = ({ message, fix }: { message: string; fix?: string }) => `${message}${fix ? `\n→ ${fix}` : ""}\n`;

function silence(_text: unknown, encoding?: unknown, done = encoding): boolean {
  if (typeof done === "function") done();
  return true;
}

let step = "";
// Without a terminal, a long step is named again, so that the run does not look stuck.
const beat = setInterval(() => step && toStderr(`${step}\n`), 4500).unref();

/** `isNews`: worth a line of its own where lines cannot be replaced. */
function status(text: string, isNews = false): void {
  // The step at the end tells more than the folders at the start.
  if (process.stderr.isTTY) return void toStderr(`\r\x1b[K${text.slice(1 - process.stderr.columns)}`);
  step = text;
  if (!isNews) return;
  toStderr(`${text}\n`);
  beat.refresh();
}

function remove(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Something still holds a file in it; a later run removes it.
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Any other code means that it runs, but belongs to someone else.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** A temp folder for this run, which a later one removes if it was killed. Short, for the socket paths of macOS. */
function useScratch(): string {
  const temp = tmpdir();
  for (const name of readdirSync(temp)) {
    const pid = Number(/^120f(\d+)-/.exec(name)?.[1]);
    if (pid && !isAlive(pid)) remove(path.join(temp, name));
  }
  // Each run adds the project's config, which Vite gives another name every time.
  const cache = path.join(temp, "120fps-compile-cache");
  for (const version of existsSync(cache) ? readdirSync(cache) : [])
    if (readdirSync(path.join(cache, version)).length > 20_000) remove(path.join(cache, version));
  const own = mkdtempSync(path.join(temp, `120f${process.pid}-`));
  process.env.TMPDIR = process.env.TEMP = process.env.TMP = own;
  return own;
}

const MAX_USERS = 5;
/** A check of a pull request has to end, and what did not change itself matters less. */
const CHANGES_MS = 240_000;
const USERS_MS = 60_000;

interface Target {
  file: string;
  exportName?: string;
  /** By the user, one by one: then it has to be measured. */
  isNamed?: boolean;
}

type Compare = typeof import("./compare.js");
function expand(target: string, { isBeside, isComponent }: Compare, example: () => string | undefined): Target[] {
  // A file that exists may have a `#` in its own name or in a folder's.
  const [, name = target, exportName] = (!existsSync(target) && /^(.+)#([\w$]+)$/.exec(target)) || [];
  if (isFile(name)) return [{ file: path.resolve(name), exportName, isNamed: true }];
  const isFolder = existsSync(name);
  if (exportName && (isFolder || /[*?{]/.test(name)))
    throw new UserError(`#${exportName} names an export of one file. Name that file in place of ${name}.`);
  const root = path.resolve(isFolder ? name : ".");
  const found = isFolder ? sourcesIn(name) : matches(name.replaceAll("\\", "/"));
  const files = found
    .map((file) => path.resolve(root, file))
    .filter(isFile)
    .filter((file) => isComponent(file, root) || isBeside(file) || /\.(svelte|astro)$/.test(file))
    .sort();
  if (files.some((file) => !isBeside(file))) return files.map((file) => ({ file }));
  if (isFolder || /[*?{]/.test(name)) {
    const file = example();
    throw new UserError(`No component in ${name}. Looked for .tsx, .jsx, .vue, and .js with JSX.`, {
      fix: file ? `Name a component: ${COMMAND} ${file}` : "Run 120fps where your components are.",
    });
  }
  // A name without an extension was meant to be a folder.
  const candidates = sourcesIn(".").map((file) => (path.extname(name) ? file : path.dirname(file)));
  // The same path in several packages: each of them may be the one.
  const same = candidates.filter((file) => path.normalize(`/${file}`).endsWith(path.normalize(`/${name}`)));
  const similar = same.length ? [...new Set(same)].slice(0, 5) : [closest(name, candidates) ?? []].flat();
  const names = similar.map((file) => argument(file, exportName)).join(" or ");
  const fix = names ? `Did you mean ${names}?` : "Give the path from this folder.";
  throw Object.assign(new UserError(`${name} does not exist in ${process.cwd()}.`, { fix }), { file: name });
}

/** A folder can be called `chart.js` as well. */
const sourcesIn = (folder: string) =>
  globSync("**/*.{tsx,jsx,vue,js,svelte,astro}", {
    cwd: folder,
    exclude: (entry) => entry === "node_modules",
  }).filter((name) => isFile(path.join(folder, name)));

/** Next.js folders like `[id]` look like a character class. */
function matches(pattern: string): string[] {
  const found = globSync(pattern);
  return found.length ? found : globSync(pattern.replaceAll("[", "[[]"));
}

/** The candidate with the fewest typos in its name and then in its folders, unless it is another word altogether. */
function closest(name: string, candidates: string[]): string | undefined {
  const shareOfTypos = (text: string) =>
    typos(wordOf(text), wordOf(name)) / Math.max(wordOf(text).length, wordOf(name).length);
  const [best] = candidates.sort((a, b) => shareOfTypos(a) - shareOfTypos(b) || typos(a, name) - typos(b, name));
  return best && shareOfTypos(best) <= 0.5 ? best : undefined;
}

const wordOf = (file: string) => path.basename(file).replace(/\..*$/, "").toLowerCase();

/** Letters that only one of the two has. Swapped ones, the most common typo, do not count. */
function typos(a: string, b: string): number {
  const missing = (from: string, text: string) => [...from].reduce((rest, letter) => rest.replace(letter, ""), text);
  return missing(a, b).length + missing(b, a).length;
}

function parseOptions() {
  try {
    return parseArgs({ allowPositionals: true, options: OPTIONS });
  } catch (error) {
    const { message, code } = error as Error & { code: string };
    if (!code?.startsWith("ERR_PARSE_ARGS")) throw error;
    const flag = code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? /'(-[^']*)'/.exec(message)?.[1] : undefined;
    const flags = Object.keys(OPTIONS).map((name) => `--${name}`);
    const similar = flag && closest(flag, flags);
    const hint = message.includes("--vs") ? REFS_HINT : `All options: ${COMMAND} --help`;
    throw new UserError(`${message.split(/\.\s/)[0]}.`, { fix: similar ? `Did you mean ${similar}?` : hint });
  }
}

function parseBudgets(list?: string): Partial<Budgets> {
  const budgets: Partial<Budgets> = {};
  for (const entry of list?.split(",") ?? []) {
    const [name, value, extra] = entry.split("=") as [keyof Budgets, string, string?];
    if (extra !== undefined || !Object.hasOwn(DEFAULT_BUDGETS, name) || !(Number(value) > 0))
      throw new UserError(`--budget takes ${Object.keys(DEFAULT_BUDGETS).join("=<ms>,")}=<ms>, not "${entry}".`);
    budgets[name] = Number(value);
  }
  return budgets;
}

process.removeAllListeners("warning");
// While a config of the project loads, `process.exit` is another one.
const { exit } = process;
process.on("SIGINT", () => exit(130));
main()
  .catch((thrown) => {
    status("");
    const file = (thrown instanceof UserError && thrown.file) || "";
    // What reaches this place without a kind of its own is about the command.
    const usage = { kind: "usage" as const, fix: `All options: ${COMMAND} --help` };
    const report = format.tidy({ ...format.emptyReport(file), error: { ...usage, ...format.describeError(thrown) } });
    if (process.argv.includes("--json")) print(format.toJson([report]));
    toStderr(explain(report.error!));
    return 2;
  })
  .then(async (code) => {
    // Everything is printed by now. A browser that has just been started has to be there to leave no files behind.
    const started = await Promise.race([device, setTimeout(3000)]).catch(() => {});
    // Now and then it takes half a minute to end; then the exit handler of its driver does it.
    await Promise.race([started?.browser.close(), setTimeout(3000)]);
    // A pipe may still be busy with a long report.
    toStdout("", () => exit(code));
  });
