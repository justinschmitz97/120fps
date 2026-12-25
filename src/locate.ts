import { existsSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import type { Stage } from "./browser.js";
import { captured, packageDirectory } from "./project.js";
import type { Location } from "./types.js";

/** Functions carry their exact source, which places them in the bundle and so in the project. */
export function locateCode({ bundle }: Stage, code: string): Location | undefined {
  const scripts = [...bundle.assets].filter(([asset]) => asset.endsWith(".js"));
  for (const [asset, text] of scripts) {
    const offset = text.toString().indexOf(code);
    if (offset < 0) continue;
    const before = text.toString().slice(0, offset).split("\n");
    const found = bundle.locate(asset, before.length - 1, before.at(-1)!.length);
    return found?.external ? undefined : found;
  }
}

/** The innermost project frame of a stack trace from the page. */
export function locateStack(stage: Stage, stack: string): Location | undefined {
  for (const [, asset, line, column] of stack.matchAll(/http:\/\/localhost(\/[^\s:)]+):(\d+):(\d+)/g)) {
    const found = stage.bundle.locate(asset!, Number(line) - 1, Number(column) - 1);
    if (found && !found.external) return found;
  }
}

/** The function that starts on this line, up to its closing brace. */
export function functionAt({ bundle }: Stage, { file, line }: Location): string {
  const text = bundle
    .sourceOf(file)
    .split("\n")
    .slice(line - 1)
    .join("\n");
  if (text.startsWith("<template")) return text;
  let depth = 0;
  for (let index = 0; index < text.length; index++) {
    if ("({".includes(text[index]!)) depth++;
    if (")}".includes(text[index]!) && --depth <= 0 && text[index] === "}") return text.slice(0, index);
  }
  return text;
}

export const lineIn = ({ file, line }: Location, source: string, index: number): Location => ({
  file,
  line: line + source.slice(0, index).split("\n").length - 1,
});

export function findTag({ files, sourceOf }: Stage["bundle"], name: string): Location | undefined {
  const kebab = name.replace(/(?<=[a-z\d])(?=[A-Z])/g, "-").toLowerCase();
  const tag = new RegExp(`<(${name}|${kebab})(?=[\\s/>])`);
  const file = files.find((file) => tag.test(sourceOf(file)));
  if (file) return lineIn({ file, line: 1 }, sourceOf(file), sourceOf(file).search(tag));
}

/** What a loop renders as `tag`: in the component `owner`, or the only one of its kind in the project. */
export function findItem({ files, sourceOf }: Stage["bundle"], tag: string, owner?: Location) {
  if (!/^[\w.]+$/.test(tag)) return;
  const loop = String.raw`(?:\.map|Array\.from)\((?:(?!=>)[^;])*=>\s*(?:\{(?:(?!\}\))[^])*?return\s*)?\(?\s*`;
  const pattern = new RegExp(`(?<=${loop})<${tag}\\b(?:=>|[^>])*|<${tag}\\s[^>]*?v-for=`, "g");
  const items = (owner ? [owner.file] : files).flatMap((file) =>
    [...sourceOf(file).matchAll(pattern)].map(({ index, 0: code }) => ({
      at: lineIn({ file, line: 1 }, sourceOf(file), index),
      hasKey: /\bkey=|\.\.\.|v-for=/.test(code),
    })),
  );
  return owner ? items.find(({ at }) => at.line >= owner.line) : items.length === 1 ? items[0] : undefined;
}

/** The statement that brings a package or project file into the bundle; one that takes everything comes first. */
export function findImport({ files, sourceOf }: Stage["bundle"], target: string) {
  const isTarget = (from: string) =>
    path.isAbsolute(target) ? path.parse(from).name === path.parse(target).name : `${from}/`.startsWith(`${target}/`);
  const found = files.flatMap((file) =>
    [...sourceOf(file).matchAll(IMPORT)].flatMap(({ index, 0: statement, 1: clause, 2: from }) => {
      const parts = (clause ?? "").split(/[{},]/).map((part) => part.trim());
      const names = parts.filter((part) => part && !part.startsWith("type ")).map((part) => part.split(" as ").at(-1)!);
      if (!isTarget(from!) || (clause && !names.length)) return [];
      const at = lineIn({ file, line: 1 }, sourceOf(file), index + statement.length);
      return [{ at, names, from: from!, takesAll: !!clause?.includes("*") }];
    }),
  );
  return found.find(({ takesAll }) => takesAll) ?? found[0];
}

/** How to get rid of an import that costs more than it should. */
export function loadLess(statement: ReturnType<typeof findImport>, { framework, sourceOf }: Stage["bundle"]): string {
  const { at, names = [], from = "", takesAll } = statement ?? {};
  if (!at) return "Load it only when it is needed, with import().";
  const uses = usesOf(sourceOf(at.file), at.file, names);
  // Of `z.object` the bundler already keeps only `object`.
  if (takesAll && !uses?.every(({ parent }) => ts.isPropertyAccessExpression(parent) || ts.isQualifiedName(parent)))
    return `Import what you use from "${from}" by name: ${names[0]} holds the whole package.`;
  const used = names.join(", ") || `"${from}"`;
  if (existsSync(path.join(packageDirectory(from, path.dirname(at.file)) ?? "", `${names[0]}.js`)))
    return `Import ${used} from a file of its own, like "${from}/${names[0]}": "${from}" always comes whole.`;
  if (!names.length || (uses?.length && uses.every((use) => ts.findAncestor(use, canWait))))
    return `Load it where ${used} is used, with await import("${from}").`;
  const lazy = framework === "vue" ? "defineAsyncComponent(() => import(…))" : "lazy(() => import(…)) in <Suspense>";
  return `Move what uses ${used} into a component in a file of its own and load that with ${lazy} once it is needed. If this file does little else, load the file itself that way.`;
}

/** Where a file uses these names; undefined when its template does. */
function usesOf(code: string, file: string, names: string[]): ts.Node[] | undefined {
  const isVue = file.endsWith(".vue");
  const script = isVue ? captured(code, /<script[^>]*>([\s\S]*?)<\/script>/g).join("\n") : code;
  const template = isVue ? code.replace(/<script[^>]*>[\s\S]*?<\/script>/g, "").replaceAll("-", "") : "";
  if (names.some((name) => new RegExp(`\\b${name}\\b`, "i").test(template))) return;
  const uses: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node) && names.includes(node.text)) uses.push(node);
    node.forEachChild(visit);
  };
  visit(ts.createSourceFile(isVue ? `${file}.ts` : file, script, ts.ScriptTarget.Latest, true));
  return uses;
}

/** Rendering, hooks and the top of a module cannot wait for an import. */
function canWait(node: ts.Node): boolean {
  if (!ts.isFunctionLike(node)) return false;
  if (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Async) return true;
  let owner: ts.Node = node;
  while (ts.isCallExpression(owner.parent) || ts.isJsxExpression(owner.parent)) owner = owner.parent;
  const named = ts.isFunctionDeclaration(owner) || ts.isMethodDeclaration(owner) ? owner : owner.parent;
  return /^(on|handle)[A-Z]/.test((named as ts.NamedDeclaration).name?.getText() ?? "");
}

const IMPORT = /^[ \t]*(?:import|export)\s+(?!type\b)(?:([^;"'()]*?)\s*from\s*)?["']([^"']+)["']/gm;
