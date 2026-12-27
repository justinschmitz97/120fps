import path from "node:path";
import type { Plugin } from "vite";
import { RUNTIME, source } from "../files.js";
import { importPackage, installing, packageDirectory, readPackage } from "../packages.js";
import { UserError, type BundleInput, type Project } from "../types.js";
import type { OwnConfig } from "../user-config.js";
import { SOLID } from "./facts.js";
import type { Framework } from "./index.js";
import { react } from "./react.js";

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
  parentOf(...asked) {
    const parent = react.parentOf?.(...asked);
    return parent && { ...parent, wrap: parent.wrap.replace("React.createElement(", "h(") };
  },
  shell(file, project) {
    const present = new Set([...file.present, ...ROUTERS]);
    const code = react.shell?.({ ...file, present }, project);
    for (const name of present) if (!ROUTERS.includes(name)) file.present.add(name);
    return code;
  },
  kinds: [
    [/^create(Memo|Computed|Projection|Selector)$/, "computed"],
    [/^(create(Render|Tracked)?Effect|onMount|onSettled)$/, "effect"],
  ],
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
    once: (name) => `Call ${name} once for the same input: in a ${MEMO}, for a list one for all rows.`,
  },
};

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
