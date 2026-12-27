import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { COMMAND } from "./command.js";
import { isBeside, isComponent, isInOutput, isMarkup } from "./component-files.js";
import { findEntry, localImports } from "./entry.js";
import { captured, packageOf, posix } from "./files.js";
import { FRAMEWORKS } from "./frameworks/index.js";
import { attempt, baseOf, bytesAt, contentsAt, git, linesOf } from "./git.js";
import { keyOf, readImports, STYLES } from "./import-graph.js";
import { findProject } from "./find-project.js";
import { UserError, type Overlay } from "./types.js";

interface Changes {
  overlay: Overlay;
  components: string[];
  /** `users` are components that did not change but use a changed hook, helper or stylesheet; `unused` the changed scripts and sheets without one, `framing` those of them that only the app's entry or a layout uses. */
  affected(): Record<"users" | "unused" | "framing" | "shared", string[]>;
  /** Changed components that git does not ignore, in a folder for build output. */
  leftOut: string[];
  /** Changed files that both sides would take as they are now: packages, variables, config. */
  uncomparable: string[];
}

export function changesSince(ref: string, example: () => string | undefined = () => undefined): Changes {
  const [top] = attempt("rev-parse", "--show-toplevel", "HEAD")?.split("\n") ?? [];
  const file = top ? undefined : example();
  if (!top && !file && !existsSync("package.json"))
    throw new UserError("There is nothing to measure here.", {
      fix: "Run 120fps in the folder of your project, the one with package.json.",
    });
  if (!top)
    throw new UserError("To compare, 120fps needs git and a repository with a commit.", {
      fix: `See what is missing with: git log -1\nTo measure without comparing: ${COMMAND} ${file ?? "<file>"}`,
    });
  const base = baseOf(ref);
  if (!base)
    throw new UserError(
      `Git finds no common commit with "${ref}". Is it spelled right? In CI, check out the full history (GitHub: actions/checkout with fetch-depth: 0, GitLab: GIT_DEPTH: 0).`,
      { fix: `Compare with the last commit: ${COMMAND} --vs HEAD` },
    );
  const oldNames = oldNamesSince(top, base);
  const present = [...oldNames.keys()].map((name) => path.join(top, name)).filter((file) => existsSync(file));
  // Svelte and Astro files are listed too, so that measuring them says why it cannot.
  const components = present.filter((file) => isComponent(file, top) || /\.(svelte|astro)$/.test(file));
  // Also data and images, which a component can import.
  const others = present.filter(
    (file) =>
      !/\.(test|spec|stories)\./.test(path.basename(file)) && !components.includes(file) && !FOR_EVERYTHING.test(file),
  );
  const overlay = overlayOf(top, base, oldNames);
  return {
    overlay,
    components,
    affected: () => usersOf([...others, ...components], top, overlay),
    leftOut: present.filter(
      (file) => (/\.[jt]sx$/.test(file) || isMarkup(file)) && !isBeside(file) && isInOutput(file, top),
    ),
    uncomparable: present.filter((file) => FOR_EVERYTHING.test(file)),
  };
}

function oldNamesSince(top: string, base: string): Map<string, string | null> {
  const oldNames = new Map<string, string | null>();
  for (const line of linesOf(top, "diff", "--name-status", "--find-renames", base)) {
    const [letter, name, newName] = line.split("\t") as [string, string, string?];
    oldNames.set(name, letter === "A" ? null : name);
    if (newName) oldNames.set(newName, name);
  }
  for (const name of linesOf(top, "ls-files", "--others", "--exclude-standard", "--exclude=node_modules/"))
    oldNames.set(name, null);
  return oldNames;
}

function overlayOf(top: string, base: string, oldNames: Map<string, string | null>): Overlay {
  const hasPackages = [...oldNames.keys()].some((name) => name.includes("node_modules/"));
  const names = new Map<string, string>();
  // Asked for with every import of a build, and on Windows slow to find out.
  const nameOf = (file: string) => {
    if (!hasPackages && packageOf(file)) return "";
    const known = names.get(file);
    if (known !== undefined) return known;
    // Git knows the real path, and the project may be open through a link.
    const name = posix(path.relative(top, existsSync(file) ? realpathSync.native(file) : file));
    names.set(file, name);
    return name;
  };
  const contents = new Map<string, string>();
  const bytes = new Map<string, Buffer>();
  return {
    base,
    changed: [...oldNames.keys()].map((name) => path.join(top, name)),
    within(files) {
      const present = this.changed.filter((file) => existsSync(file));
      const sheets = present.filter((file) => STYLES.test(file) && !files.includes(file));
      const { importersOf } = sheets.length ? readImports(top) : { importersOf: () => [] };
      const sheetsWith = (file: string) => importersOf(file).filter((one) => STYLES.test(one) || isMarkup(one));
      const partials = sheets.filter((sheet) => reach([sheet], sheetsWith).some((one) => files.includes(one)));
      const edited = files.filter((file) => present.includes(file));
      const styles = edited.filter((file) => STYLES.test(file));
      return [...new Set([...partials, ...styles, ...edited])];
    },
    scripts() {
      const names = new Set([...oldNames.values()].filter((name) => name !== null));
      const scripts = [...names].filter((name) => isMarkup(name) || /\.([mc]?[jt]sx?|html|mdx?)$/.test(name));
      const unread = scripts.filter((name) => !contents.has(name));
      for (const [name, content] of contentsAt(top, base, unread)) contents.set(name, content);
      return scripts.map((name) => ({ content: contents.get(name) ?? "", extension: path.extname(name).slice(1) }));
    },
    get(file) {
      const name = oldNames.get(nameOf(file));
      if (name && !contents.has(name)) contents.set(name, git("-C", top, "show", `${base}:${name}`));
      return name && contents.get(name);
    },
    read(file) {
      const name = oldNames.get(nameOf(file));
      if (!name) return;
      const content = bytes.get(name) ?? bytesAt(top, base, name);
      bytes.set(name, content);
      return content.toString("latin1", 0, LFS.length) === LFS ? undefined : content;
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
}

/** Git has only a pointer to the file then. */
const LFS = "version https://git-lfs";

/** Changes to these may slow down any component. */
const FOR_EVERYTHING =
  /(^|[\\/])(\.env[^\\/]*|package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|tsconfig[^\\/]*\.json|(vite|next|nuxt|tailwind|postcss|babel)\.config\.\w+)$/;

function reach(start: string[], next: (file: string) => string[]): string[] {
  const found = new Set(start);
  for (const one of found) for (const other of next(one)) found.add(other);
  return [...found];
}

/** So many come before the pages. */
const MAX_STYLED = 3;

/** What an element needs, by its classes and tags, for one of the rules that are new or different. */
function changedSelectors(now: string, old: string): string[][] {
  const rulesOf = (css: string) =>
    (css.replace(/\/\*[^]*?\*\//g, "").match(/[^{};]+\{[^{}]*\}/g) ?? []).map((rule) =>
      rule.replace(/\s+/g, " ").trim(),
    );
  const known = new Set(rulesOf(old));
  const selectors = rulesOf(now).flatMap((rule) => (known.has(rule) ? [] : rule.replace(/\{.*/, "").split(",")));
  const parts = selectors.map((one) => one.replace(/::?[\w-]+(\([^)]*\))?|\[[^\]]*\]/g, "").match(/\.?[a-z_][\w-]*/gi));
  return parts.filter((found) => found !== null);
}

/** Tags, and what stands in strings as a class would. */
function elementsWrittenIn(source: string): Set<string> {
  const classes = [...source.matchAll(/(?<=['"`])[^'"`\n]+(?=['"`])/g)].flatMap(([text]) => text.split(/\s+/));
  return new Set([...captured(source, /<([\w-]+)/g), ...classes.map((name) => `.${name}`)]);
}

/** Follows imports by name, which is quick and good enough to pick what to measure. */
function usersOf(files: string[], top: string, { get }: Overlay): ReturnType<Changes["affected"]> {
  const { sources, importersOf } = readImports(top);
  const layouts = FRAMEWORKS.flatMap((one) => one.layouts);
  const pagesOf = (file: string) => {
    const [, pages] = layouts.find(([layout]) => layout.test(file)) ?? [];
    const folder = path.dirname(file) + path.sep;
    const isPage = (one: string) => one !== file && one.startsWith(folder) && pages?.test(one.slice(folder.length));
    // The start page has the shortest address.
    return pages ? [...sources.keys()].filter(isPage).sort((a, b) => keyOf(a).length - keyOf(b).length) : [];
  };
  // A dialog may mount itself as well, but then components import it.
  const isEntry = (file: string) =>
    FRAMEWORKS.some(({ mounts }) => mounts.test(sources.get(file) ?? "")) &&
    !reach([file], importersOf).some((one) => one !== file && isComponent(one, top));
  const isMeasurable = (file: string) =>
    isComponent(file, top) && !isEntry(file) && (isMarkup(file) || !pagesOf(file).length);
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
  // Loaded by the entry, a layout or a config, so any component may look and cost different.
  const isGlobal = (file: string) => STYLES.test(file) && showing(file).length > importersOf(file).length;
  const shared = files.filter(
    (file) => STYLES.test(file) && !unused.includes(file) && reach([file], showing).some(isGlobal),
  );
  // What such a sheet makes slower are the components that have elements for its changed rules.
  const selectors = shared.flatMap((file) => changedSelectors(sources.get(file) ?? "", get(file) ?? ""));
  const styled = [...(selectors.length ? sources : [])].flatMap(([file, source]) => {
    if (!isMeasurable(file)) return [];
    const written = elementsWrittenIn(source);
    return selectors.some((parts) => parts.every((part) => written.has(part))) ? [file] : [];
  });
  // Some of both, since a rule for all links is about no component in particular.
  const all = [...new Set([...styled.slice(0, MAX_STYLED), ...users, ...styled])];
  return { users: all.filter((file) => !files.includes(file)), unused, framing, shared };
}
