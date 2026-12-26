import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { median, type Sample } from "./browser.js";
import { COMMAND, isFile } from "./env.js";
import { captured, findEntry, findProject, localImports, posix, readPackage } from "./project.js";
import { UserError, type Finding, type Metric } from "./types.js";

/** Contents at another git ref: undefined when unchanged since, null when the file did not exist. */
export interface Overlay {
  get(file: string): string | null | undefined;
  /** Where a moved file was, since that is what its old imports start from. */
  origin(file: string): string;
  /** Where most of it is new. */
  editedLine(file: string): number;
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

const linesOf = (top: string, ...args: string[]) => git("-C", top, ...args).match(/.+/g) ?? [];

interface Changes {
  overlay: Overlay;
  components: string[];
  /** `users` are components that did not change but use a changed hook, helper or stylesheet; `unused` the changed scripts and sheets without one, `framing` those of them that only the app's entry or a layout uses. */
  affected(): Record<"users" | "unused" | "framing", string[]>;
  /** Changed components that git does not ignore, in a folder for build output. */
  leftOut: string[];
  /** Changed files that both sides would take as they are now: packages, variables, config. */
  uncomparable: string[];
}

function attempt(...args: string[]): string | undefined {
  try {
    return git(...args).trim();
  } catch {
    // A ref or a repository that git does not know: the callers say which.
    return;
  }
}

/** A pull request checkout only has the remote branches. */
const baseOf = (ref: string) => attempt("merge-base", ref, "HEAD") ?? attempt("merge-base", `origin/${ref}`, "HEAD");

export const mainBranch = () => ["main", "master"].find(baseOf);

/** Everything that differs from the point where this branch left `ref`, uncommitted and new files included. */
export function changesSince(ref: string, example: () => string | undefined = () => undefined): Changes {
  const top = attempt("rev-parse", "--show-toplevel");
  if (!top || !attempt("rev-parse", "HEAD"))
    throw new UserError("To compare, 120fps needs git and a repository with a commit.", {
      fix: `See what is missing with: git log -1\nTo measure without comparing: ${COMMAND} ${example() ?? "<file>"}`,
    });
  const base = baseOf(ref);
  if (!base)
    throw new UserError(
      `Git finds no common commit with "${ref}". Is it spelled right? In CI, check out the full history (GitHub: actions/checkout with fetch-depth: 0, GitLab: GIT_DEPTH: 0).`,
      { fix: `Compare with the last commit: ${COMMAND} --vs HEAD` },
    );

  /** What each changed file was called; null when it is new. */
  const oldNames = new Map<string, string | null>();
  for (const line of linesOf(top, "diff", "--name-status", "--find-renames", base)) {
    const [letter, name, newName] = line.split("\t") as [string, string, string?];
    oldNames.set(name, letter === "A" ? null : name);
    if (newName) oldNames.set(newName, name);
  }
  for (const name of linesOf(top, "ls-files", "--others", "--exclude-standard", "--exclude=node_modules/"))
    oldNames.set(name, null);

  // Git knows the real path, and the project may be open through a link.
  const nameOf = (file: string) => posix(path.relative(top, existsSync(file) ? realpathSync.native(file) : file));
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
    editedLine(file) {
      const blocks = git("-C", top, "diff", "-U0", base, "--", file).matchAll(/^@@ .*\+(\d+)(?:,(\d+))? @@/gm);
      const [largest] = [...blocks].sort(([, , a = 1], [, , b = 1]) => Number(b) - Number(a));
      return Number(largest?.[1]) || 1;
    },
  };
  const present = [...oldNames.keys()].map((name) => path.join(top, name)).filter((file) => existsSync(file));
  // Svelte and Astro files are listed too, so that measuring them says why it cannot.
  const components = present.filter((file) => isComponent(file, top) || /\.(svelte|astro)$/.test(file));
  // Also data and images, which a component can import.
  const others = present.filter(
    (file) =>
      !/\.(test|spec|stories)\./.test(path.basename(file)) && !components.includes(file) && !FOR_EVERYTHING.test(file),
  );
  const leftOut = present.filter((file) => /\.(tsx|jsx|vue)$/.test(file) && !isBeside(file) && isInOutput(file, top));
  return {
    overlay,
    components,
    affected: () => usersOf([...others, ...components], top),
    leftOut,
    uncomparable: present.filter((file) => FOR_EVERYTHING.test(file)),
  };
}

/** Changes to these may slow down any component. */
const FOR_EVERYTHING =
  /(^|[\\/])(\.env[^\\/]*|package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|tsconfig[^\\/]*\.json|(vite|next|nuxt|tailwind|postcss|babel)\.config\.\w+)$/;
const STYLES = /\.(css|s[ac]ss|less)$/;
const SCRIPT = /\.[cm]?[jt]sx?$/;
/** An app's entry, which cannot be measured by itself. */
const MOUNTS = /\b(createRoot|hydrateRoot|createApp|createSSRApp)\s*\(|ReactDOM\.(render|hydrate)\(|\brender\(\s*</;
/** Files around whatever page is open, which are empty without one, and what those pages are called from there. */
const SHELLS: [shell: RegExp, pages: RegExp][] = [
  [/[\\/]layout\.[jt]sx?$/, /(^|[\\/])page\.[jt]sx?$/],
  [/[\\/](_app|_document|__root)\.[jt]sx?$/, /^(?!api[\\/]).*\.[jt]sx?$/],
  [/[\\/](root\.[jt]sx|app\.vue)$/, /^(routes|pages)[\\/]/],
];

function reach(start: string[], next: (file: string) => string[]): string[] {
  const found = new Set(start);
  for (const one of found) for (const other of next(one)) found.add(other);
  return [...found];
}

/** Follows imports by name, which is quick and good enough to pick what to measure. */
function usersOf(files: string[], top: string): ReturnType<Changes["affected"]> {
  const { sources, importersOf } = readImports(top);
  const pagesOf = (file: string) => {
    const [, pages] = SHELLS.find(([shell]) => shell.test(file)) ?? [];
    const folder = path.dirname(file) + path.sep;
    const isPage = (one: string) => one !== file && one.startsWith(folder) && pages?.test(one.slice(folder.length));
    // The start page has the shortest address.
    return pages ? [...sources.keys()].filter(isPage).sort((a, b) => keyOf(a).length - keyOf(b).length) : [];
  };
  // A dialog may mount itself as well, but then components import it.
  const isEntry = (file: string) =>
    MOUNTS.test(sources.get(file)!) && !reach([file], importersOf).some((one) => one !== file && isComponent(one, top));
  const isMeasurable = (file: string) =>
    isComponent(file, top) && !isEntry(file) && (file.endsWith(".vue") || !pagesOf(file).length);
  /** A stylesheet that an app loads outside of any component shows on its pages and on what its entry renders. */
  const rootsOf = (loader: string) => {
    try {
      const project = findProject(loader);
      const entry = pagesOf(loader).length ? loader : findEntry(project);
      return entry ? [entry, ...pagesOf(entry), ...localImports(entry, project)].filter(isMeasurable) : [];
    } catch (error) {
      // A page outside of any project, or one of another framework.
      if (error instanceof UserError) return [];
      throw error;
    }
  };
  const isShown = (file: string) => STYLES.test(file) || (!pagesOf(file).length && isMeasurable(file));
  const showing = (file: string) =>
    STYLES.test(file) && !file.includes(".module.")
      ? importersOf(file).flatMap((one) => (isShown(one) ? [one] : [one, ...rootsOf(one)]))
      : importersOf(file);
  const users = new Set(reach(files, showing).filter(isMeasurable));
  const canBeUnused = (file: string) => !isComponent(file, top) && (STYLES.test(file) || /\.[cm]?[jt]s$/.test(file));
  const unused = files.filter((file) => canBeUnused(file) && !reach([file], showing).some((one) => users.has(one)));
  const framing = unused.filter((file) => reach([file], showing).some((one) => isEntry(one) || pagesOf(one).length));
  return { users: [...users].filter((file) => !files.includes(file)), unused, framing };
}

/** What a file and the imports that mean it have in common: no extension, no `index`, no underscore of Sass. */
function keyOf(name: string, isSheet = STYLES.test(name)): string {
  const stem = isSheet ? name.replace(STYLES, "").replace(/(?<=[\\/])_(?=[^\\/]+$)/, "") : name.replace(SCRIPT, "");
  return stem.replace(/[\\/]index$/, "") + (isSheet ? ".css" : "");
}

/** The endings of imports that mean this file, and its own path for relative ones. */
function keysOf(file: string): string[] {
  const { dir, name } = path.parse(file);
  const directory = [dir, path.dirname(dir)].find((parent) => existsSync(path.join(parent, "package.json")));
  const manifest = directory ? readPackage(directory) : undefined;
  const isEntry = manifest?.name && (name === "index" || JSON.stringify(manifest).includes(`/${name}.`));
  // Vue files are imported with and without their extension.
  const keys = [file, ...(file.endsWith(".vue") ? [file.slice(0, -4)] : [])].map((own) => keyOf(own));
  const published = Object.entries(manifest?.exports ?? {})
    .filter(([, target]) => JSON.stringify(target).includes(`/${name}.`))
    .map(([subpath]) => keyOf(subpath));
  const names = [...keys, ...published].map((key) => `/${path.basename(key)}`);
  return [...keys, ...names, ...(isEntry ? [manifest.name] : [])];
}

/** Reads every source file once, whatever the number of changes. */
function readImports(top: string) {
  const names = linesOf(top, "ls-files", "-co", "--exclude-standard", "--exclude=node_modules/");
  const read = (pattern: RegExp) =>
    names
      .filter((name) => pattern.test(name) && !/(^|\/)node_modules\//.test(name))
      .map((name) => path.join(top, name))
      .filter(isFile)
      .map((file): [string, string] => [file, readFileSync(file, "utf8")]);
  const sources = new Map(read(/\.([cm]?[jt]sx?|vue|css|s[ac]ss|less|html)$/));
  const importers = new Map<string, Set<string>>();
  const add = (key: string, importer: string) =>
    importers.get(key)?.add(importer) ?? importers.set(key, new Set([importer]));
  for (const [importer, source] of sources) {
    const isSheet = STYLES.test(importer);
    const directory = path.dirname(importer);
    for (const [quoted] of source.matchAll(/(?<=['"])[^'"\n]+(?=['"])/g)) {
      const specifier = quoted.replace(/\?.*/, "");
      // An address on the web.
      if (specifier.includes("//")) continue;
      const isPackage = !specifier.includes("/") || /^@[\w-]+\/[^/]+$/.test(specifier);
      const isRelative = specifier.startsWith(".") || ((isSheet || importer.endsWith(".html")) && isPackage);
      const target = isRelative ? path.resolve(directory, specifier) : specifier;
      const key = (name: string) => (isRelative ? name : `/${path.basename(name)}`);
      if (isPackage) add(specifier, importer);
      if (isPackage && !isRelative) continue;
      add(key(keyOf(target)), importer);
      // Sass leaves out the extension.
      if ((isSheet || importer.endsWith(".vue")) && !path.extname(specifier)) add(key(keyOf(target, true)), importer);
    }
  }
  const isAutoImporting = read(/(^|\/)package\.json$/).some(([, source]) =>
    /"(nuxt|unplugin-auto-import|unplugin-vue-components)"/.test(source),
  );
  const autoNames = isAutoImporting ? addAutoImports(sources, add) : () => [];
  const known = new Map<string, string[]>();
  const importersOf = (file: string) => {
    const found =
      known.get(file) ?? [...keysOf(file), ...autoNames(file)].flatMap((key) => [...(importers.get(key) ?? [])]);
    known.set(file, found);
    return found;
  };
  return { sources, importersOf };
}

/** What a file exports: the name an auto-import gives it and the one it has there. */
export function exportsOf(file: string, source = readFileSync(file, "utf8")): [local: string, exported: string][] {
  const listed = captured(source, /^export \{([^}]*)\}/gm);
  const names = [
    ...captured(source, /^export (?:async )?(?:const|let|function|class) (\w+)/gm),
    ...captured(`${listed},`, /(\w+)\s*,/g),
    ...captured(source, /^export (default)\b/gm),
  ];
  // Nuxt names a default export after its file.
  const { dir, name } = path.parse(file);
  const own = (name === "index" ? path.basename(dir) : name).replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
  return names.map((exported) => [exported === "default" ? own : exported, exported]);
}

/** Nuxt and the unplugin pair make components and the exports of some folders known without an import. */
function addAutoImports(sources: Map<string, string>, add: (key: string, importer: string) => void) {
  const isShared = (file: string) =>
    SCRIPT.test(file) && /[\\/](composables|hooks|shared|stores|utils)[\\/]/.test(file);
  const namesIn = (file: string) => exportsOf(file, sources.get(file)).map(([local]) => local);
  const names = new Set([...sources.keys()].filter(isShared).flatMap(namesIn));
  const plain = (tag: string) => `<${tag.replaceAll("-", "").toLowerCase()}`;
  for (const [file, source] of sources) {
    if (file.endsWith(".vue")) for (const tag of captured(source, /<([a-z][\w-]*)(?=[\s/>])/gi)) add(plain(tag), file);
    if (!STYLES.test(file)) for (const word of source.match(/\w+/g) ?? []) if (names.has(word)) add(`${word}()`, file);
  }
  return (file: string): string[] => {
    const [, below] =
      /.*[\\/]components[\\/](.*?)([\\/]index)?(\.(client|server|global))?\.(vue|[jt]sx)$/.exec(file) ?? [];
    if (!below) return isShared(file) ? namesIn(file).map((name) => `${name}()`) : [];
    // Its folders may stand in front of the name, and `Lazy` before them.
    const parts = ["Lazy", ...below.split(/[\\/]/)];
    const name = parts.pop()!;
    return parts.reduceRight((tags, part) => [...tags, ...tags.map((tag) => part + tag)], [name]).map(plain);
  };
}

/** Less is noise, or nothing that anyone feels. README and specs/comparing.md name the same numbers. */
const MIN_CHANGE = { ms: 2, share: 0.1 };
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
  const isRelevant = Math.abs(difference) >= Math.max(MIN_CHANGE.ms, median(then) * MIN_CHANGE.share);
  const isReal = Math.abs(separation(now, then)) > threshold || jumped(now, then);
  return { before: median(then), change: isRelevant && isReal ? (difference > 0 ? "slower" : "faster") : "same" };
}

/** Worth a closer look, which is cheaper than many rounds for everything. */
export function looksChanged(after: Sample[], before: Sample[]): boolean {
  return before.length > 2 && compareSamples(after, before, SUSPICIOUS).change !== "same";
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
  const usual = (samples: number[]) => (samples.length > 4 ? samples.toSorted((x, y) => x - y).slice(1, -1) : samples);
  const isBelow = (low: number[], high: number[]) => Math.max(...usual(low)) * 1.5 < Math.min(...usual(high));
  return isBelow(a, b) || isBelow(b, a);
}

type Origin = Overlay["origin"];

/** Without a place on one side the other things decide. */
export const isSamePlace = ({ at }: Pick<Finding, "at">, { at: old }: Pick<Finding, "at">, origin: Origin) =>
  !at || !old || at.file === old.file || origin(at.file) === old.file;

/** The function, component, package or listener that a title is about; the numbers in it differ from run to run. */
const subjectOf = ({ title }: Finding) =>
  /^(?:\d+× |Cost .*, mostly in |Pulls in \d+ kB of |Every mount leaves a )?(?!Cost grows )((?:(?:An?|The) )?\S+)/.exec(
    title,
  )?.[1];

export function isSame(a: Finding, b: Finding, origin: Origin): boolean {
  // There is only one such number per component, wherever it is located this time.
  if (a.id !== b.id || a.id === "large-dom") return a.id === b.id;
  if (!isSamePlace(a, b, origin)) return false;
  const [now, old] = [a, b].map(subjectOf);
  // A cost that grows has no function when the profiler did not see one.
  return a.id === "idle-work" || !now || !old || now === old;
}

export function withStatus(findings: Finding[], known: Finding[] = [], origin: Origin): Finding[] {
  const left = [...known];
  const wasThere = (finding: Finding) => known.some(({ title }) => title === finding.title);
  const current = findings
    .toSorted((a, b) => Number(wasThere(b)) - Number(wasThere(a)))
    .map((finding): Finding => {
      // Rendered only three times, the same long list takes one page almost twice as long as the next.
      const slack = finding.id === "superlinear" ? 2 : 1.5;
      const index = left.findIndex((old) => isSame(finding, old, origin) && finding.ms <= old.ms * slack + 2);
      // Without a cost it is the number that tells: one leak more in the same file is a new one.
      if (index >= 0 && !finding.ms) left.splice(index, 1);
      return { ...finding, status: index < 0 ? "new" : "remaining" };
    });
  const gone = left.filter((old) => !old.ms || !findings.some((finding) => isSame(finding, old, origin)));
  return [...current, ...gone.map((old): Finding => ({ ...old, status: "fixed" }))];
}
