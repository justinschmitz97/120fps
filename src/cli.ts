import { appendFileSync, existsSync, globSync, statSync } from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs, styleText } from "node:util";
import * as format from "./report.js";
import type { Device } from "./browser.js";
import type { Changes } from "./compare.js";
import { DEFAULT_BUDGETS, UserError, type Budgets, type Report } from "./types.js";

const HELP = `120fps finds out why a UI component is slow. It mounts it in a real browser, uses it, and points at the code.

  npx 120fps                          components changed since the last commit, compared with it
  npx 120fps src/Table.tsx            one component; Table.tsx#Row picks another export
  npx 120fps src "app/**/*.tsx"       folders and globs
  npx 120fps src/Table.tsx --vs HEAD  did my change help? compares with the last commit
  npx 120fps --vs main                in CI: fails when a changed component got slower than on main

Options
  --vs <ref>       compare with a git ref; without files, measures what changed since then
  --json           print the full report as JSON
  --init           write Table.120fps.tsx, to give the component real props
  --budget <list>  milliseconds, default mount=${DEFAULT_BUDGETS.mount},update=${DEFAULT_BUDGETS.update},interaction=${DEFAULT_BUDGETS.interaction}
                   next to --vs only the limits you set count
  -v, --version    -h, --help

Props come from Table.120fps.tsx, else Table.stories.tsx, else the component's types.
Providers come from 120fps.setup.tsx beside package.json: export default ({ children }) => <App>{children}</App>.
Times are main-thread milliseconds on a mid-range phone.
Exit code: 0 fine, 1 too slow, slower, hangs, leaks or throws in use, 2 could not measure (it throws while rendering, or a file you name has no component).`;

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

async function main(): Promise<number> {
  const { values, positionals } = parseOptions();
  if (values.help) return print(HELP);
  if (values.version) return print(format.VERSION);
  const budgets = parseBudgets(values.budget?.join(","));
  if (values.vs === "") throw new UserError("--vs needs a git ref, but got an empty one.");
  if (values.init && Object.keys(values).length > 1)
    throw new UserError("--init only writes a file with props. Leave out the other options.");

  // Loads the browser driver, which the texts above should not wait for.
  const { anyComponent, changesSince, isBeside, isComponent } = await import("./compare.js");
  const changes = values.vs || !positionals.length ? changesSince(values.vs ?? "HEAD") : undefined;
  const base = changes && (values.vs ?? "the last commit");
  const found: Partial<Changes> = positionals.length ? {} : changes!;
  const { components = [], users = [], unused = [], leftOut = [] } = found;
  const example = () =>
    anyComponent() ?? sourcesIn(".").find((file) => statSync(file).isFile() && isComponent(file, ""));
  // The shell also puts tests and stories in when it expands a pattern.
  const wanted = positionals.filter((name) => !isBeside(name));
  const targets: Target[] = [
    ...(wanted.length ? wanted : positionals).flatMap((target) => expand(target, isComponent, example)),
    ...[...components, ...users.slice(0, MAX_USERS)].map((file) => ({ file })),
  ];
  if (!targets.length && !unused.length && !leftOut.length) {
    const file = example() ?? "src/Button.tsx";
    const hint = `No component changed since ${base}.\n\nMeasure one with: npx 120fps ${argument({ file })}${values.vs ? "" : "\nMeasure what this branch changed with: npx 120fps --vs main"}\n`;
    return values.json ? (toStderr(hint), print("[]")) : (toStdout(hint), 0);
  }
  if (values.init) {
    const { writeSidecar } = await import("./sidecar.js");
    let code = 0;
    for (const target of targets) {
      try {
        const sidecar = relative(writeSidecar(target.file, target.exportName));
        print(`Wrote ${sidecar}. Edit the props, then: npx 120fps ${argument(target)}`);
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
  device = browser.Device.start();
  device.catch(() => {});
  const hasColor = styleText("bold", "", { stream: process.stdout }) !== "";
  const { isTTY, columns } = process.stdout;
  const show = (text: string) => print(isTTY ? format.wrap(text, Math.max(60, columns)) : text);
  const reports: Report[] = [];
  for (const [index, target] of targets.entries()) {
    const label = `${targets.length > 1 ? `${index + 1} of ${targets.length} ` : ""}${relative(target.file)}`;
    if (process.stderr.isTTY) status(`${label}…`);
    else toStderr(`${label}…\n`);
    const { measure } = await import("./measure.js");
    const progress = (step: string) => status(`${label}: ${step}…`);
    const options = { device, budgets, exportName: target.exportName, before: changes?.overlay, progress };
    const report = format.tidy(await measure(target.file, options));
    status("");
    if (users.includes(target.file)) report.notes.unshift("Measured because it uses code that changed.");
    if (report.metrics.some(({ fails, total, budget }) => !fails && total > budget))
      report.notes.push(`Not slower, but still over budget. To see why: npx 120fps ${argument(target)}`);
    reports.push(report);
    if (!values.json) show(`${format.formatReport(report, hasColor)}\n`);
  }
  const skip = (file: string, message: string) =>
    reports.push({ ...format.emptyReport(relative(file)), verdict: "skip", error: { message } });
  for (const file of users.slice(MAX_USERS))
    skip(file, `Uses code that changed, but only the ${MAX_USERS} nearest such components are measured.`);
  const naming = `Name one it affects: npx 120fps <file> --vs ${values.vs ?? "HEAD"}`;
  for (const file of unused) skip(file, `Changed, but no component imports it by itself. ${naming}`);
  for (const file of leftOut)
    skip(file, `Changed, but left out as build output. To measure it: npx 120fps ${argument({ file })}`);
  if (values.json) print(JSON.stringify(reports, null, 2));
  else if (reports.length > 1 || !positionals.length) show(format.formatSummary(reports, base, hasColor));
  else if (!changes && reports[0]!.metrics.length)
    print(`After a change: npx 120fps ${argument(targets[0]!)} --vs HEAD`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, format.formatMarkdown(reports, base));
  const verdicts = new Set(reports.map(({ verdict }) => verdict));
  if (verdicts.has("fail")) return 1;
  const isMissing = reports.some(({ verdict }, index) => verdict === "skip" && targets[index]?.isNamed);
  // A folder may hold files without a component, but not only those.
  const isEmpty = positionals.length > 0 && !verdicts.has("pass");
  return verdicts.has("error") || isMissing || isEmpty ? 2 : 0;
}

const relative = (file: string) => path.relative(process.cwd(), file).replaceAll("\\", "/");

/** As a shell takes it. */
function argument({ file, exportName }: Target): string {
  const target = exportName ? `${relative(file)}#${exportName}` : relative(file);
  return /[\s()[\]&]/.test(target) ? `"${target}"` : target;
}

const explain = ({ message, fix }: { message: string; fix?: string }) => `${message}${fix ? `\n→ ${fix}` : ""}\n`;

function silence(_text: unknown, encoding?: unknown, done = encoding): boolean {
  if (typeof done === "function") done();
  return true;
}

function status(text: string): void {
  if (process.stderr.isTTY) toStderr(`\r\x1b[K${text.slice(0, process.stderr.columns - 1)}`);
}

const MAX_USERS = 5;

interface Target {
  file: string;
  exportName?: string;
  /** By the user, one by one: then it has to be measured. */
  isNamed?: boolean;
}

function expand(
  target: string,
  isComponent: (file: string, root: string) => boolean,
  example: () => string | undefined,
): Target[] {
  const [name, exportName] = target.split("#") as [string, string?];
  if (existsSync(name) && statSync(name).isFile()) return [{ file: path.resolve(name), exportName, isNamed: true }];
  const isFolder = existsSync(name);
  const root = path.resolve(isFolder ? name : ".");
  const found = isFolder ? sourcesIn(name) : matches(name.replaceAll("\\", "/"));
  const files = found
    .map((file) => path.resolve(root, file))
    .filter((file) => statSync(file).isFile() && isComponent(file, root))
    .sort();
  if (files.length) return files.map((file) => ({ file }));
  if (isFolder || /[*?{]/.test(name)) {
    const file = example();
    throw new UserError(`No component in ${name}. Looked for .tsx, .jsx, .vue, and .js with JSX.`, {
      fix: file ? `Name a component: npx 120fps ${argument({ file })}` : "Run 120fps where your components are.",
    });
  }
  const similar = closest(name, sourcesIn("."));
  throw new UserError(`${name} does not exist in ${process.cwd()}.`, {
    fix: similar ? `Did you mean ${argument({ file: similar, exportName })}?` : "Give the path from this folder.",
  });
}

const sourcesIn = (folder: string) =>
  globSync("**/*.{tsx,jsx,vue,js}", { cwd: folder, exclude: (entry) => entry === "node_modules" });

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
    throw new UserError(`${message.split(/\.\s/)[0]}.`, {
      fix: similar ? `Did you mean ${similar}?` : "All options: npx 120fps --help",
    });
  }
}

function parseBudgets(list?: string): Partial<Budgets> {
  const budgets: Partial<Budgets> = {};
  for (const entry of list?.split(",") ?? []) {
    const [name, value] = entry.split("=") as [keyof Budgets, string];
    if (!(name in DEFAULT_BUDGETS) || !(Number(value) > 0))
      throw new UserError(`--budget takes ${Object.keys(DEFAULT_BUDGETS).join("=<ms>,")}=<ms>, not "${entry}".`);
    budgets[name] = Number(value);
  }
  return budgets;
}

process.removeAllListeners("warning");
process.on("SIGINT", () => process.exit(130));
main()
  .catch((thrown) => {
    status("");
    const error = format.describeError(thrown);
    if (process.argv.includes("--json")) print(JSON.stringify([{ ...format.emptyReport(""), error }], null, 2));
    toStderr(explain(error));
    return 2;
  })
  .then(async (code) => {
    // Everything is printed by now. A browser that has just been started has to be there to leave no files behind.
    await (await Promise.race([device, setTimeout(3000)]).catch(() => {}))?.browser.close();
    // A pipe may still be busy with a long report.
    toStdout("", () => process.exit(code));
  });
