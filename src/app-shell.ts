import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { findEntry, findPreview, localImports } from "./entry.js";
import type { Project } from "./types.js";
import { vueWrapper } from "./vue-sfc.js";

/** The app's theme providers, and whether they need nothing that only the running app knows. */
export type Themes = Map<ts.JsxOpeningElement, boolean>;
const PROVIDER = /(Providers?|Router|Theme|Store|Context)$/;
/** Styles for the whole page that libraries like styled-components and MUI render as an element. */
const GLOBAL_STYLES = /^(CssBaseline|\w*(Global|Base|Normalize|Reset)(Styles?|Css|CSS))$/;
export const SYNTAX_ONLY: ts.CompilerOptions = { allowJs: true, noResolve: true, noLib: true, types: [] };

/** Reads the providers around the app's root: for its entry file and what that imports, a module that wraps any component. */
export function findAppShell(project: Project): { shell?: Map<string, string>; themes: Themes } {
  const entry = findEntry(project);
  // The index of a library renders nothing itself; its components' providers are not an app's.
  const isLibrary = entry && project.framework === "react" && !/<[A-Za-z]/.test(readFileSync(entry, "utf8"));
  const start = isLibrary ? findPreview(project) : entry;
  const inside = entry && !isLibrary ? localImports(entry, project) : [];
  const files = [...new Set([start ?? "", ...inside])];
  const program = ts.createProgram(files, SYNTAX_ONLY);
  const checker = program.getTypeChecker();
  const sources = new Map<string, string>();
  const present = new Set<string>();
  const themes: Themes = new Map();
  for (const file of files) {
    const tree = program.getSourceFile(file);
    // The layout wraps the page in <Providers>, and this file is where that comes from.
    if (tree && checker.getSymbolsInScope(tree, ts.SymbolFlags.Value).some(({ name }) => present.has(name))) continue;
    const inScript = project.framework === "vue" ? vueShell : reactShell;
    const source = tree
      ? inScript(tree, checker, present, themes)
      : /\bapp\.vue$/i.test(file) && vueWrapper(readFileSync(file, "utf8"), project.root);
    if (source) sources.set(file, source);
  }
  return { ...(sources.size && { shell: sources }), themes };
}

/** The statements of the function that this lies in. */
export const bodyAround = (node: ts.Node): ts.Statement[] => [
  ...(ts.findAncestor(node, ts.isFunctionLike)?.getChildren().find(ts.isBlock)?.statements ?? []),
];

/** `present` has the providers that files further out already bring. */
function reactShell(
  tree: ts.SourceFile,
  checker: ts.TypeChecker,
  present: Set<string>,
  themes: Themes,
): string | undefined {
  const chain = nestedProviders(tree)
    .map(({ openingElement }) => openingElement)
    // On the server it finds out the locale itself; here a made-up one takes its place.
    .filter((element) => !/^<NextIntlClientProvider(?![^]*\slocale=)/.test(element.getText()))
    .filter((element) => !present.has(element.tagName.getText()));
  const sheets = globalStyles(tree).filter((element) => !present.has(element.tagName.getText()));
  const [first] = [...chain, ...sheets];
  if (!first) return;
  const scope = [...tree.statements, ...bodyAround(first).filter(ts.isVariableStatement)];
  // What depends on the entry's own function, like its parameters or an await, cannot be carried over.
  const isUsable = (node: ts.Node) => !!declarationsFor([node], scope, checker);
  const usable = chain.filter(isUsable);
  for (const element of chain)
    if (/^<\S*(Theme|Chakra|Mantine|ConfigProvider)|\stheme=/.test(element.getText()))
      themes.set(element, usable.includes(element));
  // They may read the theme of a provider that stays out.
  const usableSheets = usable.length === chain.length ? sheets.filter(isUsable) : [];
  if (!usable.length && !usableSheets.length) return;
  const all = [...usable, ...usableSheets];
  for (const element of all) present.add(element.tagName.getText());
  const included = declarationsFor(all, scope, checker) ?? [];
  const content = `${usableSheets.map((element) => element.getText()).join("")}{children}`;
  const textOf = (isTop: boolean) =>
    included
      .filter((statement) => (statement.parent === tree) === isTop)
      .map((statement) => statement.getText())
      .join("\n");
  const wrapped = usable.reduceRight(
    (inner, element) => `${element.getText()}${inner}</${element.tagName.getText()}>`,
    content,
  );
  return `${textOf(true)}\nexport const __wrap = (node) => <AppShell>{node}</AppShell>;\nfunction AppShell({ children }) {\n${textOf(false)}\nreturn <>${wrapped}</>;\n}`;
}

function globalStyles(node: ts.Node): ts.JsxSelfClosingElement[] {
  // Only the app's own state decides about `isDark && <DarkGlobalStyle />`.
  if (ts.isBinaryExpression(node)) return [];
  if (ts.isConditionalExpression(node))
    return nestedProviders(node.whenFalse).length ? globalStyles(node.whenFalse) : [];
  if (ts.isJsxSelfClosingElement(node) && GLOBAL_STYLES.test(node.tagName.getText())) return [node];
  return node.getChildren().flatMap(globalStyles);
}

/** The outermost provider element and the providers nested in it. Of `isRtl ? <RtlTheme>… : <Theme>…` the last branch that has any: the usual case. */
function nestedProviders(node: ts.Node): ts.JsxElement[] {
  const isProvider = ts.isJsxElement(node) && PROVIDER.test(node.openingElement.tagName.getText());
  const branches = ts.isConditionalExpression(node) ? [node.whenFalse, node.whenTrue] : node.getChildren();
  const inner = branches.map(nestedProviders).find((chain) => chain.length) ?? [];
  return isProvider ? [node, ...inner] : inner;
}

/** `app.use(router)`, `app.provide(…)`, `registerPlugins(app)` and the like. */
function vueShell(tree: ts.SourceFile, checker: ts.TypeChecker): string | undefined {
  const scope = [...tree.statements];
  const calls: string[] = [];
  const used: ts.Node[] = [];
  const add = (node: ts.Node, call: string, needs: ts.Node[]) => {
    // What the app sets up only on a condition, like analytics in production, stays on it.
    const branch = ts.findAncestor(node, ts.isIfStatement);
    const isGuarded = !!branch && node.pos >= branch.thenStatement.pos && node.end <= branch.thenStatement.end;
    const all = isGuarded ? [branch.expression, ...needs] : needs;
    if (!declarationsFor(all, scope, checker)) return;
    // One that fails must not take the others with it.
    const failed = `${path.basename(tree.fileName)}: ${call.replace(/\s+/g, " ").slice(0, 60)} failed, so what it adds is missing.`;
    const attempt = `try { ${call} } catch (error) { __fps.notes.push(${JSON.stringify(failed)} + " " + error.message); }`;
    calls.push(isGuarded ? `if (${branch.expression.getText()}) ${attempt}` : attempt);
    used.push(...all);
  };
  const visit = (node: ts.Node) => {
    node.forEachChild(visit);
    if (ts.isBinaryExpression(node) && /^app\.config\.globalProperties\b/.test(node.left.getText()))
      add(node, `${node.getText()};`, [node.right]);
    if (!ts.isCallExpression(node)) return;
    const { expression } = node;
    const given = [...node.arguments];
    if (
      ts.isPropertyAccessExpression(expression) &&
      /^(use|provide|component|directive)$/.test(expression.name.text) &&
      /^(app|createApp\()/.test(expression.getText())
    )
      add(node, `app.${expression.name.text}(${given.map((argument) => argument.getText()).join(", ")});`, given);
    if (ts.isIdentifier(expression) && given.some((argument) => argument.getText() === "app"))
      add(node, `${node.getText()};`, [expression, ...given.filter((argument) => argument.getText() !== "app")]);
  };
  visit(tree);
  if (!calls.length) return;
  const top = (declarationsFor(used, scope, checker) ?? []).map((statement) => statement.getText());
  return `${top.join("\n")}\nexport const __wrap = (app) => {\n${calls.join("\n")}\n};`;
}

const BROWSER_GLOBALS = /^(undefined|window|document|localStorage|sessionStorage|navigator|location|matchMedia)$/;

/** The name of a declaration, a field or an element of HTML refers to nothing. */
function isOnlyName(node: ts.Identifier): boolean {
  const { parent, text } = node;
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  if ((parent as ts.NamedDeclaration).name === node) return true;
  if (ts.isBindingElement(parent)) return parent.propertyName === node;
  return (ts.isJsxOpeningLikeElement(parent) || ts.isJsxClosingElement(parent)) && /^[a-z]/.test(text);
}

/** The statements that declare what `nodes` use, and what these use in turn; undefined when something comes from elsewhere. */
export function declarationsFor(
  nodes: readonly ts.Node[],
  scope: ts.Statement[],
  checker: ts.TypeChecker,
): ts.Statement[] | undefined {
  const included = new Set<ts.Statement>();
  const follow = (root: ts.Node): boolean => {
    const isAvailable = (node: ts.Node): boolean => {
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return true;
      if (!ts.isIdentifier(node)) return !ts.forEachChild(node, (child) => !isAvailable(child));
      if (isOnlyName(node)) return true;
      const { parent, text } = node;
      const symbol = ts.isShorthandPropertyAssignment(parent)
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : checker.getSymbolAtLocation(node);
      const [declaration] = symbol?.declarations ?? [];
      if (!declaration) return text in globalThis || BROWSER_GLOBALS.test(text);
      if (ts.findAncestor(declaration, (outer) => outer === root)) return true;
      const statement = scope.find(
        (one) => one === ts.findAncestor(declaration, (outer) => ts.isStatement(outer) || ts.isParameter(outer)),
      );
      if (!statement || included.has(statement)) return !!statement;
      if (!ts.isSourceFile(statement.parent) && /\bawait\b/.test(statement.getText())) return false;
      included.add(statement);
      return ts.isImportDeclaration(statement) || follow(statement);
    };
    return isAvailable(root);
  };
  return nodes.every(follow) ? scope.filter((statement) => included.has(statement)) : undefined;
}
