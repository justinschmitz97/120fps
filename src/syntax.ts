import ts = require("typescript");
import { isMarkup } from "./component-files.js";
import { posix } from "./files.js";
import { UserError, type Bundle, type Location } from "./types.js";

type Element = ts.JsxOpeningLikeElement;

const answers = new WeakMap<Bundle, Map<string, unknown>>();

/** Thousands of frames of a profile ask the same about the few files of a bundle. */
export function once<Answer>(bundle: Bundle, question: string, find: () => Answer): Answer {
  const known = answers.get(bundle) ?? new Map<string, unknown>();
  answers.set(bundle, known);
  if (!known.has(question)) known.set(question, find());
  return known.get(question) as Answer;
}

export function parseText(file: string, text: string): ts.SourceFile {
  const outside = isMarkup(file) ? /(^|<\/script>)[^]*?(<script[^>]*>|$)/g : /$^/;
  const code = text.replace(outside, (part) => part.replace(/./g, " "));
  return ts.createSourceFile(isMarkup(file) ? `${file}.ts` : file, code, ts.ScriptTarget.Latest, true);
}
export const parse = (bundle: Bundle, file: string) => once(bundle, file, () => parseText(file, bundle.sourceOf(file)));

/** A node and all below it of this kind, in the order of the code. */
export function nodesIn<Kind extends ts.Node>(node: ts.Node, is: (node: ts.Node) => node is Kind): Kind[] {
  const found: Kind[] = is(node) ? [node] : [];
  node.forEachChild((child) => void found.push(...nodesIn(child, is)));
  return found;
}

export const lineOf = (node: ts.Node, position = node.getStart()) =>
  node.getSourceFile().getLineAndCharacterOfPosition(position).line + 1;

export const isFunction = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionLike(node) && "body" in node && !!node.body;

/** The function or class that starts on this line; of several the function with this name, else the outermost. */
export function functionNode(bundle: Bundle, { file, line }: Location, name = "") {
  const scopes = once(bundle, `functions of ${file}`, () =>
    nodesIn(parse(bundle, file), (node) => isFunction(node) || ts.isClassLike(node)).map((node) => ({
      node,
      // Its decorators come before the line that a stack or a profile names.
      lines: [lineOf(node), lineOf(node, isFunction(node) ? node.parameters.pos : node.name?.getStart())],
    })),
  );
  const found = scopes.filter(({ lines }) => lines.includes(line)).map(({ node }) => node);
  return found.find((node) => node.name?.getText() === name.split(".").at(-1)) ?? found[0];
}

export const callee = ({ expression }: ts.CallExpression) => /\w*$/.exec(expression.getText())?.[0] ?? "";

/** What a function is kept under or handed to, itself first: `total` and `computed` for a computed property. */
export function rolesOf(node: ts.Node): string[] {
  if (ts.isStatement(node) || ts.isVariableDeclaration(node)) return [];
  const name = ts.isCallExpression(node) ? callee(node) : (node as ts.NamedDeclaration).name?.getText();
  return [name ?? "", ...(isFunction(node.parent) ? [] : rolesOf(node.parent))];
}

const EFFECT = /^use(Layout|Insertion)?Effect$/;
/** Whether it is an effect of React without a list of what it depends on; a hook around one may bring its own. */
export function runsAlways(bundle: Bundle, at: Location): boolean {
  const call = functionNode(bundle, at)?.parent;
  return !!call && ts.isCallExpression(call) && EFFECT.test(callee(call)) && call.arguments.length === 1;
}

const LOOPS = /^(map|filter|forEach|reduce|some|every|find|findIndex|flatMap|from|repeat)$/;

/** `<For each={rows}>{(row) => …}</For>`, as Solid writes a loop. */
export const isList = (node: ts.Node): node is ts.JsxElement =>
  ts.isJsxElement(node) && /^(For|Index|Repeat)$/.test(node.openingElement.tagName.getText());

/** What runs a node again for every item, the innermost first; nobody knows who calls a function with a name. */
export function loopsAround(node: ts.Node): ts.Node[] {
  const { parent } = node;
  if (!parent) return [];
  const isCallback = ts.isCallExpression(parent) && LOOPS.test(callee(parent));
  // The parent of a file's own statements has none.
  const list: ts.Node | undefined = parent.parent;
  if (isFunction(node) && list && isList(list)) return [list, ...loopsAround(list)];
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

/** Whether a loop makes this element, and not one that holds it. */
export function isItem(element: Element): boolean {
  const node = ts.isJsxOpeningElement(element) ? element.parent : element;
  const isHolder = (one: ts.Node) => (isFunction(one) ? "quit" : ts.isJsxElement(one) || ts.isJsxFragment(one));
  return !ts.findAncestor(node.parent, isHolder) && loopsAround(node).length > 0;
}

export function syntaxError(file: string, { messageText, start, file: source }: ts.Diagnostic): UserError {
  return new UserError(`Syntax error: ${ts.flattenDiagnosticMessageText(messageText, " ")}`, {
    kind: "build",
    at: { file, line: (source?.getLineAndCharacterOfPosition(start ?? 0).line ?? 0) + 1 },
  });
}

/** Names the line, which neither Node.js nor the bundler always does. */
export function jsonError(file: string, text: string): UserError | undefined {
  try {
    JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (cause) {
    const { message } = cause as Error;
    const { error } = ts.readConfigFile(posix(file), () => text);
    if (error?.file) return syntaxError(file, error);
    // TypeScript allows comments and a last comma.
    const [, line = 1] = message.match(/\(line (\d+)/) ?? [];
    return new UserError(`Syntax error: ${message}`, { kind: "build", at: { file, line: Number(line) } });
  }
}
