import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { findEntry, firstExisting, localImports, PREVIEWS, type Project } from "./project.js";
import { vueWrapper } from "./vue-sfc.js";

/** The app's theme providers, and whether they need nothing that only the running app knows. */
export type Themes = Map<ts.JsxOpeningElement, boolean>;
const PROVIDER = /(Providers?|Router|Theme|Store|Context)$/;
/** Styles for the whole page that libraries like styled-components and MUI render as an element. */
const GLOBAL_STYLES = /^(CssBaseline|\w*(Global|Base|Normalize|Reset)(Styles?|Css|CSS))$/;

/** Reads the providers around the app's root: for its entry file and what that imports, a module that wraps any component. */
export function findAppShell(project: Project): { shell?: Map<string, string>; themes: Themes } {
  const entry = findEntry(project);
  // The index of a library renders nothing itself; its components' providers are not an app's.
  const isLibrary = entry && project.framework === "react" && !/<[A-Za-z]/.test(readFileSync(entry, "utf8"));
  const start = isLibrary ? firstExisting(project.root, PREVIEWS) : entry;
  const inside = entry && !isLibrary ? localImports(entry, project) : [];
  const files = [start ?? "", ...inside].filter((file) => /\.[jt]sx?$/.test(file));
  const program = ts.createProgram(files, { allowJs: true, noResolve: true, noLib: true, types: [] });
  const checker = program.getTypeChecker();
  const sources = new Map<string, string>();
  const present = new Set<string>();
  const themes: Themes = new Map();
  for (const file of new Set(files)) {
    const tree = program.getSourceFile(file)!;
    // The layout wraps the page in <Providers>, and this file is where that comes from.
    if (checker.getSymbolsInScope(tree, ts.SymbolFlags.Value).some(({ name }) => present.has(name))) continue;
    const source = project.framework === "vue" ? vueShell(tree, checker) : reactShell(tree, checker, present, themes);
    if (source) sources.set(file, source);
  }
  for (const file of new Set([start ?? "", ...inside].filter((file) => /\bapp\.vue$/i.test(file)))) {
    const source = vueWrapper(readFileSync(file, "utf8"), project.root);
    if (source) sources.set(file, source);
  }
  return { ...(sources.size && { shell: sources }), themes };
}

const ATTRIBUTE = /^(class|className|lang|dir|data-[\w-]+)$/;

/** A module that gives `<html>` and `<body>` what the root layout or `_document` writes, without what only the running app knows. */
export function findDocumentAttributes(project: Project): { file: string; source: string } | undefined {
  const { root } = project;
  const layouts = globSync("{,src/}{app/{,*/,*/*/}layout,pages/_document}.{tsx,jsx,js}", { cwd: root });
  for (const file of [findEntry(project) ?? [], layouts.map((name) => path.join(root, name))].flat()) {
    if (!/\.[jt]sx?$/.test(file) || !/<(html|Html|body)\b/.test(readFileSync(file, "utf8"))) continue;
    const program = ts.createProgram([file], { allowJs: true, noResolve: true, noLib: true, types: [] });
    const [tree, checker] = [program.getSourceFile(file)!, program.getTypeChecker()];
    const top = new Set<ts.Statement>();
    const blocks: string[] = [];
    const visit = (node: ts.Node) => {
      node.forEachChild(visit);
      if (!ts.isJsxOpeningLikeElement(node)) return;
      const tag = node.tagName.getText().toLowerCase();
      if (tag !== "html" && tag !== "body") return;
      const body = ts.findAncestor(node, ts.isFunctionLike)?.getChildren().find(ts.isBlock);
      // A hook's answer is there only while the app renders.
      const own = body?.statements
        .filter(ts.isVariableStatement)
        .filter((one) => !/\buse([A-Z]\w*)?\(/.test(one.getText()));
      const scope = [...tree.statements, ...(own ?? [])];
      // Of `cn("a", isDark && "dark")` the first part is known.
      const known = (value: ts.Node): ts.Node[] => {
        if (declarationsFor([value], scope, checker)) return [value];
        if (ts.isCallExpression(value)) return value.arguments.flatMap(known);
        if (!ts.isTemplateExpression(value)) return [];
        return [value.head, ...value.templateSpans.flatMap((span) => [span.expression, span.literal])].flatMap(known);
      };
      for (const attribute of node.attributes.properties) {
        const isSpread = ts.isJsxSpreadAttribute(attribute);
        const name = isSpread ? "" : attribute.name.getText();
        const given = isSpread ? attribute.expression : attribute.initializer;
        const value = given && ts.isJsxExpression(given) ? given.expression : given;
        if (!value || (!isSpread && !ATTRIBUTE.test(name))) continue;
        const parts = known(value);
        const isWhole = parts[0] === value;
        // Half of a language or of a theme's name would be a wrong one.
        if (!parts.length || (!isWhole && !name.startsWith("class"))) continue;
        const needed = declarationsFor(parts, scope, checker)!;
        for (const statement of needed) if (statement.parent === tree) top.add(statement);
        const texts = parts.map((part) =>
          ts.isTemplateLiteralToken(part) ? JSON.stringify(part.text) : part.getText(),
        );
        const text = isWhole ? texts[0] : `[${texts.join()}].filter((part) => typeof part === "string").join(" ")`;
        const inside = needed.filter((statement) => statement.parent !== tree).map((statement) => statement.getText());
        const element = tag === "html" ? "document.documentElement" : "document.body";
        const object = isSpread ? text : `{ "${name}": ${text} }`;
        blocks.push(`try {\n${inside.join("\n")}\n__put(${element}, ${object});\n} catch {}`);
      }
    };
    visit(tree);
    if (!blocks.length) continue;
    const statements = tree.statements
      .filter((statement) => top.has(statement))
      .map((statement) => statement.getText());
    const put = `const __put = (element, attributes) => { for (const [name, value] of Object.entries(attributes)) if (${ATTRIBUTE}.test(name) && /^(string|number)$/.test(typeof value)) element.setAttribute(name.replace("className", "class"), value); };`;
    return { file, source: [...statements, put, ...blocks].join("\n") };
  }
}

/** `present` has the providers that files further out already bring. */
function reactShell(
  tree: ts.SourceFile,
  checker: ts.TypeChecker,
  present: Set<string>,
  themes: Themes,
): string | undefined {
  const [chain, otherwise] = ([true, false] as const).map((side) =>
    nestedProviders(tree, side)
      .map(({ openingElement }) => openingElement)
      .filter((element) => !present.has(element.tagName.getText())),
  ) as [ts.JsxOpeningElement[], ts.JsxOpeningElement[]];
  const sheets = globalStyles(tree).filter((element) => !present.has(element.tagName.getText()));
  const [first] = [...chain, ...sheets];
  if (!first) return;
  const body = ts.findAncestor(first, ts.isFunctionLike)?.getChildren().find(ts.isBlock);
  const scope = [...tree.statements, ...(body?.statements.filter(ts.isVariableStatement) ?? [])];
  // What depends on the entry's own function, like its parameters or an await, cannot be carried over.
  const isUsable = (node: ts.Node) => !!declarationsFor([node], scope, checker);
  const usable = chain.filter(isUsable);
  for (const element of chain)
    if (/^<\S*(Theme|Chakra|Mantine|ConfigProvider)|\stheme=/.test(element.getText()))
      themes.set(element, usable.includes(element));
  // They may read the theme of a provider that stays out.
  const usableSheets = usable.length === chain.length ? sheets.filter(isUsable) : [];
  if (!usable.length && !usableSheets.length) return;
  // `isRtl ? <RtlTheme>… : <Theme>…`: only the app's own state says which one it is.
  const fork = ts.findAncestor(
    usable.find((element) => !otherwise.includes(element)),
    (node): node is ts.ConditionalExpression =>
      ts.isConditionalExpression(node) && !!nestedProviders(node.whenFalse).length && isUsable(node.condition),
  );
  const other = fork ? otherwise.filter(isUsable) : [];
  const all = [...usable, ...other, ...usableSheets];
  for (const element of all) present.add(element.tagName.getText());
  const included = declarationsFor([...all, ...(fork ? [fork.condition] : [])], scope, checker)!;
  const content = `${usableSheets.map((element) => element.getText()).join("")}{children}`;
  const textOf = (isTop: boolean) =>
    included
      .filter((statement) => (statement.parent === tree) === isTop)
      .map((statement) => statement.getText())
      .join("\n");
  const wrap = (elements: ts.JsxOpeningElement[]) =>
    `<>${elements.reduceRight((inner, element) => `${element.getText()}${inner}</${element.tagName.getText()}>`, content)}</>`;
  const wrapped = fork ? `${fork.condition.getText()} ? ${wrap(usable)} : ${wrap(other)}` : wrap(usable);
  return `${textOf(true)}\nexport const __wrap = (node) => <AppShell>{node}</AppShell>;\nfunction AppShell({ children }) {\n${textOf(false)}\nreturn ${wrapped};\n}`;
}

function globalStyles(node: ts.Node): ts.JsxSelfClosingElement[] {
  // Only the app's own state decides about `isDark && <DarkGlobalStyle />`.
  if (ts.isBinaryExpression(node)) return [];
  // `isRtl ? <RtlTheme>… : <Theme>…` renders them in either branch, so one branch has them all.
  if (ts.isConditionalExpression(node)) {
    const branch = [node.whenTrue, node.whenFalse].find((side) => nestedProviders(side).length);
    return branch ? globalStyles(branch) : [];
  }
  if (ts.isJsxSelfClosingElement(node) && GLOBAL_STYLES.test(node.tagName.getText())) return [node];
  return node.getChildren().flatMap(globalStyles);
}

/** The outermost provider element and the providers nested in it, following the first branch that has any or, of `a ? b : c`, this side. */
function nestedProviders(node: ts.Node, side = true): ts.JsxElement[] {
  const isProvider = ts.isJsxElement(node) && PROVIDER.test(node.openingElement.tagName.getText());
  const branches = !side && ts.isConditionalExpression(node) ? [node.whenFalse, node.whenTrue] : node.getChildren();
  const [inner = []] = branches.map((branch) => nestedProviders(branch, side)).filter((chain) => chain.length);
  return isProvider ? [node, ...inner] : inner;
}

/** `app.use(router)`, `app.provide(…)`, `registerPlugins(app)` and the like. */
function vueShell(tree: ts.SourceFile, checker: ts.TypeChecker): string | undefined {
  const scope = [...tree.statements];
  const calls: string[] = [];
  const used: ts.Node[] = [];
  const add = (call: string, needs: ts.Node[]) => {
    if (!declarationsFor(needs, scope, checker)) return;
    calls.push(call);
    used.push(...needs);
  };
  const visit = (node: ts.Node) => {
    node.forEachChild(visit);
    if (ts.isBinaryExpression(node) && /^app\.config\.globalProperties\b/.test(node.left.getText()))
      add(`${node.getText()};`, [node.right]);
    if (!ts.isCallExpression(node)) return;
    const { expression } = node;
    const given = [...node.arguments];
    if (
      ts.isPropertyAccessExpression(expression) &&
      /^(use|provide|component|directive)$/.test(expression.name.text) &&
      /^(app|createApp\()/.test(expression.getText())
    )
      add(`app.${expression.name.text}(${given.map((argument) => argument.getText()).join(", ")});`, given);
    if (ts.isIdentifier(expression) && given.some((argument) => argument.getText() === "app"))
      add(`${node.getText()};`, [expression, ...given.filter((argument) => argument.getText() !== "app")]);
  };
  visit(tree);
  if (!calls.length) return;
  const top = declarationsFor(used, scope, checker)!.map((statement) => statement.getText());
  return `${top.join("\n")}\nexport const __wrap = (app) => {\n${calls.join("\n")}\n};`;
}

const BROWSER_GLOBALS = /^(undefined|window|document|localStorage|sessionStorage|navigator|location|matchMedia)$/;

/** The statements that declare what `nodes` use, and what these use in turn; undefined when something comes from elsewhere. */
function declarationsFor(
  nodes: readonly ts.Node[],
  scope: ts.Statement[],
  checker: ts.TypeChecker,
): ts.Statement[] | undefined {
  const included = new Set<ts.Statement>();
  const follow = (root: ts.Node): boolean => {
    const isAvailable = (node: ts.Node): boolean => {
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return true;
      if (!ts.isIdentifier(node)) return !ts.forEachChild(node, (child) => !isAvailable(child));
      const { parent, text } = node;
      const isShorthand = ts.isShorthandPropertyAssignment(parent);
      const isTag = ts.isJsxOpeningLikeElement(parent) || ts.isJsxClosingElement(parent);
      // The name of a declaration, a field or an element of HTML refers to nothing.
      if ((parent as ts.NamedDeclaration).name === node && !isShorthand) return true;
      if ((ts.isBindingElement(parent) && parent.propertyName === node) || (isTag && /^[a-z]/.test(text))) return true;
      const symbol = isShorthand
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : checker.getSymbolAtLocation(node);
      const [declaration] = symbol?.declarations ?? [];
      if (!declaration) return text in globalThis || BROWSER_GLOBALS.test(text);
      if (ts.findAncestor(declaration, (outer) => outer === root)) return true;
      const statement = scope.find((one) => one === ts.findAncestor(declaration, isStatementOrParameter));
      if (!statement || included.has(statement)) return !!statement;
      if (!ts.isSourceFile(statement.parent) && /\bawait\b/.test(statement.getText())) return false;
      included.add(statement);
      return ts.isImportDeclaration(statement) || follow(statement);
    };
    return isAvailable(root);
  };
  return nodes.every(follow) ? scope.filter((statement) => included.has(statement)) : undefined;
}

const isStatementOrParameter = (node: ts.Node) => ts.isStatement(node) || ts.isParameter(node);
