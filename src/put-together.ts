import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { isBeside, modulesAt } from "./component-files.js";
import { localImport } from "./entry.js";
import { isFile, pathIn, posix, quotedPath, sourceFiles } from "./files.js";
import { mappedPaths } from "./project.js";
import { nodesIn, parseText } from "./syntax.js";
import type { BundleInput, Together } from "./types.js";
import { OPEN } from "./value-writer.js";

type Element = ts.JsxElement | ts.JsxSelfClosingElement;

const isElement = (node: ts.Node): node is Element => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
const openingOf = (element: Element) => (ts.isJsxElement(element) ? element.openingElement : element);
const tagOf = (element: Element) => openingOf(element).tagName.getText();

/** What does not depend on the rest of the file; a dialog is open, and all that goes by a value has the same one. */
function fixedProps(element: Element, isPart: boolean): string[] {
  return openingOf(element).attributes.properties.flatMap((one) => {
    if (!ts.isJsxAttribute(one)) return [];
    const { initializer } = one;
    const name = one.name.getText();
    const given = initializer && ts.isJsxExpression(initializer) ? initializer.expression : initializer;
    const isKeyword = given?.kind === ts.SyntaxKind.TrueKeyword || given?.kind === ts.SyntaxKind.FalseKeyword;
    if (!given || ts.isLiteralExpression(given) || isKeyword) return one.getText();
    if (isPart && OPEN.test(name)) return name;
    return isPart && name === "value" ? `value="value"` : [];
  });
}

const BUTTON = `<button type="button">Text</button>`;

/** Its parts and plain elements; other components give way to what is in them, or to a button where a part wants one element. */
function written(node: ts.Node, parts: Map<string, string>): string {
  if (ts.isJsxText(node)) return node.text.trim() && node.getText();
  if (ts.isJsxExpression(node) && node.expression && ts.isStringLiteralLike(node.expression)) return node.getText();
  if (ts.isConditionalExpression(node)) return written(node.whenTrue, parts);
  if (!isElement(node)) {
    const inside: string[] = [];
    node.forEachChild((child) => void inside.push(written(child, parts)));
    return inside.join("");
  }
  const tag = tagOf(node);
  const isPart = parts.has(tag);
  const props = fixedProps(node, isPart);
  const children = ts.isJsxElement(node) ? [...node.children] : [];
  const wantsOne = props.includes("asChild");
  const only = children.find(isElement);
  const isPlain = only && /^[a-z]/.test(tagOf(only));
  const content =
    wantsOne && !isPlain
      ? BUTTON
      : (wantsOne && only ? [only] : children).map((child) => written(child, parts)).join("");
  if (!isPart && !/^[a-z]/.test(tag)) return content;
  const start = [tag, ...props].join(" ");
  return ts.isJsxElement(node) ? `<${start}>${content || "Text"}</${tag}>` : `<${start} />`;
}

/** What another file imports of this one, by the names it uses. */
function importedParts(tree: ts.SourceFile, user: string, { file, project }: BundleInput): Map<string, string> {
  const isThis = (specifier: string) => {
    const mapped = mappedPaths(specifier, user).flatMap(modulesAt).find(isFile);
    return path.relative(mapped ?? localImport(specifier, user, project) ?? "", file) === "";
  };
  const imports = tree.statements.filter(ts.isImportDeclaration);
  const own = imports.filter(({ moduleSpecifier }) => isThis(moduleSpecifier.getText().slice(1, -1)));
  const bound = own.flatMap(({ importClause }) => importClause?.namedBindings ?? []);
  const names = bound.flatMap((one) => (ts.isNamedImports(one) ? [...one.elements] : []));
  return new Map(names.map(({ name, propertyName = name }) => [name.text, propertyName.getText()]));
}

/** A set of parts the way a file of the project puts it together, of several the one with most kinds of them. */
export function putTogether(input: BundleInput): Together | undefined {
  const { file, exportName, project } = input;
  const { dir, name } = path.parse(file);
  const stem = name === "index" ? path.basename(dir) : name;
  const uses = sourceFiles("**/*.{tsx,jsx,js}", project.workspace).flatMap((user) => {
    const text = readFileSync(user, "utf8");
    if (user === file || isBeside(user) || !text.includes(exportName) || !text.includes(stem)) return [];
    const tree = parseText(user, text);
    const parts = importedParts(tree, user, input);
    const isPart = (node: ts.Node): node is Element => isElement(node) && parts.has(tagOf(node));
    const outermost = nodesIn(tree, isPart).filter((element) => !ts.findAncestor(element.parent, isPart));
    return outermost.flatMap((element) => {
      const used = new Set(nodesIn(element, isPart).map(tagOf));
      if (used.size < 2 || ![...used].some((one) => parts.get(one) === exportName)) return [];
      const imported = [...used].map((one) => `${parts.get(one)} as ${one}`).join(", ");
      const code = `import { ${imported} } from ${quotedPath(file)};\nexport default () => ${written(element, parts)};`;
      const names = [...used].map((one) => parts.get(one) ?? "");
      return { parts: names, code, from: pathIn(project.root, user) };
    });
  });
  // What a script writes from a template is not the app.
  const isAside = ({ from }: { from: string }) => +/(^|\/)(scripts|templates?|fixtures)\//.test(from);
  const [best] = uses.sort(
    (a, b) => isAside(a) - isAside(b) || b.parts.length - a.parts.length || a.code.length - b.code.length,
  );
  return best && { id: `${posix(file)}?120fps-together`, ...best };
}
