/** Browser stand-ins for the parts of Nuxt that need a running Nuxt app. Anything else from `#app` does nothing. */
export const APP = `import { ref, h, reactive, unref } from "vue";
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
const $i18n = { locale: ref("en"), locales: ref([]), t: (key) => key, te: () => false, setLocale: async () => {} };
export const useNuxtApp = () => ({ $i18n, provide() {}, hook() {}, callHook: async () => {}, hooks: { hook() {}, hookOnce() {}, callHook: async () => {} }, payload: { data: {} }, isHydrating: false, runWithContext: (f) => f() });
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
export const I18N = `import { useI18n as __useI18n } from "vue-i18n";
const locales = ref([{ code: "en", name: "English" }]);
export const useI18n = (options) => Object.assign(__useI18n(options), { locales, localeProperties: ref(locales.value[0]), setLocale: async () => {} });
export const useLocalePath = () => (to) => to, useSwitchLocalePath = () => () => "/", useRouteBaseName = () => (to) => to?.name, useLocaleHead = () => ref({ htmlAttrs: {}, link: [], meta: [] });`;

/** What Nuxt UI's plugin writes into the page: the colors that the app config picks. */
export const UI_COLORS = `import * as palettes from "#build/ui-colors";
export const addColors = async () => {
  const colors = palettes.colors ?? (await palettes.loadColors?.());
  const shade = (name, color) => (step) => \`--ui-color-\${name}-\${step}:var(--color-\${color === "neutral" ? "old-neutral" : color}-\${step},\${colors?.[color]?.[step]});\`;
  const rules = Object.entries(useAppConfig().ui?.colors ?? {}).map(([name, color]) => \`--ui-\${name}:var(--ui-color-\${name}-500);\` + [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].map(shade(name, color)).join(""));
  document.head.append(Object.assign(document.createElement("style"), { textContent: \`:root{\${rules.join("")}}\` })); };`;
