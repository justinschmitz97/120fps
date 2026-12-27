import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import { changesSince } from "./changes.js";
import { argument, COMMAND } from "./command.js";
import { componentEndings, isBeside, isComponent, markupEndings, OUTER_HOOK } from "./component-files.js";
import { captured, filesIn, isFile, posix } from "./files.js";
import { mainBranch } from "./git.js";
import { UserError, type Overlay } from "./types.js";
import { closest } from "./typos.js";

const MAX_USERS = 5;
/** A check of a pull request has to end, and what did not change itself matters less. */
const CHANGES_MS = 240_000;
const USERS_MS = 60_000;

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
  const expanded = names.flatMap(expand);
  const matched = [...new Map(expanded.map((one) => [`${one.file}#${one.exportName}`, one])).values()];
  // The shell also puts tests and stories in when it expands a pattern; alone they were named on purpose.
  const isMeant = ({ file }: Target) => !isBeside(file) || matched.every((one) => isBeside(one.file));
  const named = matched.filter(isMeant);
  const { targets, skipped } = !names.length && changes ? changedTargets(changes, ref ?? "HEAD") : NAMED;
  const uncomparable = (changes?.uncomparable ?? []).map((file): [string, string] => [
    file,
    "Cannot be compared: both sides use today's packages and config.",
  ]);
  return {
    targets: [...named, ...targets],
    skipped: [...skipped, ...uncomparable],
    leftOut: matched.length - named.length,
    overlay: changes?.overlay,
    base,
  };
}

function changedTargets({ components, leftOut, affected }: ReturnType<typeof changesSince>, ref: string) {
  const { users, unused, framing, shared } = affected();
  const forOne = `${COMMAND} <file> --vs ${ref}`;
  const tooFar = `Uses code that changed. Only the ${MAX_USERS} nearest such components are measured, and none is started after ${USERS_MS / 1000} s. Measure it with: ${forOne}`;
  const tooLate = `Changed, but no component is started after ${CHANGES_MS / 60_000} minutes. Measure it with: ${forOne}`;
  const frame = "Changed, but only the frame around the pages uses it (entry, layout, _app or root), which is skipped.";
  const alone = `Changed, but no component is known to use it. If one does: ${forOne}`;
  const everywhere = `Changed, and every page gets it, for which only the components in this list stand. Measure another one with: ${forOne}`;
  const targets: Target[] = [
    ...components.map((file): Target => ({ file, latest: [CHANGES_MS, tooLate] })),
    ...users.slice(0, MAX_USERS).map((file): Target => ({ file, isUser: true, latest: [USERS_MS, tooFar] })),
  ];
  const skipped: Selection["skipped"] = [
    ...users.slice(MAX_USERS).map((file): [string, string] => [file, tooFar]),
    ...unused.map((file): [string, string] => [file, framing.includes(file) ? frame : alone]),
    ...shared.map((file): [string, string] => [file, everywhere]),
    ...leftOut.map((file): [string, string] => [
      file,
      `Changed, but left out as build output. To measure it: ${COMMAND} ${argument(file)}`,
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
  return file && argument(file);
}

/** What starts the app exports nothing, and an async server component cannot be measured. */
const isMeasurable = (file: string, text: string) =>
  isComponent(file, "") &&
  (!/\.[jt]sx?$/.test(file) ||
    (/^export\b/m.test(text) && !/^export (default )?async\b(?! function [a-z])/m.test(text)));

const SERVER_CODE =
  /^\s*import\b[^;]*?["'](server-only|node:.*|fs|path|next\/headers|.*\b(prisma|server|auth|db)\b.*)["']/m;
const PART = /<slot\b|\{\s*(props\.)?children\s*\}/;
/** Whether it surely shows something by itself. Read from its text, since trying takes as long as measuring. */
function isSelfContained(file: string, text: string): boolean {
  const exported = captured(text, /^export (?:default )?(?:const|function|class) ([A-Z]\w*)/gm);
  const isOnServer = SERVER_CODE.test(text) || (/\bawait\b/.test(text) && !/["']use client["']/.test(text));
  const isPart = exported.length > 1 || /^export \{[^}]*,/m.test(text) || PART.test(text);
  const needsApp = isOnServer || OUTER_HOOK.test(text);
  return (
    isMeasurable(file, text) && !needsApp && !isPart && /<(a|button|h\d|img|input|label|p|span|svg|table)\b/.test(text)
  );
}

const readAll = () => sourcesIn(".").map((file): [string, string] => [file, readFileSync(file, "utf8")]);

/** For a file without a component: one that imports it, best one that needs nothing else. */
export function componentUsing(helper: string): string | undefined {
  const { base, name } = path.parse(helper);
  const endings = [name, base].map((end) => `/${end}`);
  const users = readAll().filter(([file, text]) => {
    // A link to a route of the same name is no use of it, and it is no user of itself.
    const imported = captured(text, /(?:\bfrom|\bimport\s*\(?)\s*["']([^"']+)["']/g);
    const isUser = imported.some((one) => endings.some((end) => one.endsWith(end)));
    return isUser && path.resolve(file) !== path.resolve(helper) && isMeasurable(file, text);
  });
  return (users.find((user) => isSelfContained(...user)) ?? users[0])?.[0];
}

/** For one that cannot be measured: the nearest that surely can. */
export function componentNear(file: string): string | undefined {
  const stepsTo = (other: string) => path.relative(path.dirname(file), other).split(path.sep).length;
  const others = readAll().filter(
    (other) => isSelfContained(...other) && path.resolve(other[0]) !== path.resolve(file),
  );
  return others.sort(([a], [b]) => stepsTo(path.resolve(a)) - stepsTo(path.resolve(b)))[0]?.[0];
}

function expand(target: string): Target[] {
  // A file that exists may have a `#` in its own name or in a folder's.
  const [, name = target, exportName] = (!existsSync(target) && /^(.+)#([\w$]+)$/.exec(target)) || [];
  if (isFile(name)) return [{ file: path.resolve(name), exportName, isNamed: true }];
  const isFolder = existsSync(name);
  const isPattern = isFolder || /[*?{]/.test(name);
  if (exportName && isPattern)
    throw new UserError(`#${exportName} names an export of one file. Name that file in place of ${name}.`);
  const root = path.resolve(isFolder ? name : ".");
  const files = (isFolder ? sourcesIn(name) : matches(posix(name)))
    .map((file) => path.resolve(root, file))
    .filter((file) => isComponent(file, root) || isBeside(file) || /\.(svelte|astro)$/.test(file))
    .sort();
  if (files.some((file) => !isBeside(file))) return files.map((file) => ({ file }));
  if (!isPattern) throw doesNotExist(name, exportName);
  const example = exampleFile();
  const endings = ["tsx", "jsx", ...markupEndings()].map((ending) => `.${ending}`);
  throw new UserError(`No component in ${name}. Looked for ${endings.join(", ")}, and .js with JSX.`, {
    fix: example ? `Name a component: ${COMMAND} ${example}` : "Run 120fps where your components are.",
  });
}

function doesNotExist(name: string, exportName?: string): UserError {
  // A name without an extension was meant to be a folder.
  const candidates = sourcesIn(".").map((file) => (path.extname(name) ? file : path.dirname(file)));
  // The same path in several packages: each of them may be the one.
  const same = candidates.filter((file) => path.normalize(`/${file}`).endsWith(path.normalize(`/${name}`)));
  const similar = same.length ? [...new Set(same)].slice(0, 5) : [closest(name, candidates) ?? []].flat();
  const names = similar.map((file) => argument(file, exportName)).join(" or ");
  const fix = names ? `Did you mean ${names}?` : "Give the path from this folder.";
  return Object.assign(new UserError(`${name} does not exist in ${process.cwd()}.`, { fix }), { file: name });
}

const sourcesIn = (folder: string) =>
  globSync(`**/*.{${componentEndings()},svelte,astro}`, {
    cwd: folder,
    exclude: (entry) => entry === "node_modules",
  }).filter((name) => isFile(path.join(folder, name)));

/** Next.js folders like `[id]` look like a character class. */
function matches(pattern: string): string[] {
  const found = filesIn(".", pattern);
  return found.length ? found : filesIn(".", pattern.replaceAll("[", "[[]"));
}
