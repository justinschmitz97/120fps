import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import type { Plugin, Rollup } from "vite";
import { isStep } from "../advice.js";
import { bodyAround, declarationsFor, type AppFile } from "../app-shell.js";
import type { Stage } from "../browser.js";
import { captured, nearest, posix, RUNTIME, quotedPath, sourceFiles } from "../files.js";
import { hashOf, Kept } from "../kept.js";
import { functionAt } from "../locate.js";
import { routeData, silent } from "../made-up-data.js";
import { contextAt, hookAt, isProvider, missingParent, parentInReach } from "../missing-provider.js";
import { importFile, importPackage, packageDirectory, packageNameOf, readPackage } from "../packages.js";
import type { HotFunction } from "../profile.js";
import { synthesizeProps } from "../props.js";
import { librariesOf } from "../value-writer.js";
import { defaultTexts } from "../providers.js";
import { IN_PLACE } from "../renders.js";
import type { BundleInput, Location, Project, Provider } from "../types.js";
import { REACT } from "./facts.js";
import type { Framework, KnownProvider } from "./index.js";

const MEMO = "useMemo that depends on all it reads";
const jsx = { runtime: "automatic", development: false } as const;

const KNOWN: KnownProvider[] = [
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
];

const TANSTACK_ROUTER = silent(
  `import { createRootRoute as __root, createRouter as __createRouter, createMemoryHistory as __history, RouterContextProvider as __RouterContext } from "@tanstack/react-router"; const __tanstack = Object.assign(__createRouter({ routeTree: __root(), history: __history() }), { navigate: async () => {} });`,
  `(node) => React.createElement(__RouterContext, { router: __tanstack }, node)`,
);

/** With what the layout has around a page, so that a part of it renders alone. */
const DOCUSAURUS = silent(
  `import { MemoryRouter as __MemoryRouter } from "@generated/router"; import { HelmetProvider as __Helmet } from "@generated/helmet"; import { RouteContextProvider as __Route } from "@docusaurus/core/lib/client/routeContext"; import __Theme from "@theme/ThemeProvider"; import __Layout from "@theme/Layout/Provider"; const __route = { plugin: { name: "native", id: "default" } };`,
  `(node) => [__Layout, [__Route, { value: __route }], __Theme, __MemoryRouter, __Helmet].reduce((child, part) => React.createElement(...[part].flat(), ...(Array.isArray(part) ? [] : [null]), child), node)`,
);

export const react: Framework = {
  ...REACT,
  id: "react",
  name: "React",
  packages: ["react"],
  mounts: /\b(createRoot|hydrateRoot)\s*\(|ReactDOM\.(render|hydrate)\(|\brender\(\s*</,
  layouts: [
    [/[\\/]layout\.[jt]sx?$/, /(^|[\\/])page\.[jt]sx?$/],
    [/[\\/](_app|_document|__root)\.[jt]sx?$/, /^(?!api[\\/]).*\.[jt]sx?$/],
    [/[\\/]root\.[jt]sx$/, /^(routes|pages)[\\/]/],
  ],
  // Without the second one, `.js` follows the tsconfig, which may leave the JSX in.
  config: { oxc: { jsx }, build: { rollupOptions: { transform: { jsx } } } },
  plugins: async ({ project }, own, notes) => [(await reactCompiler(project, notes, own.reactCompiler)) ?? []].flat(),
  imports: `import * as React from "react";
import { anyData, anyValue as any } from ${quotedPath(path.join(RUNTIME, "values.js"))};
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
const h = React.createElement;`,
  given: () => "React, createRoot, flushSync",
  known: KNOWN,
  arrange: ({ shells, providers, data }, input) => [
    // Up to version 12 it brings the two along, where pnpm hides them from the project.
    ...(("next-i18next" in input.project.dependencies || input.withoutTexts) &&
    ["i18next", "react-i18next"].every((name) => packageDirectory(name, input.project.root))
      ? [nextI18next(input.project.root)]
      : []),
    ...(nearest(input.project.root, ["node_modules/@tanstack/react-router"], input.project)
      ? [TANSTACK_ROUTER, ...routeData(input)]
      : []),
    ...("@docusaurus/core" in input.project.dependencies ? [DOCUSAURUS] : []),
    ...providers,
    ...shells,
    ...data,
  ],
  parentOf,
  shell: (file) => shellOf(file, SHELL),
  advise,
  words: {
    provide: (key, value) => `default ({ children }) => <${key}.Provider value={${value}}>{children}</${key}.Provider>`,
    memo: MEMO,
    cleanup: "Return a function from the effect to",
    lazy: "lazy(() => import(…)) inside a <Suspense>, which shows a placeholder first",
    once: (name) =>
      `Call ${name} once: at the top level of the module if its input never changes, else in a ${MEMO}, for a list one for all rows.`,
    skip: (name) => `Wrap ${name} in memo(), which skips it as long as its props stay the same. ${IN_PLACE}`,
  },
};

/** `appWithTranslation` in pages/_app is what starts it in the app, elsewhere a module that may not build here. */
const nextI18next = (root: string) =>
  silent(
    `import __i18next from "i18next"; import { initReactI18next as __translate } from "react-i18next";`,
    `(node) => (__i18next.isInitialized || __i18next.use(__translate).init({ lng: "en", defaultNS: "common", initAsync: false, initImmediate: false, resources: { en: ${JSON.stringify(defaultTexts(root) ?? {})} } }), node)`,
  );

/** The app has that parent at hand, and its props can be made up like any others. */
function parentOf(message: string, input: BundleInput, at?: Location): Provider | undefined {
  const { file, project } = input;
  // The hook that finds its context empty usually shares a module with the component that fills it.
  const from = at && contextAt(message, at, project) ? at : undefined;
  const { name = from && "Provider", asking = from && hookAt(from) } = missingParent(message);
  if (!name) return;
  const own =
    (asking && parentInReach(name, asking, from?.file ?? file, project)) ||
    (name !== "Provider" && (exportedParent(name, project) || parentInSet(name, input)));
  return own ? wrapIn(own, input) : undefined;
}

/** `<Tabs.Trigger>` of `import { Tabs } from "radix-ui"`: what the others of its set go into. */
function parentInSet(name: string, { file, providers }: BundleInput): Parent | undefined {
  const text = readFileSync(file, "utf8");
  for (const set of new Set(captured(text, /<([A-Z]\w*)\.[A-Z]/g))) {
    const [from] = captured(
      text,
      new RegExp(`import\\s*\\{[^}]*\\b${set}\\b[^}]*\\}\\s*from\\s*["']([^"'.][^"']*)`, "g"),
    );
    const parts = (isProvider(name) ? ["Provider"] : ["Root", "List"]).map((part) => `${set}.${part}`);
    const part = parts.find((one) => !text.includes(`<${one}`) && !providers.some((present) => present.from === one));
    if (from && part && packageDirectory(packageNameOf(from), path.dirname(file))) return { name: part, file, from };
  }
}

type Parent = NonNullable<ReturnType<typeof parentInReach>> & { isDefault?: boolean; isBare?: boolean };

export function wrapIn(own: Parent, { project, providers }: BundleInput): Provider | undefined {
  const present = providers.find(({ from }) => from === own.name);
  if (present) {
    // One that was added after it may need it, too.
    const isMissing = isProvider(own.name) && present !== providers[0] && !present.again;
    return isMissing ? { ...present, again: true } : undefined;
  }
  const [exported, part] = own.name.split(".");
  const made = part ? undefined : synthesizeProps(own.file, own.isDefault ? "default" : own.name, project);
  const props = ((own.isBare ? made?.required : made?.props) ?? [])
    .filter(([key, value]) => key !== "children" && !librariesOf(value).length)
    .map(([key, value]) => `${JSON.stringify(key)}: ${value}`);
  // A closed menu or dialog would leave its parts out.
  if (!isProvider(own.name)) props.unshift('"open": true');
  // Several parts of one set may be needed.
  const local = `__${own.name.replace(".", "_")}`;
  return {
    from: own.name,
    imports: `import { ${own.isDefault ? "default" : exported} as ${local} } from ${JSON.stringify(own.from)};`,
    wrap: `(node) => React.createElement(${local}${part ? `.${part}` : ""}, { ${props.join(", ")} }, node)`,
  };
}

function exportedParent(name: string, project: Project): Parent | undefined {
  // `Aside.Provider = function …` is how Shopify's Hydrogen has it.
  const part = name.replace("Provider", ".Provider");
  const written = `(export\\s+(?:function|const|class)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b)`;
  for (const file of sourceFiles("**/*.{tsx,jsx,js}", project.root)) {
    const found = readFileSync(file, "utf8").match(new RegExp(`${written}|^${part}\\s*=`, "m"));
    if (found) return { name: found[1] ? name : part, file, from: posix(file) };
  }
}

const PROVIDER = /(Providers?|Router|Theme|Store|Context)$/;
/** Styles for the whole page that libraries like styled-components and MUI render as an element. */
const GLOBAL_STYLES = /^(CssBaseline|\w*(Global|Base|Normalize|Reset)(Styles?|Css|CSS))$/;

/** How a framework writes a component that puts the app's providers around what it is given. */
interface Shell {
  wrap: string;
  props: string;
  children: string;
  /** Tags that give a context its value, besides those with the name of a provider. */
  isContext?(tag: ts.JsxOpeningElement): boolean;
}
const SHELL: Shell = { wrap: "(node) => <AppShell>{node}</AppShell>", props: "{ children }", children: "{children}" };

export function shellOf({ tree, checker, present, themes }: AppFile, written: Shell): string | undefined {
  if (!tree) return;
  const chain = nestedProviders(tree, written.isContext)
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
  const content = `${usableSheets.map((element) => element.getText()).join("")}${written.children}`;
  const textOf = (isTop: boolean) =>
    included
      .filter((statement) => (statement.parent === tree) === isTop)
      .map((statement) => statement.getText())
      .join("\n");
  const wrapped = usable.reduceRight(
    (inner, element) => `${element.getText()}${inner}</${element.tagName.getText()}>`,
    content,
  );
  return `${textOf(true)}\nexport const __wrap = ${written.wrap};\nfunction AppShell(${written.props}) {\n${textOf(false)}\nreturn <>${wrapped}</>;\n}`;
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
function nestedProviders(node: ts.Node, isContext: Shell["isContext"] = () => false): ts.JsxElement[] {
  const tag = ts.isJsxElement(node) && node.openingElement;
  const isProvider = tag && (PROVIDER.test(tag.tagName.getText()) || isContext(tag));
  const branches = ts.isConditionalExpression(node) ? [node.whenFalse, node.whenTrue] : node.getChildren();
  const inner = branches.map((one) => nestedProviders(one, isContext)).find((chain) => chain.length) ?? [];
  return isProvider ? [node, ...inner] : inner;
}

/** A component and its hooks run for every render. */
function advise({ bundle }: Stage, { at, name, hook, via = "" }: HotFunction, metric: string, line: string) {
  if (hook || !/^(use)?[A-Z]\w*$/.test(name)) return;
  if (/\buseState(<.*>)?\((?!.*=>\s*$|\(\) =>|\w*\))/.test(line))
    return "This first value is made anew for every render and used once: pass a function, useState(() => …).";
  const [, called] = /\b(use(?!(?:Memo|Callback|State|Reducer|Ref)\b)[A-Z]\w*)\(/.exec(line) ?? [];
  if (called)
    return `The time is in ${called}(), and a useMemo cannot hold a hook: have fewer ${name} on the page at once, or give it less to work on.`;
  if (/\buseMemo\(/.test(functionAt({ bundle }, at, name)))
    return `What ${name} does outside its useMemo takes the time: render fewer elements at once, or prepare that where the data is loaded.`;
  if (bundle.packages.has(via))
    return `Have ${via} do this only when its input has changed, in a ${MEMO}, or for fewer rows at once.`;
  const again =
    " What this step itself changes is computed again all the same: prepare all that stays the same before.";
  return `Move the slow part of ${name} into a ${MEMO}, or out of the component if it never changes.${isStep(metric) ? again : ""}`;
}

interface Compiled {
  code: string;
  map: Rollup.ExistingRawSourceMap;
}
/** Half of the build of an app that compiles all of its components. */
const compiled = new Kept<Compiled>("react-compiler", 10 * 2 ** 20);

/** For projects without a Vite config; the others have it among their own plugins. */
async function reactCompiler({ root }: Project, notes: string[], on?: boolean | object) {
  if (!on) return;
  const compiler = packageDirectory("babel-plugin-react-compiler", root);
  const inNext = path.join(packageDirectory("next", root) ?? "", "dist/compiled/babel/core.js");
  const babel = packageDirectory("@babel/core", root);
  if (!compiler || !(babel || existsSync(inNext)))
    return void notes.push(
      "Built without the React Compiler, because @babel/core is not installed: your app may re-render less than this.",
    );
  let loaded: ReturnType<typeof importFile> | undefined;
  // Most files are known, and Babel takes a while to load.
  const load = () => (loaded ??= babel ? importPackage("@babel/core", root) : importFile(inNext));
  const versions = [compiler, babel ?? path.join(inNext, "../../../..")].map((from) => readPackage(from).version);
  const setting = JSON.stringify([versions, on]);
  const plugin: Plugin = {
    name: "120fps:react-compiler",
    enforce: "pre",
    async transform(code, id) {
      if (id.includes("node_modules") || !/\.[jt]sx?$/.test(id)) return null;
      const key = hashOf(setting + id + "\0" + code);
      const known = compiled.get(key);
      if (known) return known;
      const { transformAsync } = await load();
      const result: Compiled = await transformAsync(code, {
        filename: id,
        plugins: [[compiler, typeof on === "object" ? on : {}]],
        parserOpts: { plugins: ["jsx", ...(/\.tsx?$/.test(id) ? ["typescript"] : [])] },
        configFile: false,
        babelrc: false,
        sourceMaps: true,
      });
      const { map } = result;
      compiled.set(key, { code: result.code, map });
      return { code: result.code, map };
    },
  };
  return plugin;
}
