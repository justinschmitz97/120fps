import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { captured, SCRIPT } from "./files.js";
import { FACTS } from "./frameworks/facts.js";

/** What files with script and markup end with. */
export const markupEndings = () => FACTS.flatMap(({ ending }) => ending ?? []);
export const isMarkup = (file: string) => markupEndings().includes(path.extname(file).slice(1));

export const moduleEndings = () => [...SCRIPT, ...markupEndings()];
export const modulesAt = (stem: string) => [
  ...moduleEndings().flatMap((ext) => [`${stem}.${ext}`, `${stem}/index.${ext}`]),
  stem,
];

const marksOfScripts = () => FACTS.flatMap(({ marks }) => marks ?? []);
/** What files with a component may end with. */
export const componentEndings = () => ["tsx", "jsx", ...markupEndings(), "js", ...(marksOfScripts()[0] ? ["ts"] : [])];

/** Tests, stories and files for 120fps, which sit next to a component. */
export const isBeside = (file: string) => /\.(test|spec|stories|120fps)\.|120fps\.setup/.test(path.basename(file));

/** Looks no higher than the git top, so that neither its name nor the current folder changes the answer. */
function isAmongSources(folder: string): boolean {
  if (existsSync(path.join(folder, ".git")) || folder === path.dirname(folder)) return false;
  return /^(src|app|components)$/.test(path.basename(folder)) || isAmongSources(path.dirname(folder));
}

/** Whether a tool wrote the `build` folder around a file; among the sources such a folder holds components. */
export function isInOutput(file: string, root: string): boolean {
  const inRoot = path.relative(root, file);
  const output = /(?<=^|[\\/])(dist|build|coverage)[\\/]/.exec(inRoot);
  if (!output) return false;
  const parent = path.resolve(root, inRoot.slice(0, output.index));
  return existsSync(path.join(parent, "package.json")) || !isAmongSources(parent);
}

/** Whether to measure a file found below `root`; `.js` and `.ts` only when it contains a component. */
export function isComponent(file: string, root: string): boolean {
  const inRoot = path.relative(root, file);
  if (/(^|[\\/])(__tests__|__mocks__|node_modules|\.next|\.nuxt)[\\/]/.test(inRoot) || isBeside(file)) return false;
  if (isInOutput(file, root)) return false;
  if (/\.[jt]sx$/.test(file) || isMarkup(file)) return true;
  const marks = [...(file.endsWith(".js") ? [/<\/[\w.]*>|\/>/] : []), ...marksOfScripts()];
  return marks.length > 0 && /\.[jt]s$/.test(file) && marks.some((mark) => mark.test(readFileSync(file, "utf8")));
}

/** Hooks that bring something from outside: a context, a store, data. */
export const OUTER_HOOK = /\b(use(?!State|Reducer|Ref|Id\b|Memo|Callback|\w*Effect)[A-Z]\w*|inject)(?=[(<])/;

/** The components that a script exports, by name; columns, data and config are none. */
function exportedComponents(text: string): string[] {
  // One pattern for both would look for the start of the list from every capital letter of the file.
  const listed = captured(text, /^export \{([^}]*)\}/gm);
  const names = [
    /^export (?:default )?(?:function|class|const(?= \w+(?:: [^=]+)? = (?![[{"'`\d]))) ([A-Z]\w*)/gm,
    /^export default (?:[\w.]+\()*([A-Z]\w*)\)*;?$/gm,
    /^(export default) (?:function\s*\(|\(|\w+ =>)/gm,
  ].flatMap((pattern) => captured(text, pattern));
  names.push(...listed.flatMap((list) => captured(list, /\b([A-Z]\w*)(?=\s*(?:,|$))/g)));
  return [...new Set(names)].filter((name) => !/^[A-Z][A-Z\d_]+$/.test(name));
}

/** What starts the app exports nothing, and an async server component cannot be measured. */
export const isMeasurable = (file: string, text: string) =>
  isComponent(file, "") &&
  (!/\.[jt]sx?$/.test(file) ||
    (exportedComponents(text).length > 0 && !/^export (default )?async\b(?! function [a-z])/m.test(text)));

const SERVER_CODE =
  /^\s*import\b[^;]*?["'](server-only|node:.*|fs|path|next\/headers|.*\b(prisma|server|auth|db)\b.*)["']/m;
const PART = /<slot\b|\{\s*(props\.)?children\s*\}/;
/** Whether it may show something without data or content from outside. */
export function showsMarkup(text: string): boolean {
  // Without a tag of its own, what it passes on may be all there is to show.
  const isWrapper = !/<[a-z]/.test(text) && /<[A-Z][^<>]*\{\s*\.\.\.\w+\s*\}/.test(text);
  return /<\w/.test(text) && !isWrapper && !PART.test(text) && !/\buse\w*(Query|SWR|Fetch)\b/.test(text);
}

/** Whether it surely shows something by itself. Read from its text, since trying takes as long as measuring. */
export function isSelfContained(file: string, text: string): boolean {
  const isOnServer = SERVER_CODE.test(text) || (/\bawait\b/.test(text) && !/["']use client["']/.test(text));
  const isPart = exportedComponents(text).length > 1 || PART.test(text);
  const needsApp = isOnServer || OUTER_HOOK.test(text);
  return (
    isMeasurable(file, text) && !needsApp && !isPart && /<(a|button|h\d|img|input|label|p|span|svg|table)\b/.test(text)
  );
}
