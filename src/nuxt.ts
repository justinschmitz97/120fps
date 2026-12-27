import { existsSync, globSync } from "node:fs";
import path from "node:path";
import type { Plugin, UserConfig } from "vite";
import { contentOf, filesIn, firstExisting, posix } from "./files.js";
import { withoutExit } from "./guard.js";
import { exportsOf } from "./import-graph.js";
import { importPackage, packageDirectory } from "./packages.js";
import { mappedPaths } from "./project.js";
import { routeOf } from "./shims.js";
import type { Project } from "./types.js";

/** Browser stand-ins for the parts of Nuxt that need a running Nuxt app. Anything else from `#app` does nothing. */
const APP = `import { ref, h, reactive, unref } from "vue";
const states = new Map([["color-mode", ref({ preference: "system", value: "light", unknown: false, forced: false })]]);
export const useState = (key, init) => { const id = typeof key === "string" ? key : String(init ?? key); if (!states.has(id)) states.set(id, ref((typeof key === "function" ? key : init)?.())); return states.get(id); };
const route = { path: "/", fullPath: "/", name: "index", params: PARAMS, query: {}, hash: "", meta: {}, matched: [] };
export const useRoute = () => route;
const router = { push: async () => {}, replace: async () => {}, back() {}, resolve: (to) => ({ href: String(to) }), currentRoute: ref(route) };
export const useRouter = () => router;
export const useRuntimeConfig = () => ({ public: {}, app: { baseURL: "/" } });
export const useAppConfig = () => reactive(appConfig);
// Hoisted, because the app config that calls it is loaded by this very module.
export function defineAppConfig(config) { return config; }
export const useNuxtApp = () => ({ provide() {}, hook() {}, callHook: async () => {}, hooks: { hook() {}, hookOnce() {}, callHook: async () => {} }, payload: { data: {} }, isHydrating: false, runWithContext: (f) => f() });
const NO_DATA = "useFetch or useAsyncData got no data, so what shows it is empty. To give it some, set globalThis.$fetch in 120fps.setup.ts.";
const noData = () => __fps.notes.includes(NO_DATA) || __fps.notes.push(NO_DATA);
const request = (handler, options) => {
  const result = { data: ref(options?.default?.() ?? null), error: ref(null), pending: ref(false), status: ref("success"), refresh: async () => {}, execute: async () => {}, clear() {} };
  const answer = Promise.resolve().then(() => handler(useNuxtApp())).then((value) => { if (value == null) noData(); else result.data.value = options?.transform?.(value) ?? value; }, (error) => { result.error.value = error; noData(); });
  return Object.assign(answer.then(() => result), result);
};
export const useAsyncData = (...args) => request(...(typeof args[0] === "function" ? args : args.slice(1))), useLazyAsyncData = useAsyncData;
export const useFetch = (url, options) => request(() => globalThis.$fetch(typeof url === "function" ? url() : unref(url), options), options), useLazyFetch = useFetch;
export const useNuxtData = () => ({ data: ref(null) });
export const useCookie = (_, options) => ref(options?.default?.());
export const useError = () => ref(null);
export const useRequestURL = () => new URL(location.href);
export const useRequestHeaders = () => ({});
const link = (_, { slots, attrs: { to, custom = false, ...attrs } }) => { const href = String(to?.path ?? to ?? attrs.href ?? "#"); const content = slots.default?.({ href, route, navigate() {}, isActive: false, isExactActive: false }); return custom === false ? h("a", { ...attrs, href }, content) : content; };
link.inheritAttrs = false;
export const NuxtLink = link, NuxtLinkLocale = link;
export const ClientOnly = (_, { slots }) => slots.default?.();
export const NuxtImg = (_, { attrs }) => h("img", attrs), NuxtPicture = NuxtImg;`;

/** Needs `useI18n` of vue-i18n; the rest of @nuxtjs/i18n reads what only its build and a running Nuxt app know. */
const I18N = `import { useI18n as __useI18n } from "vue-i18n";
const locales = ref([{ code: "en", name: "English" }]);
export const useI18n = (options) => Object.assign(__useI18n(options), { locales, localeProperties: ref(locales.value[0]), setLocale: async () => {} });
export const useLocalePath = () => (to) => to, useSwitchLocalePath = () => () => "/", useRouteBaseName = () => (to) => to?.name, useLocaleHead = () => ref({ htmlAttrs: {}, link: [], meta: [] });`;

/** What Nuxt UI's plugin writes into the page: the colors that the app config picks. */
const UI_COLORS = `import * as palettes from "#build/ui-colors";
export const addColors = async () => {
  const colors = palettes.colors ?? (await palettes.loadColors?.());
  const shade = (name, color) => (step) => \`--ui-color-\${name}-\${step}:var(--color-\${color === "neutral" ? "old-neutral" : color}-\${step},\${colors?.[color]?.[step]});\`;
  const rules = Object.entries(useAppConfig().ui?.colors ?? {}).map(([name, color]) => \`--ui-\${name}:var(--ui-color-\${name}-500);\` + [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].map(shade(name, color)).join(""));
  document.head.append(Object.assign(document.createElement("style"), { textContent: \`:root{\${rules.join("")}}\` })); };`;

/** What `nuxt.config` hands to Sass and Less, like the variables every component may use. */
export async function nuxtStyleOptions(vite: typeof import("vite"), { root }: Project, notes: string[]) {
  const file = firstExisting(root, ["nuxt.config.ts", "nuxt.config.js"]);
  // Run only for them: the rest of the config needs Nuxt.
  if (!file || !contentOf(file)!.includes("preprocessorOptions")) return;
  try {
    Object.assign(globalThis, { defineNuxtConfig: (config: object) => config });
    const loaded = await withoutExit(vite.loadConfigFromFile({} as never, file, root, "silent"));
    const config = loaded?.config as { vite?: UserConfig } | undefined;
    return { preprocessorOptions: config?.vite?.css?.preprocessorOptions };
  } catch (error) {
    notes.push(`Built without the style options of ${path.basename(file)}: ${(error as Error).message}`);
  }
}

type Source = Record<"from" | "name", string>;

/** Nuxt's auto-imports, taken from the files `nuxi prepare` writes into .nuxt. */
export function nuxtPlugin(project: Project): [Plugin, false | Promise<Plugin[] | undefined>] {
  const inside = globSync("*/.nuxt", { cwd: project.root });
  const generated = firstExisting(project.root, [".nuxt", ...inside]) ?? project.root;
  const read = (name: string) => contentOf(path.join(generated, name)) ?? "";
  const i18n = packageDirectory("@nuxtjs/i18n", project.root);
  const locate = (from: string) =>
    /^\.(?!.*@nuxtjs\/i18n\/dist)/.test(from) ? posix(path.resolve(generated, from)) : from.replace(/^[#.].*/, "#app");
  const imports = new Map<string, Source>();
  for (const [, names, from] of read("imports.d.ts").matchAll(/^export \{([^}]+)\} from '([^']+)'/gm))
    for (const entry of names!.split(",")) {
      const [name, local = name] = entry.trim().split(" as ") as [string, string?];
      imports.set(local, { from: locate(from!), name });
    }
  const components = new Map<string, Source>();
  for (const [, local, from, name] of read("components.d.ts").matchAll(
    /^export const (\w+): (?:LazyComponent<)?typeof import\("([^"]+)"\)\['([^']+)'\]/gm,
  )) {
    // The images of @nuxt/image need its plugin and its server; the welcome page of a new project needs nothing.
    const isStandIn =
      /node_modules\/.*(nuxt|@nuxtjs\/i18n)\/dist(?!.*\/welcome)/.test(from!) || /^Nuxt(Img|Picture)$/.test(local!);
    components.set(local!, isStandIn ? { from: "#app", name: local! } : { from: locate(from!), name: name! });
  }

  const [hasUi, hasUno = false] = ["@nuxt/ui", "@unocss/nuxt"].map((name) => name in project.dependencies);
  const standIns = [APP, i18n && I18N, hasUi && UI_COLORS, hasUno && `import "uno.css";`].filter(Boolean).join("\n");
  const missing = [...imports.values(), ...components.values()].filter(
    ({ from, name }) => from === "#app" && !new RegExp(`(const|function|,) ${name}( = |\\()`).test(standIns),
  );
  const appModule = [
    `const PARAMS = ${JSON.stringify(routeOf("", project.root).params)};`,
    existsSync(path.join(generated, "app.config.mjs"))
      ? `import appConfig from "#build/app.config";`
      : "const appConfig = {};",
    standIns,
    // It may be a component, like NuxtLayout, whose content belongs to the page.
    ...new Set(missing.map(({ name }) => `export const ${name} = (_, context) => context?.slots?.default?.();`)),
    "globalThis.$fetch ??= async () => null;",
  ].join("\n");

  const imported = path.join(generated, "imports.d.ts");
  const app = mappedPaths("~/", imported)[0] ?? firstExisting(project.root, ["app", "src", ""])!;
  // What was written since the last `nuxi prepare` is not in imports.d.ts yet.
  for (const from of filesIn(app, "{composables,utils}/{*,*/index}.{ts,js,mjs}").map(posix)) {
    for (const [local, name] of exportsOf(from)) if (!imports.has(local)) imports.set(local, { from, name });
  }
  const autoImports: Plugin = {
    name: "120fps:nuxt",
    enforce: "pre",
    config: () => ({
      define: {
        "import.meta.client": "true",
        "import.meta.browser": "true",
        "import.meta.server": "false",
        "process.client": "true",
        "process.server": "false",
      },
      resolve: { alias: { "~~": project.root, "@@": project.root, "~": app, "@": app } },
    }),
    async resolveId(id, importer) {
      if (id === "#imports" || id === "#components") return `\0${id}`;
      if (/^#app(\/|$)/.test(id)) return "\0#app";
      // One copy for the app and the module, which pnpm hides from the project.
      if (id === "vue-i18n" && i18n) return this.resolve(id, path.join(i18n, "package.json"));
      if (!id.startsWith("#") && !importer?.startsWith("\0#") && !importer?.startsWith(posix(generated))) return null;
      // Only the tsconfig in .nuxt knows where these are.
      const [mapped] = mappedPaths(id, imported);
      const found = mapped && (await this.resolve(mapped, imported));
      return found || (/^#(build|internal)\//.test(id) ? "\0#app" : null);
    },
    load(id) {
      if (id === "\0#app") return appModule;
      if (id !== "\0#imports" && id !== "\0#components") return null;
      return [...(id === "\0#imports" ? imports : components)]
        .map(([local, { from, name }]) => `export { ${name} as ${local} } from ${JSON.stringify(from)};`)
        .join("\n");
    },
    // Runs on compiled .vue files, where a component in the template has become a call.
    transform: { order: "post", handler: addImports },
  };
  function addImports(code: string, id: string) {
    if (
      // Components of a Nuxt module count on the auto-imports as well.
      /node_modules(?!.*\.vue(\?|$))/.test(id) ||
      id.startsWith("\0") ||
      !/\.(vue|[jt]sx?)(\?|$)/.test(id) ||
      /type=style/.test(id)
    )
      return null;
    const added = new Set<string>();
    const use = (name: string, source: Source, local = `__nuxt_${name}`) => {
      added.add(`import { ${source.name} as ${local} } from ${JSON.stringify(source.from)};`);
      return local;
    };
    const resolved = code
      // A component of the file's own name comes with one more argument.
      .replace(/_?resolveComponent\("([\w-]+)"[^)]*\)/g, (call, name: string) => {
        const pascal = name.replace(/(^|-)(\w)/g, (_, _dash, letter: string) => letter.toUpperCase());
        const source = components.get(pascal);
        return source ? use(pascal, source) : call;
      })
      .replace(/\b_ctx\.(\w+)/g, (access, name: string) => {
        const source = imports.get(name);
        return source ? use(name, source) : access;
      });
    for (const [local, source] of imports)
      if (
        new RegExp(`(?<![.\\w$])${local}\\(`).test(code) &&
        !new RegExp(
          `(function|const|let|var|class|as)\\s+${local}\\b|import\\s[^;]*?[{,\\s]${local}[\\s,}][^;]*?from`,
        ).test(code)
      )
        use(local, source, local);
    return added.size ? { code: `${[...added].join(" ")} ${resolved}`, map: null } : null;
  }
  // What the module of UnoCSS adds to Vite; the config file is the project's.
  const host = packageDirectory("@unocss/nuxt", project.root) ?? project.root;
  return [autoImports, hasUno && importPackage("@unocss/vite", host).then((plugin) => plugin?.())];
}
