import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import type { Plugin } from "vite";
import { posix, RUNTIME, quotedPath, sourceFiles } from "../files.js";
import { contextAt } from "../missing-provider.js";
import { addKnownProvider } from "../providers.js";
import { importPackage, installing, packageDirectory, readPackage } from "../packages.js";
import { callee, isItem, isList, lineOf, loopsAround, nodesIn, parse } from "../syntax.js";
import { UserError, type Bundle, type BundleInput, type Location, type Project } from "../types.js";
import type { OwnConfig } from "../user-config.js";
import { SOLID } from "./facts.js";
import type { Framework } from "./index.js";
import { react, shellOf, wrapIn } from "./react.js";

const MEMO = "createMemo";
/** Made anew for each view, and inside of render, as all that belongs to it. */
const SHELL = {
  wrap: "(node) => () => <AppShell>{node()}</AppShell>",
  props: "props",
  children: "{props.children}",
};

/** In Solid 2 a context is a tag itself, whatever its name: `<Words value={…}>`. */
function isContext({ tagName, attributes }: ts.JsxOpeningElement): boolean {
  const [given, another] = attributes.properties;
  return /^[A-Z]/.test(tagName.getText()) && given?.name?.getText() === "value" && !another;
}

/** They take routes and not the component as children, so the page has one of its own. */
const ROUTERS = ["Router", "HashRouter", "MemoryRouter", "StaticRouter"];

export const solid: Framework = {
  ...SOLID,
  id: "solid",
  name: "Solid",
  packages: ["solid-js", "@solidjs/web", "@solidjs/router"],
  mounts: /(?<![.\w])(render|hydrate)\(\s*\(\)\s*=>/,
  layouts: [[/[\\/]app\.[jt]sx$/, /^routes[\\/]/]],
  plugins: async (input, own) => [webOf(input.project), ...(await compiler(input, own))],
  imports: `import * as solid from "solid-js";
import { render } from "120fps:solid-web";
import { anyData, anyValue as any } from ${quotedPath(path.join(RUNTIME, "values.js"))};
import { elementsWith } from ${quotedPath(path.join(RUNTIME, "solid.js"))};
const h = elementsWith(solid.createComponent);`,
  given: () => "solid, render, h",
  known: [
    {
      when: /router primitives can be only used inside a Route|^@solidjs\/router$/,
      imports: `import * as __router from "@solidjs/router";`,
      // Of a route with two paths the page stays when a link leads from one to the other.
      wrap: `(node) => {
  const { createRouter, memoryHistory, createMemoryHistory, MemoryRouter, Route } = __router;
  const [at, component] = [PATH.replace(/\\$\\w*/g, "1"), () => node()];
  const path = [PATH.replace(/\\$(\\w+)/g, ":$1"), "*"];
  // Version 2, for Solid 2.
  if (memoryHistory) return h(createRouter({ routes: [{ path, component }], history: memoryHistory(at) }), null);
  const history = createMemoryHistory();
  history.set({ value: at });
  return h(MemoryRouter, { history }, h(Route, { path, component }));
}`,
    },
    {
      when: /No QueryClient set|^@tanstack\/solid-query$/,
      imports: `import { QueryClient as __Client, QueryClientProvider as __Query } from "@tanstack/solid-query"; const __client = new __Client({ defaultOptions: { queries: { retry: false } } });`,
      wrap: `(node) => h(__Query, { client: __client }, node)`,
    },
    {
      when: /<MetaProvider \/> should be in the tree|^@solidjs\/meta$/,
      imports: `import { MetaProvider as __Meta } from "@solidjs/meta";`,
      wrap: `(node) => h(__Meta, null, node)`,
    },
  ],
  arrange: ({ shells, providers, data }) => [...providers, ...shells, ...data],
  parentOf(message, input, at) {
    // Solid 2 throws the same for every context, so only the call says whose it is.
    const libraries = at && /^"?Context has no provider/.test(message) ? librariesAt(at) : [];
    const [known] = libraries.flatMap((library) => addKnownProvider(library, input)?.slice(0, 1) ?? []);
    if (known) return known;
    const own = react.parentOf?.(message, input, at);
    const giver = !own && at && giverOf(message, at, input.project);
    const parent = giver ? wrapIn(giver, input) : own;
    return parent && { ...parent, wrap: parent.wrap.replace("React.createElement(", "h(") };
  },
  shell(file, project) {
    const present = new Set([...file.present, ...ROUTERS]);
    const code = shellOf({ ...file, present }, isFirst(project) ? SHELL : { ...SHELL, isContext });
    for (const name of present) if (!ROUTERS.includes(name)) file.present.add(name);
    return code;
  },
  findRow(bundle, tag) {
    const scripts = bundle.files.filter((file) => /\.[jt]sx$/.test(file));
    const elements = scripts.flatMap((file) => nodesIn(parse(bundle, file), ts.isJsxOpeningLikeElement));
    // Of a component the page only has its outermost element.
    const names = [tag, ...elements.filter((one) => one.tagName.getText() === tag).flatMap(componentOf)];
    const [row, another] = elements.filter((one) => names.includes(one.tagName.getText()) && isItem(one));
    // Which of several loops is the long one, the code does not tell.
    return row && !another ? { at: { file: row.getSourceFile().fileName, line: lineOf(row) } } : undefined;
  },
  // Not the stores of Solid 1: setting one draws the page at once, from the same file.
  reads: /[\\/]@solidjs[\\/]signals[\\/]/,
  kinds: [
    [/^create(Memo|Computed|Projection|Selector)$/, "memo"],
    [/^(create(Render|Tracked)?Effect|onMount|onSettled)$/, "effect"],
  ],
  describe(name, at, bundle) {
    const { base } = path.parse(at.file);
    if (/\._?\$\$\w+$/.test(name)) return { name: `A handler in the JSX of ${base}`, at, kind: "callback" };
    const list = name === "children" && listAt(bundle, at);
    if (list) return { name: `${ROW} ${base}`, at: { ...at, line: lineOf(list) } };
    // What it reads is in a getter for a component, `get each`, and in a function without a name for an element.
    const line = /^(get [\w$]+|children)?$/.test(name) && lineInJsx(bundle, at);
    if (line) return { name: `${JSX} ${base}`, at: { ...at, line } };
  },
  advise({ bundle }, hot, metric) {
    const { name, hook } = hot;
    const isMount = metric === "mount";
    if (hook === "memo")
      return `It is in a ${MEMO} already, which runs again for each change of what it reads: do less in it, or, if it reads more than its slow part needs, keep that part in a memo of its own.`;
    if (hook === "effect" && !isMount)
      return "It runs again for each change of what it reads: do less in it, or have it read only what it needs.";
    if (name.startsWith(ROW))
      return "It runs for every row that is new: do less for each, prepare the values where the data is loaded, or show fewer rows at once.";
    // Everything that its data is for runs once already, with a memo or without.
    if (!hook && metric === "update" && !isShared(bundle, hot))
      return `Do less here, or give it less to work on: it runs once when the data changes, and a ${MEMO} would do that, too. One only helps if several places or rows show the same result, or against changes of other data.`;
    if (name.startsWith(JSX) && !isMount)
      return `Compute this in a ${MEMO}, for a list one for all rows: JSX does it again for each change of what it reads, and at every place that shows it.`;
    // Nothing calls a component again, so there is no result to keep.
    if (!hook && /^[A-Z]\w*$/.test(name))
      return `${name} runs once for each one on the page: move what is the same for all of them out of it, and what the first view does not need into a handler.`;
    if (!hook && isMount && isShared(bundle, hot))
      return `It runs for several places or rows: where the result is the same for all of them, compute it once in a ${MEMO} above them. Else do less here for the first view, or do it where the data is loaded.`;
    // The first time a memo takes just as long.
    if (!hook && isMount)
      return `Do less here for the first view, or do it where the data is loaded. A ${MEMO} only helps if several places or rows show the same result.`;
  },
  words: {
    provide(key, value, project) {
      const tag = isFirst(project) ? `${key}.Provider` : key;
      return `default (props) => <${tag} value={${value}}>{props.children}</${tag}>`;
    },
    around: (name) => `default (props) => <${name} {...FILL_IN}>{props.children}</${name}>`,
    update: "changed data",
    memo: MEMO,
    cleanup: "In onCleanup,",
    lazy: "lazy(() => import(…)) inside a <Suspense>, in Solid 2 a <Loading>, which shows a placeholder first",
    once: (name) =>
      `Call ${name} in a ${MEMO}, for the rows of a list in one above it that they all read: it keeps the result until something changes that it read.`,
  },
};

/** Whether its result is needed more than once: for each row, or by the same call or component in another place. */
function isShared(bundle: Bundle, { name, at }: { name: string; at?: Location }, seen = [name]): boolean {
  const trees = bundle.files.filter((file) => /\.[jt]sx?$/.test(file)).map((file) => parse(bundle, file));
  const calls = trees.flatMap((tree) => nodesIn(tree, ts.isCallExpression)).filter((one) => callee(one) === name);
  const elements = trees.flatMap((tree) => nodesIn(tree, ts.isJsxOpeningLikeElement));
  const tags = elements.filter(({ tagName }) => tagName.getText() === name);
  const isHere = (node: ts.Node) => node.getSourceFile().fileName === at?.file && isAround(node, at.line);
  const inJsx = trees.flatMap((tree) => nodesIn(tree, ts.isJsxExpression)).filter(isHere);
  const uses = [...calls, ...tags];
  const spots: ts.Node[] = uses.length ? uses : inJsx;
  if (tags.length > 1 || new Set(calls.map((one) => one.getText())).size < calls.length) return true;
  if (spots.some((one) => loopsAround(one).length > 0)) return true;
  // The function or component around it may be the one that is used more often.
  const callers = spots.flatMap((one) =>
    nameOf(ts.findAncestor(one, (node) => ts.isFunctionLike(node) && !!nameOf(node))),
  );
  return callers.some((one) => !!one && !seen.includes(one) && isShared(bundle, { name: one }, [...seen, one]));
}

const nameOf = (owner: ts.Node | undefined) =>
  owner && (ts.isVariableDeclaration(owner.parent) ? owner.parent : (owner as ts.FunctionDeclaration)).name?.getText();

/** The packages that the code on this line takes something from. */
function librariesAt({ file, line }: Location): string[] {
  const text = readFileSync(file, "utf8");
  const used: string[] = text.split("\n")[line - 1]?.match(/[\w$]+/g) ?? [];
  const imports = [...text.matchAll(/^import\s+([^;"']+?)\s+from\s*["']([^"']+)/gm)];
  return imports.flatMap(([, names = "", from = ""]) =>
    names.match(/[\w$]+/g)?.some((name) => used.includes(name)) ? from : [],
  );
}

/** The component that gives a context its value, as a popover does for its parts. */
function giverOf(message: string, at: Location, project: Project) {
  const context = contextAt(message, at, project);
  if (!context || !("file" in context)) return;
  // Of a monorepo, a drawer takes it from the package of the dialog.
  const manifest = ts.findConfigFile(path.dirname(context.file), ts.sys.fileExists, "package.json");
  for (const file of sourceFiles("**/*.{tsx,jsx}", manifest ? path.dirname(manifest) : project.root)) {
    const text = readFileSync(file, "utf8");
    const [before = "", after] = text.split(new RegExp(`(?:<|createComponent\\()${context.key}(?:\\.Provider)?[\\s,]`));
    const name = after && before.match(/(?<=^(?:export (?:default )?)?(?:function|const) )[A-Z]\w*/gm)?.at(-1);
    if (!name) continue;
    const isDefault = new RegExp(`^export default (function )?${name}\\b`, "m").test(text);
    const isExported = new RegExp(`^export ((function|const) ${name}\\b|\\{[^}]*\\b${name}\\b)`, "m").test(text);
    // An optional name or id may tie it to parts that ask for the same one.
    if (isDefault || isExported) return { name, file, from: posix(file), isDefault, isBare: true };
  }
}

const JSX = "The JSX of";
const ROW = "A row in";

const isAround = (node: ts.Node, line: number) => lineOf(node) <= line && line <= lineOf(node, node.end);

/** For a function that the compiler made, which starts on the line of its JSX or the one before: where the code in it is. */
function lineInJsx(bundle: Bundle, { file, line }: Location): number | undefined {
  const tree = parse(bundle, file);
  const isJsx = (node: ts.Node) => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);
  // One that somebody wrote, like the one of a memo in the line before.
  const own = nodesIn(tree, ts.isFunctionLike).filter((node) => lineOf(node) === line && !nodesIn(node, isJsx).length);
  if (own.some((node) => !ts.findAncestor(node, isJsx))) return;
  if (!nodesIn(tree, isJsx).some((node) => isAround(node, line) || isAround(node, line + 1))) return;
  const parts = nodesIn(tree, ts.isJsxExpression);
  const isHandler = ({ parent }: ts.Node) => ts.isJsxAttribute(parent) && /^on/.test(parent.name.getText());
  const part =
    parts.find((node) => lineOf(node) === line && !isHandler(node)) ??
    parts.findLast((node) => isAround(node, line)) ??
    parts.find((node) => lineOf(node) > line);
  return part && !isHandler(part) ? lineOf(part) : undefined;
}

/** The name of the component that this is the outermost element of. */
function componentOf(element: ts.JsxOpeningLikeElement): string[] {
  const isHolder = (node: ts.Node) => ts.isFunctionLike(node) || (ts.isJsxElement(node) && node !== element.parent);
  const owner = ts.findAncestor(element, isHolder);
  return [owner && ts.isFunctionLike(owner) && nameOf(owner)].flatMap((name) => name || []);
}

/** The function for the rows of a list whose tag is on this line. */
function listAt(bundle: Bundle, { file, line }: Location) {
  const list = nodesIn(parse(bundle, file), isList).find(({ openingElement }) => lineOf(openingElement) === line);
  return list && nodesIn(list, ts.isArrowFunction).find(({ parent }) => parent.parent === list);
}

const isFirst = ({ root }: Project) => /^1\./.test(readPackage(packageDirectory("solid-js", root) ?? root).version);

const PWA = "virtual:pwa-register/solid";
const NEVER = "[() => false, () => {}]";

/** Solid 2 has the part for the browser in a package of its own. */
const webOf = (project: Project): Plugin => ({
  name: "120fps:solid-web",
  enforce: "pre",
  load: {
    filter: { id: /^\0virtual:pwa-register/ },
    // The plugin behind it is left out: no service worker gets registered here.
    handler: () =>
      `export const useRegisterSW = () => ({ needRefresh: ${NEVER}, offlineReady: ${NEVER}, updateServiceWorker: async () => {} });`,
  },
  resolveId: {
    filter: { id: /^(120fps:solid-web|virtual:pwa-register\/solid)$/ },
    handler(id, importer) {
      if (id === PWA) return `\0${PWA}`;
      return this.resolve(isFirst(project) ? "solid-js/web" : "@solidjs/web", importer);
    },
  },
});

/** Frameworks that bring the compiler along, where pnpm hides it from the project. */
const BRINGING = ["@solidjs/start", "@astrojs/solid-js"];

async function compiler({ project }: BundleInput, { plugins: own = [] }: OwnConfig): Promise<Plugin[]> {
  if (own.some(({ name }) => name === "solid")) return [];
  const { root } = project;
  const name = isFirst(project) ? "vite-plugin-solid" : "@solidjs/vite-plugin";
  for (const from of [root, ...BRINGING.flatMap((id) => packageDirectory(id, root) ?? [])]) {
    const plugin = await importPackage(name, from);
    if (plugin) return [plugin()].flat();
  }
  throw new UserError(`${name} is not installed; it compiles the JSX of Solid.`, installing(name, project));
}
