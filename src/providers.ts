import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { captured, filesIn, nearest, pathIn, posix, sourceFiles } from "./files.js";
import { loaderData } from "./made-up-data.js";
import { packageDirectory } from "./packages.js";
import { routeOf } from "./shims.js";
import type { BundleInput, Project, Provider } from "./types.js";

/** Providers that need nothing from the app, so they can be added without asking. */
const KNOWN: (Omit<Provider, "from"> & { when: RegExp })[] = [
  ...["react-router-dom", "react-router"].map((name) => ({
    when: /may be used only in the context of a <Router>|within a data router|Cannot destructure property 'basename'|\buse(Route)?LoaderData\b/,
    imports: `import { createMemoryRouter as __router, RouterProvider as __Router } from "${name}";`,
    // Every click that leads anywhere loads again. Only the page's own loader is known by its types.
    wrap: `(node) => { const [root, page] = [any("root"), LOADED]; const routes = [{ id: "root", loader: () => root, children: [{ id: "page", path: "*", loader: () => page, element: node }] }]; return React.createElement(__Router, { router: __router(routes, { hydrationData: { loaderData: { root, page } } }) }); }`,
  })),
  {
    // Hooks of TanStack Router want a route that matched.
    when: /Invariant failed|Could not find an active match/,
    imports: `import { createMemoryHistory as __pageHistory, createRootRoute as __pageRoot, createRoute as __pageRoute, createRouter as __pageRouter, RouterProvider as __PageRouter } from "@tanstack/react-router";`,
    wrap: `(node) => { const root = __pageRoot(); const page = __pageRoute({ getParentRoute: () => root, path: PATH, loader: () => LOADED, component: () => node }); return React.createElement(__PageRouter, { router: __pageRouter({ routeTree: root.addChildren([page]), history: __pageHistory({ initialEntries: [PATH.replace(/\\$\\w*/g, "1")] }) }) }); }`,
    without: "your loader's data",
  },
  {
    // Its tabs and stacks look for the file of the layout they are in.
    when: /No filename found/,
    imports: `import { ExpoRoot as __Expo } from "expo-router";`,
    wrap: `(node) => { const context = (file) => ({ default: () => (file === "./_layout.tsx" ? node : null) }); return React.createElement(__Expo, { context: Object.assign(context, { keys: () => ROUTES }), location: "/" }); }`,
  },
  {
    when: /No QueryClient set/,
    imports: `import { QueryClient as __Client, QueryClientProvider as __Query } from "@tanstack/react-query"; const __client = new __Client({ defaultOptions: { queries: { retry: false } } });`,
    wrap: `(node) => React.createElement(__Query, { client: __client }, node)`,
  },
  ...["@clerk/nextjs", "@clerk/react", "@clerk/clerk-react"].map((name) => ({
    when: /within the <ClerkProvider/,
    imports: `import { ClerkProvider as __Clerk } from "${name}";`,
    wrap: `(node) => React.createElement(__Clerk, null, node)`,
  })),
  {
    when: /nuqs requires an adapter/,
    imports: `import { NuqsAdapter as __Nuqs } from "nuqs/adapters/react";`,
    wrap: `(node) => React.createElement(__Nuqs, null, node)`,
  },
  {
    when: /No intl context found|NextIntlClientProvider/,
    imports: `import { NextIntlClientProvider as __NextIntl } from "next-intl";`,
    wrap: `(node) => React.createElement(__NextIntl, { locale: "en", timeZone: "UTC", messages: TEXTS, onError() {}, getMessageFallback: ({ key }) => key }, node)`,
    without: "your texts",
  },
  {
    when: /Could not find required `intl` object/,
    imports: `import { IntlProvider as __Intl } from "react-intl";`,
    wrap: `(node) => React.createElement(__Intl, { locale: "en", messages: TEXTS, onError() {} }, node)`,
    without: "your texts",
  },
  {
    when: /useFormContext\S*' as it is null/,
    imports: `import { useForm as __useForm, FormProvider as __FormProvider } from "react-hook-form"; const __Form = ({ children }) => React.createElement(__FormProvider, { ...__useForm(), children });`,
    wrap: `(node) => React.createElement(__Form, null, node)`,
  },
  {
    when: /requires a non-empty resource prop or context|within a ResourceContextProvider/,
    imports: `import { ResourceContextProvider as __Resource } from "ra-core";`,
    wrap: `(node) => React.createElement(__Resource, { value: "items" }, node)`,
    without: "records",
  },
  {
    when: /inside a Room context/,
    imports: `import { RoomContext as __RoomContext } from "@livekit/components-react"; import { Room as __Room } from "livekit-client"; const __room = new __Room();`,
    wrap: `(node) => React.createElement(__RoomContext.Provider, { value: __room }, node)`,
    without: "a connection",
  },
  {
    when: /Need to install with `app\.use`|\$t is not a function/,
    imports: `import { createI18n as __i18n } from "vue-i18n";`,
    wrap: `(app) => app.use(__i18n({ legacy: false, locale: "en", messages: { en: TEXTS }, missingWarn: false, fallbackWarn: false }))`,
    without: "your texts",
  },
  {
    when: /useHead\(\) was called without provide context/,
    imports: `import { createHead as __head } from "@unhead/vue/client";`,
    wrap: `(app) => app.use(__head())`,
  },
];

const expoRoutes = (root: string) =>
  filesIn(root, "{,src/}app/**/*.{tsx,jsx,js}")
    .map((file) => `./${pathIn(root, file).replace(/^(src\/)?app\//, "")}`)
    .filter((file) => !/_layout\.|\+(html|api)\b/.test(file));

export const silent = (imports: string, wrap: string): Provider => ({ from: "", imports, wrap });

const TANSTACK_ROUTER = silent(
  `import { createRootRoute as __root, createRouter as __createRouter, createMemoryHistory as __history, RouterContextProvider as __RouterContext } from "@tanstack/react-router"; const __tanstack = Object.assign(__createRouter({ routeTree: __root(), history: __history() }), { navigate: async () => {} });`,
  `(node) => React.createElement(__RouterContext, { router: __tanstack }, node)`,
);

const NUXT = silent(
  `import * as __nuxt from "#app"; await __nuxt.addColors?.();`,
  `(app) => Object.assign(app.config.globalProperties, { $route: __nuxt.useRoute(), $router: __nuxt.useRouter(), $config: __nuxt.useRuntimeConfig(), $localePath: __nuxt.useLocalePath?.(), $colorMode: __nuxt.useState("color-mode").value })`,
);

/** A guard or an unknown route name must not fail a click that works in the app, so nobody goes anywhere. */
const vueRouter = ({ root }: Project, file: string) => {
  // Without the parameters that the app's routes have, reading one of them fails.
  const names = sourceFiles("**/{*rout*/**/*,*rout*}.{ts,js}", root).flatMap((routes) =>
    captured(readFileSync(routes, "utf8"), /(?<=\bpath:\s*["'`][^"'`]*):(\w+)/g),
  );
  const params = { ...routeOf(file, root).params, ...Object.fromEntries(names.map((name) => [name, "1"])) };
  // A link to a route that only the app has points to "/" and renders all the same.
  return silent(
    `import { createRouter as __router, createMemoryHistory as __history } from "vue-router";`,
    `(app) => { const own = app.config.globalProperties.$router; const router = own ?? __router({ history: __history(), routes: [{ path: "/:all(.*)*", component: { render: () => null } }] }); own ?? app.use(router);
const { resolve } = router; const stay = async () => {}; Object.assign(router, { push: stay, replace: stay, resolve(...to) { try { return resolve(...to); } catch { return resolve("/"); } } });
const { currentRoute } = router; router.isReady().then(() => (currentRoute.value = { ...currentRoute.value, params: { ...${JSON.stringify(params)}, ...currentRoute.value.params } }), () => {}); }`,
  );
};

/** Quasar's CLI writes the entry file that does this, and a build step that finds the components. */
const QUASAR = silent(
  `import * as __quasar from "quasar"; import "quasar/dist/quasar.css"; const { Quasar: __Quasar, ...__parts } = __quasar;`,
  `(app) => app.use(__Quasar, { components: __parts, directives: __parts, plugins: __parts })`,
);

/** With what the layout has around a page, so that a part of it renders alone. */
const DOCUSAURUS = silent(
  `import { MemoryRouter as __MemoryRouter } from "@generated/router"; import { HelmetProvider as __Helmet } from "@generated/helmet"; import { RouteContextProvider as __Route } from "@docusaurus/core/lib/client/routeContext"; import __Theme from "@theme/ThemeProvider"; import __Layout from "@theme/Layout/Provider"; const __route = { plugin: { name: "native", id: "default" } };`,
  `(node) => [__Layout, [__Route, { value: __route }], __Theme, __MemoryRouter, __Helmet].reduce((child, part) => React.createElement(...[part].flat(), ...(Array.isArray(part) ? [] : [null]), child), node)`,
);

const TEXT_FILES = "{,src/,app/,public/,i18n/,src/i18n/}{locales,messages,lang,translations}/en{,-US}{.json,/*.json}";

/** The texts of the default language, where apps keep them: one file, or one for each namespace. */
function defaultTexts(root: string): object | undefined {
  const files = filesIn(root, TEXT_FILES);
  const texts = files.sort().map((file) => {
    const { config } = ts.readConfigFile(file, ts.sys.readFile);
    return [path.basename(file, ".json"), config as object] as const;
  });
  const [[name, first] = []] = texts;
  if (name !== undefined) return /^en(-US)?$/.test(name) ? first : Object.fromEntries(texts);
}

/** `appWithTranslation` in pages/_app is what starts it in the app. */
const nextI18next = (root: string) =>
  silent(
    `import __i18next from "i18next"; import { initReactI18next as __translate } from "react-i18next";`,
    `(node) => (__i18next.isInitialized || __i18next.use(__translate).init({ lng: "en", defaultNS: "common", initAsync: false, initImmediate: false, resources: { en: ${JSON.stringify(defaultTexts(root) ?? {})} } }), node)`,
  );

/** What goes around the providers an error asked for. */
export const outerProviders = ({ project }: BundleInput): Provider[] => [
  // Up to version 12 it brings the two along, where pnpm hides them from the project.
  ...("next-i18next" in project.dependencies &&
  ["i18next", "react-i18next"].every((name) => packageDirectory(name, project.root))
    ? [nextI18next(project.root)]
    : []),
  ...(nearest(project.root, ["node_modules/@tanstack/react-router"], project) ? [TANSTACK_ROUTER] : []),
  ...("@docusaurus/core" in project.dependencies ? [DOCUSAURUS] : []),
];

/** In the entry's folder, so that its relative imports resolve; plugins for components only look at names in `.vue`. */
export const shellId = (file: string) =>
  posix(file.endsWith(".vue") ? path.join(path.dirname(file), "120fps-shell.vue") : `${file}?120fps-shell`);

/** With the app's own ones, the entry's outermost, and those Vue does without when missing, so that no error asks for them. */
export function allProviders({ file, project, setup, shell, providers, overlay, data = [] }: BundleInput): Provider[] {
  // An old version may not have the module of a context yet.
  const known = data.filter(({ exposes }) => !exposes || overlay?.get(path.normalize(exposes.file)) !== null);
  const shells = [...(shell?.keys() ?? [])].map((file, index) =>
    file.endsWith(".vue")
      ? silent(`import shell${index} from ${JSON.stringify(shellId(file))};`, `(app, around) => around(shell${index})`)
      : silent(`import { __wrap as shell${index} } from ${JSON.stringify(shellId(file))};`, `shell${index}`),
  );
  if (project.framework.id !== "vue") return [...providers, ...shells, ...known];
  // Last, so that the setup file wins over the app.
  if (setup) shells.push(silent("", "(app) => setup.install?.(app)"));
  const { dependencies, root } = project;
  if ("nuxt" in dependencies) return [...shells, ...providers, ...known, NUXT];
  return [
    ...shells,
    ...providers,
    ...known,
    ...(nearest(root, ["node_modules/vue-router"], project) ? [vueRouter(project, file)] : []),
    ...("@quasar/app-vite" in dependencies ? [QUASAR] : []),
  ];
}

export function addKnownProvider(message: string, { project, file, providers }: BundleInput): Provider[] | undefined {
  for (const { when, ...known } of KNOWN) {
    const [, from = ""] = known.imports.match(/ from "((?:@[^/]+\/)?[^/"]+)/) ?? [];
    const others = providers.filter((present) => present.from !== from);
    // One of the app's that was added after it may need it, too.
    const isMissing =
      others.length === providers.length || !KNOWN.some(({ imports }) => imports === providers[0]?.imports);
    if (!when.test(message) || !isMissing || !packageDirectory(from, path.dirname(file))) continue;
    const texts = known.wrap.includes("TEXTS") ? defaultTexts(project.root) : undefined;
    // TanStack Router: the route that the component names, else the front page.
    const [, route = "/"] = readFileSync(file, "utf8").match(/(?:getRouteApi\(|\bfrom:\s*)["'](\/[^"']*)/) ?? [];
    const values: Record<string, () => string> = {
      TEXTS: () => JSON.stringify(texts ?? {}),
      PATH: () => JSON.stringify(route),
      ROUTES: () => JSON.stringify(["./_layout.tsx", ...expoRoutes(project.root)]),
      LOADED: () => `((any) => (${loaderData(file, project) ?? 'any("loader")'}))(anyData)`,
    };
    // In one go, since a text of the app may hold such a word, too.
    const wrap = known.wrap.replace(/TEXTS|PATH|ROUTES|LOADED/g, (word) => values[word]?.() ?? word);
    const without = /LoaderData/.test(message) ? "your loader's data" : texts ? undefined : known.without;
    return [{ ...known, from, wrap, without }, ...others];
  }
}
