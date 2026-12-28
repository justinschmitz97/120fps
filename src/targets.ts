import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import { changesSince } from "./changes.js";
import { shellArgument, COMMAND } from "./command.js";
import {
  componentEndings,
  isBeside,
  isComponent,
  isInOutput,
  isMarkup,
  isMeasurable,
  isSelfContained,
  markupEndings,
  showsMarkup,
} from "./component-files.js";
import { captured, filesIn, isFile, posix } from "./files.js";
import { mainBranch } from "./git.js";
import { LATEST_START, MAX_USERS } from "./limits.js";
import { UserError, type Overlay } from "./types.js";
import { closest } from "./typos.js";

export interface Target {
  file: string;
  exportName?: string;
  isNamed?: boolean;
  isUser?: boolean;
  /** From how many milliseconds on it is no longer started, and what the report says then. */
  latest?: [ms: number, why: string];
}

export interface Selection {
  targets: Target[];
  skipped: [file: string, why: string][];
  /** Tests and the like that a pattern of the shell put in. */
  leftOut: number;
  overlay?: Overlay;
  /** What the old version is, as the report says it. */
  base?: string;
}

const NAMED = { targets: [], skipped: [] };

export function selectTargets(names: string[], ref?: string): Selection {
  const changes = ref || !names.length ? changesSince(ref ?? "HEAD", exampleFile) : undefined;
  const base = changes && (ref ?? "the last commit");
  const built = new Set<string>();
  const expanded = names.flatMap((name) => expand(name, built));
  const matched = [...new Map(expanded.map((one) => [`${one.file}#${one.exportName}`, one])).values()];
  // The shell also puts tests and stories in when it expands a pattern; alone they were named on purpose.
  const isMeant = ({ file }: Target) => !isBeside(file) || matched.every((one) => isBeside(one.file));
  const named = matched.filter(isMeant);
  const { targets, skipped } = !names.length && changes ? changedTargets(changes, ref ?? "HEAD") : NAMED;
  const uncomparable = (changes?.uncomparable ?? []).map((file): [string, string] => [
    file,
    "Cannot be compared: both sides use today's packages and config.",
  ]);
  // One row for all of them, unless a name of its own reaches one.
  const output = [...built]
    .filter((file) => !matched.some((one) => one.file === file))
    .map((file): [string, string] => [file, "Left out as build output. To measure one, name its file."]);
  return {
    targets: [...named, ...targets],
    skipped: [...skipped, ...output, ...uncomparable],
    leftOut: matched.length - named.length,
    overlay: changes?.overlay,
    base,
  };
}

function changedTargets({ components, leftOut, affected }: ReturnType<typeof changesSince>, ref: string) {
  const { users, unused, framing, shared } = affected();
  const forOne = `${COMMAND} <file> --vs ${ref}`;
  const tooFar = `Uses code that changed. Only the ${MAX_USERS} nearest such components are measured, and none is started after ${LATEST_START.usersMs / 1000} s. Measure it with: ${forOne}`;
  const tooLate = `Changed, but no component is started after ${LATEST_START.changedMs / 60_000} minutes. Measure it with: ${forOne}`;
  const frame = "Changed, but only the frame around the pages uses it (entry, layout, _app or root), which is skipped.";
  const alone = `Changed, but no component is known to use it. If one does: ${forOne}`;
  const everywhere = `Changed, and every page gets it, for which only the components in this list stand. Measure another one with: ${forOne}`;
  const targets: Target[] = [
    ...components.map((file): Target => ({ file, latest: [LATEST_START.changedMs, tooLate] })),
    ...users
      .slice(0, MAX_USERS)
      .map((file): Target => ({ file, isUser: true, latest: [LATEST_START.usersMs, tooFar] })),
  ];
  const skipped: Selection["skipped"] = [
    ...users.slice(MAX_USERS).map((file): [string, string] => [file, tooFar]),
    ...unused.map((file): [string, string] => [file, framing.includes(file) ? frame : alone]),
    ...shared.map((file): [string, string] => [file, everywhere]),
    ...leftOut.map((file): [string, string] => [
      file,
      `Changed, but left out as build output. To measure it: ${COMMAND} ${shellArgument(file)}`,
    ]),
  ];
  return { targets, skipped };
}

export const measureOne = () => `Measure one with: ${COMMAND} ${exampleFile() ?? "<file>"}`;

export function whatElse(ref?: string): string {
  const branch = !ref && mainBranch();
  return `${measureOne()}${branch ? `\nMeasure what this branch changed with: ${COMMAND} --vs ${branch}` : ""}`;
}

function exampleFile(): string | undefined {
  const files = sourcesIn(".").filter((file) => isComponent(file, ""));
  const inside = files.filter((file) => /components[\\/]/.test(file));
  const isSure = (file: string) => isSelfContained(file, readFileSync(file, "utf8"));
  const file = inside.find(isSure) ?? files.find(isSure) ?? inside[0] ?? files[0];
  return file && shellArgument(file);
}

const readAll = () => sourcesIn(".").map((file): [string, string] => [file, readFileSync(file, "utf8")]);

/** For a file without a component: one that imports it, best one that needs nothing else. */
export function componentUsing(helper: string): string | undefined {
  const target = path.resolve(helper);
  const { dir, name } = path.parse(target);
  // The ways an import may write it: with its ending, without, or by its folder.
  const names = [target, path.join(dir, name), ...(name === "index" ? [dir] : [])].map(posix);
  const isImportOf = (specifier: string, user: string) => {
    if (specifier.startsWith(".")) return names.includes(posix(path.resolve(path.dirname(user), specifier)));
    // Behind an alias only the end is known; `lodash/set` is no `lib/set`.
    const rest = specifier.replace(/^[@~#$]\/?/, "");
    return rest.includes("/") && names.some((one) => one.endsWith(`/${rest}`));
  };
  const users = readAll().filter(([file, text]) => {
    // What a comment imports is no use of it, a link to a route neither, and it is no user of itself.
    const code = text.replace(/\/\*[\s\S]*?\*\/|(?<![:"'])\/\/.*/g, "");
    const imported = captured(code, /(?:\bfrom|\bimport\s*\(?)\s*["']([^"']+)["']/g);
    const isUser = imported.some((one) => isImportOf(one, file));
    return isUser && path.resolve(file) !== target && isMeasurable(file, text);
  });
  return (users.find((user) => isSelfContained(...user)) ?? users.find(([, text]) => showsMarkup(text)))?.[0];
}

/** For one that cannot be measured: the nearest that surely can, else the nearest of a client that draws. */
export function componentNear(file: string): string | undefined {
  const stepsTo = (other: string) => path.relative(path.dirname(file), other).split(path.sep).length;
  const all = readAll().filter(([other]) => path.resolve(other) !== path.resolve(file));
  const sure = all.filter((one) => isSelfContained(...one));
  const drawn = ([other, text]: [string, string]) =>
    isMeasurable(other, text) && /^\s*["']use client["']/m.test(text) && /<[a-z][\w-]*[\s/>]/.test(text);
  const others = sure.length ? sure : all.filter(drawn);
  return others.sort(([a], [b]) => stepsTo(path.resolve(a)) - stepsTo(path.resolve(b)))[0]?.[0];
}

function expand(target: string, built: Set<string>): Target[] {
  // A file that exists may have a `#` in its own name or in a folder's.
  const [, name = target, exportName] = (!existsSync(target) && /^(.+)#([\w$-]+)$/.exec(target)) || [];
  if (isFile(name)) return [{ file: path.resolve(name), exportName, isNamed: true }];
  const isFolder = existsSync(name);
  const isPattern = isFolder || /[*?{]/.test(name);
  if (exportName && isPattern)
    throw new UserError(`#${exportName} names an export of one file. Name that file in place of ${name}.`);
  const root = path.resolve(isFolder ? name : ".");
  const found = (isFolder ? sourcesIn(name) : matches(posix(name))).map((file) => path.resolve(root, file));
  const files = found.filter((file) => isComponent(file, root) || isBeside(file) || file.endsWith(".astro")).sort();
  for (const file of found)
    if ((/\.[jt]sx$/.test(file) || isMarkup(file)) && !isBeside(file) && isInOutput(file, root)) built.add(file);
  if (files.some((file) => !isBeside(file))) return files.map((file) => ({ file }));
  if (!isPattern) throw doesNotExist(name, exportName);
  const example = exampleFile();
  const endings = ["tsx", "jsx", ...markupEndings()].map((ending) => `.${ending}`);
  throw new UserError(`No component in ${name}. Looked for ${endings.join(", ")}, and .js and .ts that hold one.`, {
    fix: example ? `Name a component: ${COMMAND} ${example}` : "Run 120fps where your components are.",
  });
}

function doesNotExist(name: string, exportName?: string): UserError {
  // A name without an extension was meant to be a folder.
  const candidates = sourcesIn(".").map((file) => (path.extname(name) ? file : path.dirname(file)));
  // The same path in several packages: each of them may be the one.
  const same = candidates.filter((file) => path.normalize(`/${file}`).endsWith(path.normalize(`/${name}`)));
  const similar = same.length ? [...new Set(same)].slice(0, 5) : [closest(name, candidates) ?? []].flat();
  const names = similar.map((file) => shellArgument(file, exportName)).join(" or ");
  const fix = names ? `Did you mean ${names}?` : "Give the path from this folder.";
  return Object.assign(new UserError(`${name} does not exist in ${process.cwd()}.`, { fix }), { file: name });
}

const sourcesIn = (folder: string) =>
  globSync(`**/*.{${componentEndings()},astro}`, {
    cwd: folder,
    exclude: (entry) => entry === "node_modules",
  }).filter((name) => isFile(path.join(folder, name)));

/** Next.js folders like `[id]` look like a character class. */
function matches(pattern: string): string[] {
  const found = filesIn(".", pattern);
  return found.length ? found : filesIn(".", pattern.replaceAll("[", "[[]"));
}
