import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Alias, Plugin } from "vite";
import { markupEndings } from "./component-files.js";
import { adviseAlternative } from "./entry.js";
import { captured, OWN, pathIn, posix, RUNTIME, source, sourceFiles } from "./files.js";
import { parseTsconfig } from "./project.js";
import { NothingToMeasure, type BundleInput } from "./types.js";

const PUBLIC_ENV = /^\$(env\/(static|dynamic)\/public|app\/env\/public)$/;
const SERVER_ONLY =
  /^\$(env\/(static|dynamic)\/private|app\/(server|env\/private))$|^[.$#].*\.server(\.[jt]s)?$|^[$#]lib\/server(\/|$)/;

/** What a running app of SvelteKit 1 to 3 gives a component. What one of them lacks is undefined in the others, too. */
const MODULES: Record<string, string> = {
  env: `export const browser = true, dev = false, building = false, version = "120fps";`,
  navigation: `import { onMount } from "svelte";
const nothing = () => {}; const later = async () => {};
export const goto = later, invalidate = later, invalidateAll = later, refreshAll = later, preloadCode = later;
export const preloadData = async () => ({ type: "loaded", status: 200, data: {} });
export const pushState = nothing, replaceState = nothing, beforeNavigate = nothing, onNavigate = nothing, disableScrollHandling = nothing;
export const afterNavigate = (run) => onMount(() => void run({ from: null, to: { url: page.url, params: page.params, route: page.route }, type: "enter", willUnload: false, complete: Promise.resolve() }));`,
  paths: `export const base = "", assets = "";
export const resolve = (route, params = {}) => route.replace(/\\/\\([^)]+\\)/g, "").replace(/\\[+(?:\\.{3})?(\\w+)[^/]*/g, (_, name) => params[name] ?? "") || "/";
export const resolveRoute = resolve, asset = (file) => file, match = async () => null;`,
  state: `export { page }; export const navigating = { from: null, to: null, type: null, willUnload: null, delta: null, complete: null };
export const updated = { current: false, check: async () => false };`,
  stores: `import { readable } from "svelte/store";
const pages = readable(page), navigating = readable(null), updated = Object.assign(readable(false), { check: async () => false });
export { pages as page, navigating, updated }; export const getStores = () => ({ page: pages, navigating, updated });`,
  forms: `export const applyAction = async () => {}, deserialize = (text) => JSON.parse(text);
export const enhance = (form, submit = () => {}) => {
  const listen = (event) => { event.preventDefault(); const formData = new FormData(form, event.submitter); submit({ action: new URL(form.action), formData, data: formData, formElement: form, form, controller: new AbortController(), submitter: event.submitter, cancel() {} }); };
  listen.value = submit; form.addEventListener("submit", listen);
  return { destroy: () => form.removeEventListener("submit", listen) };
};`,
};

/** Its aliases, and stand-ins for the modules that need its server or its router. */
export function kitPlugin({ file, project }: BundleInput, notes: string[]): Plugin {
  const { root } = project;
  const [, folder = ""] = pathIn(root, file).match(/^src\/routes\/(.*?)[^/]*$/) ?? [];
  const names = globSync("src/routes/**/[[]*", { cwd: root }).flatMap((route) =>
    captured(path.basename(route), /\[(?:\.{3})?([\w-]+)/g),
  );
  const params = Object.fromEntries(names.map((name) => [name, /^(lang|locale)$/.test(name) ? "en" : "1"]));
  const route = `/${folder.replace(/\/$/, "")}`;
  const address = route
    .replace(/\/\([^)]+\)/g, "")
    .replace(/\[+(?:\.{3})?([\w-]+)[^/]*/g, (_, name: string) => params[name] ?? "1");
  const [status, error] = path.basename(file) === "+error.svelte" ? [404, { message: "Not Found" }] : [200, null];
  const page = `import { anyData } from ${source(path.join(RUNTIME, "values.js"))};
const NOTE = ${JSON.stringify(`What page.data holds is made up, since no load runs here.`)};
const data = new Proxy({}, { get: (made, key) => typeof key === "symbol" || key === "then" ? undefined : (__fps.notes.includes(NOTE) || __fps.notes.push(NOTE), made[key] ??= anyData(key)) });
const page = { url: new URL(${JSON.stringify(address || "/")}, location.origin), params: ${JSON.stringify(params)}, route: { id: ${JSON.stringify(route)} }, status: ${status}, error: ${JSON.stringify(error)}, data, form: null, state: {} };`;
  let env: Record<string, string> = {};

  return {
    name: "120fps:sveltekit",
    enforce: "pre",
    config: () => ({ resolve: { alias: aliasesOf(root) } }),
    configResolved({ define }) {
      env = JSON.parse(define?.["process.env"] ?? "{}");
    },
    resolveId: (id) => (/^\$(app|env)\//.test(id) && !SERVER_ONLY.test(id) ? `\0${id}` : null),
    load(id) {
      const name = id.startsWith("\0$") ? id.slice(1) : "";
      if (PUBLIC_ENV.test(name)) return publicEnv(env, root, notes);
      const module = MODULES[name.replace("$app/", "").replace("environment", "env")];
      return module && (/\bpage\b/.test(module) ? `${page}\n${module}` : module);
    },
    transform(code, id) {
      if (!OWN.test(id)) return null;
      const [secret] = captured(code, /^\s*import\s(?!type\b)[^;"']*["']([^"']+)["']/gm).filter((from) => SERVER_ONLY.test(from));
      if (!secret) return null;
      const why = `${pathIn(root, id)} imports ${secret}, which only runs on the server`;
      throw new NothingToMeasure(`${why}, so this component cannot run in a browser. ${adviseAlternative(file, project)}`);
    },
  };
}

/** From the tsconfig that `svelte-kit sync` writes, since the plugin that knows them also starts all of SvelteKit. */
function aliasesOf(root: string): Alias[] {
  const { options } = parseTsconfig(path.join(root, "tsconfig.json"));
  const base = String(options.pathsBasePath ?? root);
  const paths = { $lib: ["src/lib"], "$lib/*": ["src/lib/*"], ...options.paths };
  return Object.entries(paths).flatMap(([pattern, [target = ""]]) => {
    const find = pattern.replace(/[$.+?()[\]{}|^\\]/g, "\\$&").replace("*", "(.*)");
    const place = posix(path.resolve(pattern in (options.paths ?? {}) ? base : root, target));
    return pattern === "*" ? [] : { find: new RegExp(`^${find}$`), replacement: place.replace("*", "$1") };
  });
}

/** Its variables as exports and as `env`; SvelteKit itself refuses to build when one that is imported is not set. */
function publicEnv(env: Record<string, string>, root: string, notes: string[]): string {
  const names = sourceFiles(`**/*.{ts,js,${markupEndings()}}`, root).flatMap((file) => {
    const text = readFileSync(file, "utf8");
    const imported = captured(text, /import\s*\{([^}]*)\}\s*from\s*["']\$(?:env\/static|app\/env)\/public["']/g);
    return [...captured(imported.join(), /(?<=^|,)\s*(\w+)/g), ...captured(text, /\benv\.(PUBLIC_\w+)/g)];
  });
  const missing = [...new Set(names)].filter((name) => !(name in env));
  if (missing.length) notes.push(`No .env file sets ${missing.slice(0, 3).join(", ")}, so values were made up.`);
  const made = missing.map((name) => [name, /UR[LI]|HOST|ENDPOINT/.test(name) ? "https://example.invalid" : "made-up"]);
  const all = { ...Object.fromEntries(Object.entries(env).filter(([name]) => /^PUBLIC_\w+$/.test(name))), ...Object.fromEntries(made) };
  return [`export const env = ${JSON.stringify(all)};`, ...Object.keys(all).map((name) => `export const ${name} = env.${name};`)].join("\n");
}
