import { existsSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { isMarkup } from "./component-files.js";
import { packageDirectory } from "./packages.js";
import { elementsOf, functionNode, isItem, lineOf, once } from "./syntax.js";
import type { Bundle, Location } from "./types.js";

type On = { bundle: Bundle };

/** Functions carry their exact source, which places them in the output, with lines from zero, and so in the sources. */
export const findCode = ({ bundle }: On, code: string, name?: string) =>
  once(bundle, `code of ${name}: ${code}`, () => searchCode(bundle, code, name));

function searchCode(bundle: Bundle, code: string, name?: string) {
  const scripts = [...bundle.assets].filter(([asset]) => asset.endsWith(".js"));
  const found = scripts.flatMap(([asset, content]) => {
    const text = content.toString();
    const starts: number[] = [];
    for (let at = code ? text.indexOf(code) : -1; at >= 0; at = text.indexOf(code, at + code.length)) starts.push(at);
    return starts.map((start) => ({
      asset,
      text,
      start,
      before: text.slice(text.lastIndexOf("\n", start - 1) + 1, start),
    }));
  });
  // Of several with the same code only the variable it is kept in tells which one it is.
  const isNamed = ({ before }: (typeof found)[0]) =>
    /(\w+)(\$\d+)? = [^\n]*$/.exec(before)?.[1] === name?.replace(/\$\d+$/, "");
  const [match, another] = found.length > 1 && name !== undefined ? found.filter(isNamed) : found.slice(0, 1);
  if (!match || another) return;
  const { asset, text, start, before } = match;
  let line = 0;
  for (let end = text.indexOf("\n"); end >= 0 && end < start; end = text.indexOf("\n", end + 1)) line++;
  return { asset, line, at: bundle.locate(asset, line, before.length) };
}

export function locateCode(stage: On, code: string): Location | undefined {
  const { at } = findCode(stage, code) ?? {};
  return at?.external ? undefined : at;
}

export function locateStack({ bundle }: On, stack: string): Location | undefined {
  const frames = stack.split("\n").map((line) => locateFrame(bundle, line));
  return frames.find((found) => found && !found.external);
}

export function locateFrame(bundle: Bundle, line: string): ReturnType<Bundle["locate"]> {
  const [, asset, row, column] = /http:\/\/localhost(\/[^\s:)]+):(\d+):(\d+)/.exec(line) ?? [];
  return asset ? bundle.locate(asset, Number(row) - 1, Number(column) - 1) : undefined;
}

/** The function that starts on this line with its last one, or all of a template or <script setup>. */
export function functionAt({ bundle }: On, at: Location, name = ""): string {
  const all = bundle.sourceOf(at.file).split("\n");
  const lines = all.slice(at.line - 1);
  if (lines[0]?.startsWith("<template") || name.startsWith("The setup"))
    return lines.join("\n").replace(/\n<\/.*/s, "");
  const node = functionNode(bundle, at, name);
  return lines.slice(0, node ? lineOf(node, node.end) - at.line + 1 : 1).join("\n");
}

export const lineIn = ({ file, line }: Location, source: string, index: number): Location => ({
  file,
  line: line + source.slice(0, index).split("\n").length - 1,
});

/** Where a template or JSX has this tag: in the component `owner`, or in the whole project. */
export function findTags(bundle: Bundle, tag: string, owner?: Location) {
  if (!/^[\w.]+$/.test(tag)) return [];
  // The lower-case spelling of a single word is a native element.
  const kebab = tag.replace(/(?<=[a-z\d])(?=[A-Z])/g, "-").toLowerCase();
  const pattern = new RegExp(`<(${tag}${kebab.includes("-") ? `|${kebab}` : ""})(?=[\\s/>])[^>]*`, "g");
  return (owner ? [owner] : bundle.files.map((file) => ({ file, line: 0 }))).flatMap((scope) => {
    const { file } = scope;
    const code = bundle.sourceOf(file);
    const inTemplate = [...(isMarkup(file) ? code.matchAll(pattern) : [])].map(({ index, 0: text }) => {
      return { at: lineIn({ file, line: 1 }, code, index), hasKey: true, isItem: /\sv-for=/.test(text), text };
    });
    const inJsx = elementsOf(bundle, scope, (name) => name === tag).map((element) => {
      const { properties } = element.attributes;
      const hasKey = properties.some((one) => ts.isJsxSpreadAttribute(one) || one.name.getText() === "key");
      return { at: { file, line: lineOf(element) }, hasKey, isItem: isItem(element), text: element.getText() };
    });
    return [...inTemplate, ...inJsx];
  });
}

/** As they are called on the page: `@click` is `onClick` there. Directives and the key are not among them. */
export const attributesOf = (tag: string) =>
  [...tag.matchAll(/\s(@?):?(?!v-|key=|ref=)([\w-]+)[\w.]*=/g)].map(([, at, name = ""]) =>
    at ? `on${name.charAt(0).toUpperCase()}${name.slice(1)}` : name,
  );

/** The statement of each file that brings a package or project file into the bundle. */
export function findImports({ files, sourceOf }: Bundle, target: string) {
  const isTarget = (from: string) =>
    path.isAbsolute(target) ? path.parse(from).name === path.parse(target).name : `${from}/`.startsWith(`${target}/`);
  const found = files.flatMap((file) =>
    [...sourceOf(file).matchAll(IMPORT)].flatMap(({ index, 0: statement, 1: clause, 2: from = "" }) => {
      const parts = (clause ?? "").split(/[{},]/).map((part) => part.trim());
      const names = parts.filter((part) => part && !part.startsWith("type ")).map((part) => part.replace(/.* as /, ""));
      if (!isTarget(from) || (clause && !names.length)) return [];
      const at = lineIn({ file, line: 1 }, sourceOf(file), index + statement.length);
      return [{ at, names, from, takesAll: !!clause?.includes("*") }];
    }),
  );
  return [...Map.groupBy(found, ({ at }) => at.file).values()].flatMap((inFile) => {
    // Of components with a file each in the package nobody knows which one is the large one.
    const all = inFile.flatMap(({ names }) => names);
    const areComponents = all.every((name) => /^[A-Z]/.test(name));
    const [first] = inFile.map((one) => (areComponents ? { ...one, names: all } : one));
    return inFile.find(({ takesAll }) => takesAll) ?? first ?? [];
  });
}

/** One that takes everything comes first. */
export function findImport(bundle: Bundle, target: string) {
  const found = findImports(bundle, target);
  return found.find(({ takesAll }) => takesAll) ?? found[0];
}

/** What that says of an import without which nothing shows: loading it later gains nothing. */
export const IS_NEEDED = /^This (needs|calls) |, so it cannot load later/;

export function adviseLighterImport(statement: ReturnType<typeof findImport>, bundle: Bundle): string {
  const { at, names = [], from = "", takesAll } = statement ?? {};
  if (!at) return "Load it only when it is needed, with import().";
  // Of `z.object` the bundler already keeps only `object`.
  const whole = new RegExp(`(?<!as |[.\\w])${names[0]}\\b(?!\\.)`);
  const source = bundle.sourceOf(at.file);
  const [, alias] = new RegExp(`\\b(\\w+) = ${names[0]}\\b`).exec(source) ?? [];
  if ([names[0], alias].some((name) => name && source.includes(`${name}[`)))
    return `If you can list every name that is looked up in "${from}", import those into an object of your own and look them up there: a name left out shows nothing. Else move that part into a file of its own and load it with ${bundle.framework.words.lazy}.`;
  if (takesAll && whole.test(source))
    return `Import what you use from "${from}" by name: ${names[0]} holds the whole package.`;
  const used = names.join(", ") || `"${from}"`;
  if (existsSync(path.join(packageDirectory(from, path.dirname(at.file)) ?? "", `${names[0]}.js`)))
    return `Import ${used} from a file of its own, like "${from}/${names[0]}": "${from}" always comes whole.`;
  const lazily = `into a file of its own and load that with ${bundle.framework.words.lazy}`;
  // No component is used by calling a method of it, as `toast.success()` does.
  const isShown = (name: string) => /^(use)?[A-Z]/.test(name) && !RegExp(`\\b${name}\\.\\w+\\(`).test(source);
  const isAtOnce = (name: string) => new RegExp(`^\\S.*= ${name}\\b`, "m").test(source);
  // What makes something while the file loads, like tv(), is needed by whatever takes the file.
  if (names.every((name) => !isShown(name)) && names.some(isAtOnce))
    return `${path.basename(at.file)} calls ${used} as it loads, so it cannot load later: keep it, unless a smaller package can do the same.`;
  if (names.some((name) => isShown(name) || isAtOnce(name)))
    return `This ${/^use[A-Z]/.test(used) ? `calls ${used} while rendering` : `needs ${used} to show up`}, so move the part with it ${lazily}.`;
  return `Load ${used} once it is needed: with await import("${from}") in a handler or an async function; if rendering needs it, move that part ${lazily}.`;
}

const IMPORT = /^[ \t]*(?:import|export)\s+(?!type\b)(?:([^;"'()]*?)\s*from\s*)?["']([^"']+)["']/gm;
