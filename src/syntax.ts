import ts = require("typescript");
import type { Stage } from "./browser.js";
import type { Location } from "./types.js";

type Bundle = Stage["bundle"];
type Element = ts.JsxOpeningLikeElement;

const parsed = new Map<string, ts.SourceFile>();

/** Of a .vue file only the scripts, on their own lines. */
export function parse({ sourceOf }: Bundle, file: string): ts.SourceFile {
  const outside = file.endsWith(".vue") ? /(^|<\/script>)[^]*?(<script[^>]*>|$)/g : /$^/;
  const code = sourceOf(file).replace(outside, (text) => text.replace(/./g, " "));
  const key = `${file} ${code}`;
  const tree = parsed.get(key) ?? ts.createSourceFile(file.replace(/vue$/, "ts"), code, ts.ScriptTarget.Latest, true);
  parsed.set(key, tree);
  return tree;
}

/** A node and all below it of this kind, in the order of the code. */
export function nodesIn<Kind extends ts.Node>(node: ts.Node, is: (node: ts.Node) => node is Kind): Kind[] {
  const found: Kind[] = is(node) ? [node] : [];
  node.forEachChild((child) => void found.push(...nodesIn(child, is)));
  return found;
}

export const lineOf = (node: ts.Node, position = node.getStart()) =>
  node.getSourceFile().getLineAndCharacterOfPosition(position).line + 1;

const isFunction = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionLike(node) && "body" in node && !!node.body;

/** The function or class that starts on this line; of several the function with this name, else the outermost. */
export function functionNode(bundle: Bundle, { file, line }: Location, name = "") {
  const isScope = (node: ts.Node) => isFunction(node) || ts.isClassLike(node);
  const starts = (node: ts.Node) =>
    lineOf(node) === line || (isFunction(node) && lineOf(node, node.parameters.pos) === line);
  const found = nodesIn(parse(bundle, file), isScope).filter(starts);
  return found.find((node) => node.name?.getText() === name.split(".").at(-1)) ?? found[0];
}

const callee = ({ expression }: ts.CallExpression) => /\w*$/.exec(expression.getText())![0];

/** What a function is kept under or handed to, itself first: `total` and `computed` for a computed property. */
export function rolesOf(node: ts.Node): string[] {
  if (ts.isStatement(node) || ts.isVariableDeclaration(node)) return [];
  const name = ts.isCallExpression(node) ? callee(node) : (node as ts.NamedDeclaration).name?.getText();
  return [name ?? "", ...(isFunction(node.parent) ? [] : rolesOf(node.parent))];
}

/** Whether it is an effect without a list of what it depends on. */
export function runsAlways(bundle: Bundle, at: Location): boolean {
  const call = functionNode(bundle, at)?.parent;
  return !!call && ts.isCallExpression(call) && /^use\w*Effect$/.test(callee(call)) && call.arguments.length === 1;
}

/** The watcher that reads everything below what it watches; of several nobody knows which one took the time. */
export function deepWatcher(bundle: Bundle): Location | undefined {
  const found = bundle.files.flatMap((file) => {
    const code = bundle.sourceOf(file);
    const isDeep = (call: ts.CallExpression) => {
      const [source = "", , options = ""] = call.arguments.map((one) => one.getText());
      return callee(call) === "watch" && (/\bdeep: *true/.test(options) || code.includes(` ${source} = reactive`));
    };
    const calls = nodesIn(parse(bundle, file), ts.isCallExpression).filter(isDeep);
    return calls.map((call) => ({ file, line: lineOf(call) }));
  });
  return found.length === 1 ? found[0] : undefined;
}

const LOOPS = /^(map|filter|forEach|reduce|some|every|find|findIndex|flatMap|from)$/;

/** What runs a node again for every item, the innermost first; nobody knows who calls a function with a name. */
export function loopsAround(node: ts.Node): ts.Node[] {
  const { parent } = node;
  if (!parent) return [];
  const isCallback = ts.isCallExpression(parent) && LOOPS.test(callee(parent));
  if (isFunction(node)) return isCallback ? [parent, ...loopsAround(parent)] : [];
  const isBody = ts.isIterationStatement(parent, false) && node === parent.statement;
  return [...(isBody ? [parent] : []), ...loopsAround(parent)];
}

export const declares = (scope: ts.Node, name: string) =>
  nodesIn(scope, ts.isIdentifier).some(
    ({ text, parent }) =>
      text === name && (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)),
  );

/** The JSX elements with this name, in the function or class on the owner's line or else in the whole file. */
export function elementsOf(bundle: Bundle, owner: Location, isTag: (tag: string) => boolean): Element[] {
  const scope = functionNode(bundle, owner) ?? parse(bundle, owner.file);
  return nodesIn(scope, ts.isJsxOpeningLikeElement).filter(({ tagName }) => isTag(tagName.getText()));
}

export const propsOf = ({ attributes }: Element, name: string) =>
  attributes.properties.filter((one) => ts.isJsxAttribute(one) && one.name.getText() === name);

/** Whether a loop makes this element, and not one that holds it. */
export function isItem(element: Element): boolean {
  const node = ts.isJsxOpeningElement(element) ? element.parent : element;
  const isHolder = (one: ts.Node) => (isFunction(one) ? "quit" : ts.isJsxElement(one) || ts.isJsxFragment(one));
  return !ts.findAncestor(node.parent, isHolder) && loopsAround(node).length > 0;
}
