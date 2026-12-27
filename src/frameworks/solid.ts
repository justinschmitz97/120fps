import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import type { Plugin } from "vite";
import { posix, RUNTIME, source, sourceFiles } from "../files.js";
import { contextAt } from "../missing-provider.js";
import { importPackage, installing, packageDirectory, readPackage } from "../packages.js";
import { lineOf, nodesIn, parse } from "../syntax.js";
import { UserError, type Bundle, type BundleInput, type Location, type Project } from "../types.js";
import type { OwnConfig } from "../user-config.js";
import { SOLID } from "./facts.js";
import type { Framework } from "./index.js";
import { react, wrapIn } from "./react.js";

const MEMO = "createMemo";

/** They take routes and not the component as children, so the page has one of its own. */
const ROUTERS = ["Router", "HashRouter", "MemoryRouter", "StaticRouter"];

export const solid: Framework = {
  ...SOLID,
  id: "solid",
  name: "Solid",
  packages: ["solid-js", "@solidjs/web", "@solidjs/router"],
  mounts: /\b(render|hydrate)\(\s*\(\)\s*=>/,
  layouts: [[/[\\/]app\.[jt]sx$/, /^routes[\\/]/]],
  plugins: async (input, own) => [webOf(input.project), ...(await compiler(input, own))],
  imports: `import * as solid from "solid-js";
import { render } from "120fps:solid-web";
import { anyData, anyValue as any } from ${source(path.join(RUNTIME, "values.js"))};
import { elementsWith } from ${source(path.join(RUNTIME, "solid.js"))};
const h = elementsWith(solid.createComponent);`,
  given: () => "solid, render, h",
  known: [
    {
      when: /router primitives can be only used inside a Route/,
      imports: `import { MemoryRouter as __Router, Route as __Route, createMemoryHistory as __history } from "@solidjs/router"; const __at = __history(); __at.set({ value: PATH.replace(/\\$\\w*/g, "1") });`,
      // Of a route with two paths the page stays when a link leads from one to the other.
      wrap: `(node) => h(__Router, { history: __at }, h(__Route, { path: [PATH.replace(/\\$(\\w+)/g, ":$1"), "*"], component: () => node }))`,
    },
    {
      when: /No QueryClient set/,
      imports: `import { QueryClient as __Client, QueryClientProvider as __Query } from "@tanstack/solid-query"; const __client = new __Client({ defaultOptions: { queries: { retry: false } } });`,
      wrap: `(node) => h(__Query, { client: __client }, node)`,
    },
    {
      when: /<MetaProvider \/> should be in the tree/,
      imports: `import { MetaProvider as __Meta } from "@solidjs/meta";`,
      wrap: `(node) => h(__Meta, null, node)`,
    },
  ],
  arrange: ({ shells, providers, data }) => [...providers, ...shells, ...data],
  parentOf(message, input, at) {
    const own = react.parentOf?.(message, input, at);
    const giver = !own && at && giverOf(message, at, input.project);
    const parent = giver ? wrapIn(giver, input) : own;
    return parent && { ...parent, wrap: parent.wrap.replace("React.createElement(", "h(") };
  },
  shell(file, project) {
    const present = new Set([...file.present, ...ROUTERS]);
    const code = react.shell?.({ ...file, present }, project);
    for (const name of present) if (!ROUTERS.includes(name)) file.present.add(name);
    return code;
  },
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
  advise(_, { name, hook }) {
    if (hook === "memo")
      return `It is in a ${MEMO} already, which runs again for each change of what it reads: do less in it, or keep the slow part in a memo of its own that reads only what it needs.`;
    if (name.startsWith(ROW))
      return "It runs for every row that is new: do less for each, prepare the values where the data is loaded, or show fewer rows at once.";
    if (name.startsWith(JSX))
      return `Compute this in a ${MEMO}, for a list one for all rows: JSX does it again for each change of what it reads, and at every place that shows it.`;
    // Nothing calls a component again, so there is no result to keep.
    if (!hook && /^[A-Z]\w*$/.test(name))
      return `${name} runs once for each one on the page: move what is the same for all of them out of it, and what the first view does not need into a handler.`;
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
    lazy: "lazy(() => import(…)) inside a <Suspense>, which shows a placeholder first",
    once: (name) =>
      `Call ${name} in a ${MEMO}, for a list in one for all rows: it keeps the result until something changes that it read.`,
  },
};

/** The component that gives a context its value, as a popover does for its parts. */
function giverOf(message: string, at: Location, project: Project) {
  const context = contextAt(message, at, project);
  if (!context?.file) return;
  for (const file of sourceFiles("**/*.{tsx,jsx}", project.root)) {
    const [before = "", after] = readFileSync(file, "utf8").split(new RegExp(`<${context.key}(?:\\.Provider)?\\s`));
    const name = after && before.match(/(?<=^export (?:default )?(?:function|const) )[A-Z]\w*/gm)?.at(-1);
    if (name) return { name, file, from: posix(file) };
  }
}

const JSX = "The JSX of";
const ROW = "A row in";

const isAround = (node: ts.Node, line: number) => lineOf(node) <= line && line <= lineOf(node, node.end);

/** For a function that the compiler made, which starts on the line of its JSX or the one before: where the code in it is. */
function lineInJsx(bundle: Bundle, { file, line }: Location): number | undefined {
  const tree = parse(bundle, file);
  const isJsx = (node: ts.Node) => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);
  if (!nodesIn(tree, isJsx).some((node) => isAround(node, line) || isAround(node, line + 1))) return;
  const parts = nodesIn(tree, ts.isJsxExpression);
  const part = parts.findLast((node) => isAround(node, line)) ?? parts.find((node) => lineOf(node) > line);
  const isHandler = !!part && ts.isJsxAttribute(part.parent) && /^on/.test(part.parent.name.getText());
  return isHandler ? undefined : part && lineOf(part);
}

/** The function for the rows of a list whose tag is on this line. */
function listAt(bundle: Bundle, { file, line }: Location) {
  const list = nodesIn(parse(bundle, file), ts.isJsxElement).find(
    ({ openingElement }) =>
      /^(For|Index|Repeat)$/.test(openingElement.tagName.getText()) && lineOf(openingElement) === line,
  );
  return list && nodesIn(list, ts.isArrowFunction).find(({ parent }) => parent.parent === list);
}

const isFirst = ({ root }: Project) => /^1\./.test(readPackage(packageDirectory("solid-js", root) ?? root).version);

/** Solid 2 has the part for the browser in a package of its own. */
const webOf = (project: Project): Plugin => ({
  name: "120fps:solid-web",
  enforce: "pre",
  resolveId: {
    filter: { id: /^120fps:solid-web$/ },
    handler(_, importer) {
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
