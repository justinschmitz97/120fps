import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import type { BundleInput, Provider } from "./bundle.js";
import { contentOf, filesIn, sourceFiles } from "./env.js";
import type { Location } from "./types.js";
import { captured, nearest, packageDirectory, packageEntry, posix, setupName, type Project } from "./project.js";
import { compilerOptions, librariesOf, synthesizeProps, targetOf } from "./props.js";
import { routeOf, VALUES } from "./shims.js";

/** Providers that need nothing from the app, so they can be added without asking. */
const KNOWN: (Omit<Provider, "from"> & { when: RegExp })[] = [
  ...["react-router-dom", "react-router"].map((name) => ({
    when: /may be used only in the context of a <Router>|within a data router|Cannot destructure property 'basename'|\buse(Route)?LoaderData\b/,
    imports: `import { createMemoryRouter as __router, RouterProvider as __Router } from "${name}";`,
    // Every click that leads anywhere loads again.
    wrap: `(node) => { const data = LOADER; return React.createElement(__Router, { router: __router([{ id: "root", path: "*", loader: () => data, element: node }], { hydrationData: { loaderData: { root: data } } }) }); }`,
  })),
  {
    // Hooks of TanStack Router want a route that matched.
    when: /Invariant failed|Could not find an active match/,
    imports: `import { createMemoryHistory as __pageHistory, createRootRoute as __pageRoot, createRoute as __pageRoute, createRouter as __pageRouter, RouterProvider as __PageRouter } from "@tanstack/react-router";`,
    wrap: `(node) => { const root = __pageRoot(); const page = __pageRoute({ getParentRoute: () => root, path: PATH, loader: () => LOADER, component: () => node }); return React.createElement(__PageRouter, { router: __pageRouter({ routeTree: root.addChildren([page]), history: __pageHistory({ initialEntries: [PATH.replace(/\\$\\w*/g, "1")] }) }) }); }`,
    without: "your loader's data",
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

const silent = (imports: string, wrap: string): Provider => ({ from: "", imports, wrap });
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

const DOCUSAURUS = silent(
  `import { MemoryRouter as __MemoryRouter } from "@generated/router";`,
  `(node) => React.createElement(__MemoryRouter, null, node)`,
);

const TEXT_FILES = "{,src/,app/,public/,i18n/,src/i18n/}{locales,messages,lang,translations}/en{,-US}{.json,/*.json}";

/** The texts of the default language, where apps keep them: one file, or one for each namespace. */
function defaultTexts(root: string): object | undefined {
  const files = filesIn(root, TEXT_FILES);
  const texts = files.sort().map((file) => {
    const { config } = ts.readConfigFile(file, ts.sys.readFile);
    return [path.basename(file, ".json"), config as object] as const;
  });
  if (texts.length) return /^en(-US)?$/.test(texts[0]![0]) ? texts[0]![1] : Object.fromEntries(texts);
}

/** `appWithTranslation` in pages/_app is what starts it in the app. */
const nextI18next = (root: string) =>
  silent(
    `import __i18next from "i18next"; import { initReactI18next as __translate } from "react-i18next";`,
    `(node) => (__i18next.isInitialized || __i18next.use(__translate).init({ lng: "en", defaultNS: "common", initAsync: false, initImmediate: false, resources: { en: ${JSON.stringify(defaultTexts(root) ?? {})} } }), node)`,
  );

export const MADE_UP_ANSWERS = "The data of its queries is made up, since no server answers here.";
/** Every query has made-up data from the start, so that what waits for a server shows more than that it does. */
export function answeredQueries({ file, project, providers }: BundleInput): Provider[] | undefined {
  const name = `@tanstack/${project.framework}-query`;
  if (!packageDirectory(name, path.dirname(file))) return;
  const imports = `import { QueryClient as __Queries } from "${name}"; import { anyValue as __answer } from ${VALUES};
const { defaultQueryOptions: __own } = __Queries.prototype; let __noted;
__Queries.prototype.defaultQueryOptions = function (given) {
  __noted ||= __fps.notes.push("${MADE_UP_ANSWERS}");
  const options = __own.call(this, given); const key = [options.queryKey].flat(9).findLast((part) => typeof part === "string");
  const data = () => (options.getNextPageParam ? { pages: [__answer(key ?? "data")], pageParams: [0] } : __answer(key ?? "data"));
  return { ...options, initialData: options.initialData ?? data };
};`;
  return [silent(imports, "(node) => node"), ...providers];
}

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
export function allProviders({ file, project, setup, shell, providers }: BundleInput): Provider[] {
  const shells = [...(shell?.keys() ?? [])].map((file, index) =>
    file.endsWith(".vue")
      ? silent(`import shell${index} from ${JSON.stringify(shellId(file))};`, `(app, around) => around(shell${index})`)
      : silent(`import { __wrap as shell${index} } from ${JSON.stringify(shellId(file))};`, `shell${index}`),
  );
  if (project.framework !== "vue") return [...providers, ...shells];
  // Last, so that the setup file wins over the app.
  if (setup) shells.push(silent("", "(app) => setup.install?.(app)"));
  const { dependencies, root } = project;
  if ("nuxt" in dependencies) return [...shells, ...providers, NUXT];
  return [
    ...shells,
    ...providers,
    ...(nearest(root, ["node_modules/vue-router"], project) ? [vueRouter(project, file)] : []),
    ...("@quasar/app-vite" in dependencies ? [QUASAR] : []),
  ];
}

/** What the types say that the file's own loader returns, where a date is one, else guessed from each name. */
function loaderData(file: string, project: Project): string {
  const text = readFileSync(file, "utf8");
  const added = "export const LoaderData = (props: { data: Awaited<ReturnType<typeof loader>> }) => null;";
  const get = (name: string) => (path.resolve(name) === path.resolve(file) ? `${text}\n${added}` : undefined);
  const isTyped = /\.tsx$/.test(file) && /^export (async function|const) loader\b/m.test(text);
  const { props } = isTyped
    ? synthesizeProps(file, "LoaderData", project, { overlay: { get, origin: (name) => name } })
    : { props: [] };
  const [[, source] = ["", ""]] = props;
  return source && !librariesOf(source).length ? source : 'any("loader")';
}

export function addKnownProvider(message: string, { project, file, providers }: BundleInput): Provider[] | undefined {
  for (const { when, ...known } of KNOWN) {
    const [, from = ""] = known.imports.match(/ from "((?:@[^/]+\/)?[^/"]+)/) ?? [];
    const others = providers.filter((present) => present.from !== from);
    // One of the app's that was added after it may need it, too.
    const isMissing =
      others.length === providers.length || !KNOWN.some(({ imports }) => imports === providers[0]!.imports);
    if (!when.test(message) || !isMissing || !packageDirectory(from, path.dirname(file))) continue;
    const texts = known.wrap.includes("TEXTS") ? defaultTexts(project.root) : undefined;
    // TanStack Router: the route that the component names, else the front page.
    const [, route = "/"] = readFileSync(file, "utf8").match(/(?:getRouteApi\(|\bfrom:\s*)["'](\/[^"']*)/) ?? [];
    // In one go, since a text of the app may hold such a word, too.
    const wrap = known.wrap.replace(/TEXTS|PATH|LOADER/g, (word) =>
      word === "LOADER" ? loaderData(file, project) : JSON.stringify(word === "PATH" ? route : (texts ?? {})),
    );
    const without = /LoaderData/.test(message) ? "your loader's data" : texts ? undefined : known.without;
    return [{ ...known, from, wrap, without }, ...others];
  }
}

/** The provider or parent component that an error asks for, and the hook or part that needs it. */
export function missingParent(message: string): { name?: string; asking?: string } {
  // "useCart must be used inside CartProvider", "`MenuItem` must be used within `Menu`"
  const needsParent =
    /(\w+)\W+(?:component )?(?:must|should|can only) be \w+ (?:with)?in(?:side)? (?:an? |the )?\W*([A-Z]\w+)(?!\w|\.\w)/;
  const [, part, parent] = message.match(needsParent) ?? [];
  // "Cannot destructure property 'data' of 'useSession(...)' as it is undefined"
  const [, hook, subject] = message.match(/\b(use([A-Z]\w*?)(?:Context)?)(?:\$\d+)?\(\.\.\.\)' as it is/) ?? [];
  const name = message.match(/\b[A-Z]\w+Provider\b/)?.[0] ?? parent ?? (subject && `${subject}Provider`);
  return { name, asking: part ?? hook };
}

/** The app has that parent at hand, and its props can be made up like any others. */
export function ownProvider(message: string, input: BundleInput, at?: Location): Provider | undefined {
  const { file, project, providers } = input;
  if (project.framework === "vue") return vueParent(message, input);
  // The hook that finds its context empty usually shares a module with the component that fills it.
  const from = at && contextAt(message, at, project) ? at : undefined;
  const { name = from && "Provider", asking = from && hookAt(from) } = missingParent(message);
  if (!name) return;
  const own =
    (asking && parentInReach(name, asking, from?.file ?? file, project)) ||
    (name !== "Provider" && exportedParent(name, project));
  if (!own || providers.some((present) => present.from === own.name)) return;
  const [exported, part] = own.name.split(".");
  const props = (part ? [] : synthesizeProps(own.file, own.name, project).props)
    .filter(([key, value]) => key !== "children" && !librariesOf(value).length)
    .map(([key, value]) => `${JSON.stringify(key)}: ${value}`);
  // A closed menu or dialog would leave its parts out.
  if (!isProvider(own.name)) props.unshift('"open": true');
  return {
    from: own.name,
    imports: `import { ${exported} as __${exported} } from ${JSON.stringify(own.from)};`,
    wrap: `(node) => React.createElement(__${own.name}, { ${props.join(", ")} }, node)`,
  };
}

export const isProvider = (name: string) => /Provider$/.test(name);

/** The parent in the module that the part comes from; a project's DropdownMenuItem says MenuItem and belongs to its DropdownMenu. */
function parentInReach(parent: string, part: string, file: string, project: Project) {
  const program = ts.createProgram([file], compilerOptions(file, project));
  const checker = program.getTypeChecker();
  const sources = program.getSourceFiles().filter(({ fileName }) => !fileName.includes("/node_modules/"));
  for (const source of sources.reverse())
    for (const node of [source, ...source.statements.filter(ts.isImportDeclaration).map((it) => it.moduleSpecifier)]) {
      const module = checker.getSymbolAtLocation(node);
      // React has a type called `Provider`, too.
      const isValue = (symbol: ts.Symbol) => targetOf(symbol, checker).flags & ts.SymbolFlags.Value;
      const names = module ? checker.getExportsOfModule(module).flatMap((it) => (isValue(it) ? it.name : [])) : [];
      // react-redux has `Provider` beside `useSelector`, a menu has `DropdownMenu` beside `DropdownMenuItem`.
      const beside = (name: string) => (/^use/.test(part) ? "" : name.slice(0, -parent.length)) + part;
      const name = names.find((name) => name.endsWith(parent) && names.includes(beside(name)));
      const [{ fileName } = source] = module?.declarations?.map((declaration) => declaration.getSourceFile()) ?? [];
      const from = fileName.includes("/node_modules/") ? (node as ts.StringLiteral).text : fileName;
      if (name) return { name, file: fileName, from };
    }
}

function exportedParent(name: string, project: Project) {
  // `Aside.Provider = function …` is how Shopify's Hydrogen has it.
  const part = name.replace("Provider", ".Provider");
  const written = `(export\\s+(?:function|const|class)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b)`;
  for (const file of sourceFiles("**/*.{tsx,jsx,js}", project.root)) {
    const found = readFileSync(file, "utf8").match(new RegExp(`${written}|^${part}\\s*=`, "m"));
    if (found) return { name: found[1] ? name : part, file, from: posix(file) };
  }
}

/** "Component must be used within `TabsRoot`": a component of the project, else one of the library that says so. */
function vueParent(message: string, { file, project, providers }: BundleInput): Provider | undefined {
  const [, name] = message.match(/within (?:an? |one of the following components: )?`?([A-Z]\w+)/) ?? [];
  if (!name || providers.some((present) => present.from === name)) return;
  // shadcn-vue: a part asks for `Sidebar`, and SidebarProvider.vue is what provides it.
  const [own] = [`${name}Provider`, name].flatMap((parent) => sourceFiles(`**/${parent}.vue`, project.root));
  const [library] = ["reka-ui", "radix-vue"].flatMap((id) => packageDirectory(id, path.dirname(file)) ?? []);
  const from = own ?? (library && packageEntry(library));
  if (!from) return;
  return {
    from: name,
    imports: `import { ${own ? "default" : name} as __${name} } from ${JSON.stringify(posix(from))};`,
    // Open, or a dialog's content would have nothing to show.
    wrap: `(app, surround) => surround(__${name}, { defaultOpen: true })`,
  };
}

/** The hook that runs at this place, or the one it belongs to. */
function hookAt({ file, line }: Location): string | undefined {
  const above = readFileSync(file, "utf8").split("\n", line).join("\n");
  return above.match(/\buse(?!Context\b)[A-Z]\w*(?=[(<]| = \()/g)?.at(-1);
}

const CONTEXT_READ =
  /(?:\b(\w+)(?::[^=]+)?\s*=\s*)?(?<![\w$.])(?:React\.)?(?:useContext|use|inject)(?:<[^()]*>)?\(\s*([\w$]+|"[^"]+"|'[^']+')/;

/** The context or injection key without a value that this error comes from; `field` is what the code reads from it. */
function contextAt(message: string, { file, line }: Location, project: Project) {
  const source = readFileSync(file, "utf8");
  const lines = source.split("\n");
  const failing = lines[line - 1] ?? "";
  const [, field, subject = ""] =
    message.match(/(?:reading|destructure property) '(\w+)'(?: of '([^']+?)(?:\$\d+)?')?/) ?? [];
  const isMissing = (variable: string) => {
    // The message has the minified name, the line the written one.
    if (/is not a function/.test(message)) return new RegExp(`(?<![\\w.])${variable}(\\.\\w+)?\\(`).test(failing);
    if (field) return subject === variable || failing.includes(`${variable}.${field}`);
    return /\bthrow\b/.test(failing) && new RegExp(`\\b${variable}\\b`).test(`${lines[line - 2]} ${failing}`);
  };
  const reads = lines.map((text) => text.match(CONTEXT_READ));
  const [, , key] =
    (/\b(useContext|use|inject)\(/.test(subject)
      ? reads.slice(line - 1).find(Boolean)
      : reads.slice(0, line).findLast((read) => read?.[1] && isMissing(read[1]))) ?? [];
  if (!key || /^["']/.test(key)) return key ? { key, field } : undefined;
  const [, from] = source.match(new RegExp(`import\\b[^;"']*\\b${key}\\b[^;"']*from\\s*["']([^"']+)`)) ?? [];
  const module = from && ts.resolveModuleName(from, file, compilerOptions(file, project), ts.sys).resolvedModule;
  return { key, field, file: module ? module.resolvedFileName : file };
}

/** A default import of a named export, or the other way round, is undefined once it runs. */
function brokenImport(file: string, project: Project): string | undefined {
  const program = ts.createProgram([file], compilerOptions(file, project));
  const found = program
    .getSemanticDiagnostics(program.getSourceFile(file))
    .find(({ code }) => [1192, 2305, 2613, 2614, 2724].includes(code));
  if (!found) return;
  const { line } = found.file!.getLineAndCharacterOfPosition(found.start!);
  const said = ts.flattenDiagnosticMessageText(found.messageText, " ");
  return `Line ${line + 1} imports something that is not there. ${said.replaceAll(`${posix(path.dirname(file))}/`, "./")}`;
}

const MISSING_PROVIDER =
  /must be used (with)?in|Provider|context|No QueryClient|No intl|reading 'theme'|injection|use[A-Z]\w*\(\.\.\.\)' as it is (null|undefined)|\$\w+ is not a function/i;

/** What to do about an error that keeps the component from rendering. */
export function explainError(message: string, input: BundleInput, at?: Location): string | undefined {
  const { project, setup } = input;
  if (/Too many re-renders/.test(message))
    return "It sets state while rendering, which starts the next render. Set it in an event handler, or compute the value.";
  const isVue = project.framework === "vue";
  const where = setup ? `In ${path.basename(setup)}` : `Create ${setupName(project)} next to your package.json`;
  if (/data is undefined"?$/.test(message))
    return `Its query got no data, because no server answers here. ${where} with a QueryClientProvider, and put data into its client with setQueryData.`;
  if (/\buseLoaderData\b/.test(message + (at && readFileSync(at.file, "utf8").split("\n")[at.line - 1])))
    return `It reads the data of its route's loader. ${where} with a router around the children whose loader returns real data.`;
  if (/Element type is invalid/.test(message))
    return brokenImport(input.file, project) ?? "One of the components it renders is undefined. Check its imports.";
  const [, unknown = "", isMissing] = message.match(/^"?(\w+) is not (defined|a function)"?$/) ?? [];
  const isGlobal = isMissing === "defined" || (at && contentOf(at.file)?.includes(`window.${unknown}`));
  const undefinedName = isGlobal && unknown;
  if (undefinedName) {
    const prepare = "nuxt" in project.dependencies ? "If Nuxt auto-imports it, run: npx nuxi prepare. Else: " : "";
    return `Nothing here defines ${undefinedName}, which your app's build, a plugin or a script of its page does. ${prepare}${where} with globalThis.${undefinedName} = FILL_IN;`;
  }
  const context = at && contextAt(message, at, project);
  if (!context && !MISSING_PROVIDER.test(message)) return;
  const snippet = (needs: string, name: string, from: string, code: string) =>
    `${needs} ${where} and replace FILL_IN:${from && `\n    import { ${name} } from ${JSON.stringify(from)};`}
    export ${isVue ? "const install = (app) =>" : "default ({ children }) =>"} ${code};`;
  if (context) {
    const { key, field, file } = context;
    const value = field ? `{ ${field}: FILL_IN }` : "FILL_IN";
    const place = file && posix(path.relative(project.root, file));
    const jsx = `<${key}.Provider value={${value}}>{children}</${key}.Provider>`;
    const from = place ? `./${place.replace(/\.[jt]sx?$/, "")}` : "";
    const isExported = !file || new RegExp(`export\\b[^;=]*\\b${key}\\b`).test(readFileSync(file, "utf8"));
    const needs = `Nothing here provides ${key}${place ? ` of ${place}` : ""}.${isExported ? "" : " Export it there."}`;
    return snippet(needs, key, from, isVue ? `app.provide(${key}, ${value})` : jsx);
  }
  if (isVue)
    return `It needs a plugin or a value from your app. ${where} that adds it: export const install = (app) => { … }`;
  const hook = at && hookAt(at);
  const library = hook ? parentInReach("Provider", hook, at.file, project) : undefined;
  const name = library?.name ?? missingParent(message).name;
  return name
    ? snippet(`It needs ${name}.`, name, library?.from ?? "FILL_IN", `<${name} {...FILL_IN}>{children}</${name}>`)
    : `It needs a provider that your app has around it. ${where} whose default export puts it around its children.`;
}
