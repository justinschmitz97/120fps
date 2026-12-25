import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { median, type Sample } from "./browser.js";
import { COMMAND } from "./env.js";
import { captured, posix, readPackage } from "./project.js";
import { UserError, type Metric } from "./types.js";

/** Contents at another git ref: undefined when unchanged since, null when the file did not exist. */
export interface Overlay {
  get(file: string): string | null | undefined;
  /** Where a moved file was, since that is what its old imports start from. */
  origin(file: string): string;
}

/** Tests, stories and files for 120fps, which sit next to a component. */
export const isBeside = (file: string) => /\.(test|spec|stories|120fps)\.|120fps\.setup/.test(path.basename(file));

/** Looks no higher than the git top, so that neither its name nor the current folder changes the answer. */
function isAmongSources(folder: string): boolean {
  if (existsSync(path.join(folder, ".git")) || folder === path.dirname(folder)) return false;
  return /^(src|app|components)$/.test(path.basename(folder)) || isAmongSources(path.dirname(folder));
}

/** Whether a tool wrote the `build` folder around a file; among the sources such a folder holds components. */
function isInOutput(file: string, root: string): boolean {
  const inRoot = path.relative(root, file);
  const output = /(?<=^|[\\/])(dist|build|coverage)[\\/]/.exec(inRoot);
  if (!output) return false;
  const parent = path.resolve(root, inRoot.slice(0, output.index));
  return existsSync(path.join(parent, "package.json")) || !isAmongSources(parent);
}

/** Whether to measure a file found below `root`; `.js` only when it contains JSX. */
export function isComponent(file: string, root: string): boolean {
  const inRoot = path.relative(root, file);
  if (/(^|[\\/])(__tests__|__mocks__|node_modules|\.next|\.nuxt)[\\/]/.test(inRoot) || isBeside(file)) return false;
  if (isInOutput(file, root)) return false;
  return /\.(tsx|jsx|vue)$/.test(file) || (file.endsWith(".js") && /<\/[\w.]*>|\/>/.test(readFileSync(file, "utf8")));
}

function git(...args: string[]): string {
  return execFileSync("git", ["-c", "core.quotepath=off", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 1 << 28,
  });
}

export interface Changes {
  overlay: Overlay;
  components: string[];
  /** Components that did not change but use a changed hook, helper or stylesheet. */
  users: string[];
  /** Changed files without such a component. */
  unused: string[];
  /** Changed components that git does not ignore, in a folder for build output. */
  leftOut: string[];
  /** Changed files that both sides would take as they are now: packages, variables, config. */
  uncomparable: string[];
}

function attempt(...args: string[]): string | undefined {
  try {
    return git(...args).trim();
  } catch {
    return;
  }
}

/** One that a hint can name. */
export function anyComponent(): string | undefined {
  const names = attempt("ls-files", "*.[jt]sx", "*.vue") ?? "";
  const files = names.split("\n").filter((file) => isComponent(file, ""));
  return files.find((file) => file.includes("components/")) ?? files[0];
}

/** Everything that differs from the point where this branch left `ref`, uncommitted and new files included. */
export function changesSince(ref: string, example: () => string | undefined = () => undefined): Changes {
  const top = attempt("rev-parse", "--show-toplevel");
  if (!top || !attempt("rev-parse", "HEAD"))
    throw new UserError("To find the components that changed, 120fps needs a git repository with a commit.", {
      fix: `Name a component to measure: ${COMMAND} ${example() ?? "<file>"}`,
    });
  // A pull request checkout only has the remote branches.
  const base = attempt("merge-base", ref, "HEAD") ?? attempt("merge-base", `origin/${ref}`, "HEAD");
  if (!base)
    throw new UserError(
      `Git finds no common commit with "${ref}". Is it spelled right? In CI, check out the full history (actions/checkout with fetch-depth: 0).`,
      { fix: `Compare with the last commit: ${COMMAND} --vs HEAD` },
    );
  const lines = (...args: string[]) => git("-C", top, ...args).match(/.+/g) ?? [];
  /** What each changed file was called; null when it is new. */
  const oldNames = new Map<string, string | null>();
  for (const line of lines("diff", "--name-status", "--find-renames", base)) {
    const [letter, name, newName] = line.split("\t") as [string, string, string?];
    oldNames.set(name, letter === "A" ? null : name);
    if (newName) oldNames.set(newName, name);
  }
  for (const name of lines("ls-files", "--others", "--exclude-standard")) oldNames.set(name, null);

  const nameOf = (file: string) => posix(path.relative(top, file));
  const contents = new Map<string, string>();
  const overlay: Overlay = {
    get(file) {
      const name = oldNames.get(nameOf(file));
      if (name && !contents.has(name)) contents.set(name, git("-C", top, "show", `${base}:${name}`));
      return name && contents.get(name);
    },
    origin(file) {
      const oldName = oldNames.get(nameOf(file));
      return oldName && oldName !== nameOf(file) ? path.join(top, oldName) : file;
    },
  };
  const present = [...oldNames.keys()].map((name) => path.join(top, name)).filter((file) => existsSync(file));
  // Svelte and Astro files are listed too, so that measuring them says why it cannot.
  const components = present.filter((file) => isComponent(file, top) || /\.(svelte|astro)$/.test(file));
  const others = present.filter(
    (file) =>
      /\.([cm]?[jt]s|css|s[ac]ss|less)$/.test(file) &&
      !/\.(test|spec|stories)\./.test(path.basename(file)) &&
      !components.includes(file) &&
      !FOR_EVERYTHING.test(file),
  );
  const { users, unused } = usersOf(others, top);
  const leftOut = present.filter((file) => /\.(tsx|jsx|vue)$/.test(file) && !isBeside(file) && isInOutput(file, top));
  return {
    overlay,
    components,
    users: users.filter((file) => !components.includes(file)),
    unused,
    leftOut,
    uncomparable: present.filter((file) => FOR_EVERYTHING.test(file)),
  };
}

/** Changes to these may slow down any component. */
const FOR_EVERYTHING =
  /(^|[\\/])(\.env[^\\/]*|package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|tsconfig[^\\/]*\.json|(vite|next|nuxt|tailwind|postcss|babel)\.config\.\w+)$/;
const ENTRY = /(^|[\\/])(_?app|main|index|root|client|_?layout|default|entry[-.\w]*)\.([jt]sx?|vue)$/i;
const STYLES = /\.(css|s[ac]ss|less)$/;

/** Follows imports by name, which is quick and good enough to pick what to measure. Nearest first. */
function usersOf(files: string[], top: string): Pick<Changes, "users" | "unused"> {
  const importers = new Map<string, string[]>();
  for (let level = files; level.length;) {
    const names = new Map(level.map((file) => [file, namesOf(file)]));
    const imports = importsOf([...new Set([...names.values()].flat())], top);
    for (const [file, own] of names) {
      // What a whole app loads says nothing about the one component that loads it.
      const counts = (importer: string) => !(STYLES.test(file) && ENTRY.test(importer));
      const found = imports.filter(([importer, name]) => own.includes(name) && counts(importer));
      importers.set(file, found.length ? found.map(([importer]) => importer) : autoImportsOf(file, top));
    }
    level = [...new Set([...names.keys()].flatMap((file) => importers.get(file)!))].filter(
      (file) => !importers.has(file) && !isComponent(file, top),
    );
  }
  const isUsed = (file: string) => {
    const behind = new Set([file]);
    for (const one of behind) for (const importer of importers.get(one) ?? []) behind.add(importer);
    return [...behind].some((one) => !importers.has(one));
  };
  return {
    users: [...new Set([...importers.values()].flat())].filter((file) => !importers.has(file)),
    unused: files.filter((file) => !isUsed(file)),
  };
}

/** How imports may end that mean this file. */
function namesOf(file: string): string[] {
  const { dir, name, base } = path.parse(file);
  if (STYLES.test(file)) return [`/${base}`];
  const directory = [dir, path.dirname(dir)].find((parent) => existsSync(path.join(parent, "package.json")));
  const manifest = directory ? readPackage(directory) : undefined;
  const isEntry = manifest?.name && (name === "index" || JSON.stringify(manifest).includes(`/${name}.`));
  return [`/${name === "index" ? path.basename(dir) : name}`, ...(isEntry ? [manifest.name] : [])];
}

const SOURCES = ["*.[cm][jt]s", "*.[jt]s", "*.[jt]sx", "*.vue", "*.css", "*.s[ac]ss", "*.less"];

function importsOf(names: string[], top: string): [importer: string, name: string][] {
  const choices = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const pattern = `(['"]|['"][^'"]*)(${choices})(\\.[cm]?[jt]sx?)?['"]`;
  return search(top, "-oE", pattern, SOURCES).flatMap(([importer, quoted]) => {
    const specifier = quoted.slice(1, -1);
    const module = specifier.replace(/\.[cm]?[jt]sx?$/, "");
    const isPackage = /^@[\w-]+\/[^/]+$/.test(specifier);
    const name = names.find((name) => specifier === name || (!isPackage && name[0] === "/" && module.endsWith(name)));
    return name ? [[importer, name]] : [];
  });
}

/** Nuxt and unplugin-auto-import make the exports of some folders known everywhere. */
function autoImportsOf(file: string, top: string): string[] {
  if (!/[\\/](composables|hooks|shared|stores|utils)[\\/]/.test(file)) return [];
  const names = captured(readFileSync(file, "utf8"), /^export (?:async )?(?:const|function) (\w+)/gm);
  return names.length ? search(top, "-owE", names.join("|"), ["*.vue"]).map(([user]) => user) : [];
}

function search(top: string, flags: string, pattern: string, files: string[]): [file: string, match: string][] {
  const command = ["-c", "core.quotepath=off", "-C", top, "grep", "--untracked", flags, "-f", "-", "--", ...files];
  // The names of a large change are too long for a command line.
  const { status, stdout, stderr } = spawnSync("git", command, {
    input: pattern,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  if (status !== 0 && status !== 1) throw new Error(`git grep failed: ${stderr}`);
  return stdout.split("\n").flatMap((line) => {
    if (!line) return [];
    const colon = line.indexOf(":");
    return [[path.join(top, line.slice(0, colon)), line.slice(colon + 1)]];
  });
}

const CERTAIN = 2.57;
const SUSPICIOUS = 1.3;

/** A change counts when it is large enough to matter and the samples of the two sides hardly mix. */
export function compareSamples(
  after: Sample[],
  before: Sample[],
  threshold = CERTAIN,
): Pick<Metric, "before" | "change"> {
  const totals = (samples: Sample[]) => samples.map(({ total }) => total);
  const [now, then] = [totals(after), totals(before)];
  const difference = median(now) - median(then);
  const isRelevant = Math.abs(difference) > Math.max(2, median(then) * 0.1);
  const isReal = Math.abs(separation(now, then)) > threshold || jumped(now, then);
  return { before: median(then), change: isRelevant && isReal ? (difference > 0 ? "slower" : "faster") : "same" };
}

/** Worth a closer look, which is cheaper than many rounds for everything. */
export function looksSlower(after: Sample[], before: Sample[]): boolean {
  return before.length > 2 && compareSamples(after, before, SUSPICIOUS).change === "slower";
}

/** Mann-Whitney U test: standard deviations between the two sides, 2.57 is p < 0.01. */
function separation(a: number[], b: number[]): number {
  const wins = a
    .flatMap((x) => b.map((y): number => (x > y ? 1 : x === y ? 0.5 : 0)))
    .reduce((sum, win) => sum + win, 0);
  const pairs = a.length * b.length;
  return (wins / pairs - 0.5) / Math.sqrt((a.length + b.length + 1) / (12 * pairs));
}

/** Slow components only get a few rounds, too few for the test. There, half as much again counts, apart from one stray round. */
function jumped(a: number[], b: number[]): boolean {
  const [[lowA, highA], [lowB, highB]] = [a, b].map((samples) => {
    const usual = samples.toSorted((x, y) => x - y).slice(...(samples.length > 4 ? [1, -1] : []));
    return [usual[0]!, usual.at(-1)!];
  }) as [[number, number], [number, number]];
  return highA * 1.5 < lowB || highB * 1.5 < lowA;
}
