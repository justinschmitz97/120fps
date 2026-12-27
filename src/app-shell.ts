import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { filesIn } from "./env.js";
import { captured, findEntry, findPage, findPreview, localImports, posix, setupName } from "./project.js";
import type { Project } from "./types.js";
import { vueWrapper } from "./vue-sfc.js";

/** The app's theme providers, and whether they need nothing that only the running app knows. */
export type Themes = Map<ts.JsxOpeningElement, boolean>;
const PROVIDER = /(Providers?|Router|Theme|Store|Context)$/;
/** Styles for the whole page that libraries like styled-components and MUI render as an element. */
const GLOBAL_STYLES = /^(CssBaseline|\w*(Global|Base|Normalize|Reset)(Styles?|Css|CSS))$/;
const SYNTAX_ONLY: ts.CompilerOptions = { allowJs: true, noResolve: true, noLib: true, types: [] };
const ATTRIBUTE = /^(class|className|lang|dir|data-[\w-]+)$/;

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

/** A module that gives `<html>` and `<body>` what `index.html`, the root layout or `_document` write on them. When its other code may fail, `without` tells the user so. */
export function findDocumentAttributes(project: Project, notes: string[], component: string) {
  const page = findPage(project);
  const pattern = "{,src/}{app/{,*/,*/*/}layout,pages/_document}.{tsx,jsx,js}";
  const layouts = filesIn(project.root, pattern);
  const isAround = (layout: string) => component.startsWith(path.dirname(layout) + path.sep);
  const rankOf = (layout: string) => (isAround(layout) ? -layout.length : layout.length);
  layouts.sort((a, b) => rankOf(a) - rankOf(b) || a.localeCompare(b));
  const files = [page ?? [], layouts, findEntry(project) ?? []].flat();
  const hidden = /<!--[^]*?-->|<script\b[^>]*[^/]>[^]*?<\/script>/g;
  const texts = new Map(files.map((file) => [file, readFileSync(file, "utf8").replace(hidden, "")]));
  const sheet = /<link\b(?=[^>]*(?:stylesheet|fonts\.googleapis\.com\/\w))[^>]*?href=["']((?:https?:)?\/\/[^"'?]+)/g;
  const remote = [...new Set(captured([...texts.values()].join(), sheet))].join(", ");
  if (remote)
    notes.push(
      `There is no network while measuring, so these stylesheets are missing: ${remote}. To include them, install them as packages and import them.`,
    );
  const tags = /<(html|body)\s((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
  const blocks = [...(texts.get(page!) ?? "").matchAll(tags)].map(([, tag, written]) => {
    // Placeholders are filled by the server or the bundler.
    const pairs = written!.matchAll(/([\w-]+)=(?:(["'])((?:(?!\2|<%|\{\{|%\w+%)[^])*)\2|([^\s"'%<{]+))/g);
    const attributes = Object.fromEntries([...pairs].map(([, name, , quoted, bare]) => [name, quoted ?? bare]));
    return `__put("${tag}", ${JSON.stringify(attributes)});`;
  });
  const top = new Set<ts.Statement>();
  const roots = [...texts].filter(([file, text]) => /\.[jt]sx?$/.test(file) && /<(html|Html|body)\b/.test(text));
  const relative = (file: string) => posix(path.relative(project.root, file));
  for (const [file] of roots) {
    const program = ts.createProgram([file], SYNTAX_ONLY);
    const [tree, checker] = [program.getSourceFile(file)!, program.getTypeChecker()];
    const visit = (node: ts.Node) => {
      node.forEachChild(visit);
      if (!ts.isJsxOpeningLikeElement(node)) return;
      const tag = node.tagName.getText().toLowerCase();
      if (tag !== "html" && tag !== "body") return;
      const body = ts.findAncestor(node, ts.isFunctionLike)?.getChildren().find(ts.isBlock);
      // A hook's answer is there only while the app renders.
      const isOwn = (one: ts.Statement) => ts.isVariableStatement(one) && !/\buse([A-Z]\w*)?\(/.test(one.getText());
      const scope = [...tree.statements, ...(body?.statements.filter(isOwn) ?? [])];
      // Of `cn("a", isDark && "dark")` the first part is known.
      const known = (value: ts.Node): ts.Node[] => {
        if (declarationsFor([value], scope, checker)) return [value];
        if (ts.isArrayLiteralExpression(value)) return value.elements.flatMap(known);
        const callee = ts.isCallExpression(value) ? value.expression.getText() : "";
        // `["a", isDark && "dark"].filter(Boolean).join(" ")`
        if (/\.(filter|join)$/.test(callee)) return known(value.getChildAt(0).getChildAt(0));
        if (ts.isCallExpression(value) && /^(cn|cx|clsx|class[nN]ames|tw(Merge|Join))$/.test(callee))
          return value.arguments.flatMap(known);
        if (!ts.isTemplateExpression(value)) return [];
        return [value.head, ...value.templateSpans.flatMap((span) => [span.expression, span.literal])].flatMap(known);
      };
      for (const attribute of node.attributes.properties) {
        const name = ts.isJsxSpreadAttribute(attribute) ? "" : attribute.name.getText();
        const given = ts.isJsxSpreadAttribute(attribute) ? attribute.expression : attribute.initializer;
        const value = given && ts.isJsxExpression(given) ? given.expression : given;
        if (!value || (name && !ATTRIBUTE.test(name))) continue;
        const parts = known(value);
        const isWhole = parts[0] === value;
        // Half of a language or of a theme's name would be a wrong one.
        if (!parts.length || (!isWhole && !name.startsWith("class"))) continue;
        const needed = declarationsFor(parts, scope, checker)!;
        for (const statement of needed) if (statement.parent === tree) top.add(statement);
        const inside = needed.filter((statement) => statement.parent !== tree).map((statement) => statement.getText());
        const code = parts.map((one) => (ts.isTemplateLiteralToken(one) ? JSON.stringify(one.text) : one.getText()));
        const joined = isWhole ? code[0] : `[${code.join()}].filter((part) => typeof part === "string").join(" ")`;
        const object = name ? `{ "${name}": ${joined} }` : joined;
        const failed = `Measured without what ${relative(file)} writes on <${tag}>${name && ` as ${name}`}, which fails here. If it matters, set it in ${setupName(project)}.`;
        blocks.push(
          `try {\n${inside.join("\n")}\n__put("${tag}", ${object});\n} catch (error) { __fps.notes.push(${JSON.stringify(failed)} + " " + error.message); }`,
        );
      }
    };
    visit(tree);
    if (blocks.length && roots.length > 1 && !isAround(file))
      notes.push(`Of ${roots.length} files that write <html> or <body>, ${relative(file)} is the one used here.`);
    if (blocks.length) break;
  }
  if (!blocks.length) return;
  const statements = [...top].map((statement) => statement.getText());
  const put = `const __put = (tag, attributes) => { for (const [name, value] of Object.entries(attributes)) if (${ATTRIBUTE}.test(name) && /^(string|number)$/.test(typeof value)) document.querySelector(tag).setAttribute(name.replace("className", "class"), value); };`;
  // In the folder of the last file read, so that the layout's relative imports resolve.
  const from = [...top][0]?.getSourceFile().fileName ?? project.appRoot + "/index.html";
  const id = posix(path.join(path.dirname(from), "120fps.tsx"));
  const without = `Measured without what ${relative(from)} writes on <html> and <body>, since that does not run in a browser.`;
  return { id, source: [...statements, put, ...blocks].join("\n"), without: top.size ? without : undefined };
}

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
  const all = [...usable, ...usableSheets];
  for (const element of all) present.add(element.tagName.getText());
  const included = declarationsFor(all, scope, checker)!;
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
