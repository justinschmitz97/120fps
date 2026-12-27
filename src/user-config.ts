import { existsSync, globSync, readFileSync } from "node:fs";
import * as module from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin, Rollup, UserConfig } from "vite";
import { captured, contentOf } from "./files.js";
import { withoutExit } from "./guard.js";
import { hashOf, Kept } from "./kept.js";
import { nextConfig, otherLoaders, toAliases } from "./next-config.js";
import { nuxtStyleOptions } from "./nuxt.js";
import { importFile, importPackage, installing, packageDirectory, packageNameOf, readPackage } from "./packages.js";
import { UserError, type BundleInput, type Project, type Vite } from "./types.js";
import { compilerSfc } from "./vue-sfc.js";

/** Plugins that take over the whole build, write into the project or only matter for deployment. */
const FOREIGN_PLUGINS =
  /react-router|remix|astro|sveltekit|tanstack|router-generator|nitro|pwa|workbox|sentry|checker|visualizer|compress|legacy|dts|devtools|cloudflare|netlify|vercel|mkcert|inspect|html-transform|singlefile|electron|external|lib-inject/i;

export type OwnConfig = Omit<UserConfig, "plugins"> & { plugins?: Plugin[]; reactCompiler?: boolean | object };

export async function userConfig(vite: Vite, project: Project, notes: string[]): Promise<OwnConfig> {
  if (!project.viteConfig) return withoutVite(vite, project, notes);
  const env = { command: "build", mode: "production" } as const;
  const { viteConfig, root: directory } = project;
  const load = () => withoutExit(() => vite.loadConfigFromFile(env, viteConfig, directory, "silent"));
  const loaded = await withoutForeign(load);
  const { root, plugins = [], server: _server, ...config } = loaded?.config ?? {};
  const flat = (await Promise.all(plugins.flat(Infinity as 1))).flat(Infinity as 1) as (Plugin | false | null)[];
  for (const plugin of flat) {
    if (!plugin) continue;
    // Nothing is written, and what a plugin does with written files, like adding up their size, crashes.
    plugin.closeBundle = undefined;
    // Takes seconds to look for all the packages it knows, and only for the development server.
    if (plugin.name === "unplugin-auto-import") plugin.config = undefined;
  }
  return {
    ...config,
    ...(root && { root: path.resolve(project.root, root) }),
    plugins: flat.filter((plugin): plugin is Plugin => !!plugin && !FOREIGN_PLUGINS.test(plugin.name)),
  };
}

/** They can take seconds to load, only to be left out. */
function withoutForeign<Result>(load: () => Promise<Result>): Promise<Result> {
  let isUsed = false;
  // Node has it since 22.15.
  const hooks = module.registerHooks?.({
    resolve(id, context, next) {
      const { parentURL = "" } = context;
      const name = packageNameOf(id.replace(/.*\/node_modules\//, ""));
      const isForeign = FOREIGN_PLUGINS.test(name) || name.startsWith("@vitest/");
      if (!isForeign || !parentURL.includes(".timestamp-")) return next(id, context);
      const lines = readFileSync(fileURLToPath(parentURL), "utf8").split("\n");
      const line = lines.find((line) => line.startsWith("import ") && line.includes(`"${id}"`));
      const imported = line?.split(" from ")[0];
      // What makes the whole config is no plugin.
      if (!imported || /config/i.test(imported)) return next(id, context);
      isUsed = true;
      const names = captured(imported, /[{,] *(\w+)/g).filter((one) => one !== "default");
      const code = `const none = () => []; export { ${["default", ...names].map((one) => `none as ${one}`)} };`;
      return { url: `data:text/javascript,${encodeURIComponent(code)}`, format: "module", shortCircuit: true };
    },
  });
  return load()
    .finally(() => hooks?.deregister())
    .catch((error) => (isUsed ? load() : Promise.reject(error)));
}

async function withoutVite(vite: Vite, project: Project, notes: string[]): Promise<OwnConfig> {
  const textOf = (file = "") => contentOf(path.join(project.root, file)) ?? "";
  const [babel = ""] = globSync("{.babelrc{,.*},babel.config.*}", { cwd: project.root });
  if (/\bplugins\b/.test(textOf(babel))) notes.push(`Built without plugins of ${babel}.`);
  const own = manifestOf(project).babel;
  if (own?.plugins) notes.push("Built without babel.plugins of package.json.");
  const next = await nextConfig(vite, project);
  if (next) notes.push(...next.notes);
  if (next) return next.config;
  const css = await nuxtStyleOptions(vite, project, notes);
  // Expo brings the compiler along and only needs the switch.
  const files = [babel, bundlerConfig(project), ...globSync("app.{json,config.*}", { cwd: project.root })];
  const reactCompiler = /react-compiler|reactCompiler["']?:\s*true/.test(JSON.stringify(own) + files.map(textOf));
  return { reactCompiler, ...(await bundlerSettings(project, notes)), ...(css && { css }) };
}

const manifestOf = ({ root }: Project) => (existsSync(path.join(root, "package.json")) ? readPackage(root) : {});

export const bundlerConfig = ({ root }: Project) =>
  globSync("{next,craco,webpack,rspack,rsbuild}.config.{js,cjs,mjs,ts,mts}", { cwd: root })[0];

async function bundlerSettings(project: Project, notes: string[]): Promise<OwnConfig> {
  const { root } = project;
  const file = bundlerConfig(project);
  const given = file && (await importFile(path.join(root, file)));
  const called = typeof given === "function" ? await given({ production: true }, { mode: "production" }) : given;
  const { module, plugins = [], resolve, source, tools, webpack } = [called].flat()[0] || {};
  const defined = flatten({ ...source?.define, ...Object.assign({}, ...plugins.map(definitionsOf)) });
  // Vite takes no other expressions.
  const isPlain = ([name, code]: [string, string]) =>
    /^[\w$.]+$/.test(name) && /^([\w$.]+|"([^"\\]|\\.)*"|[[{][^]*)$/.test(code);
  const leftOut = [
    ...otherLoaders(module?.rules),
    ...Object.keys(tools ?? {}).map((name) => `tools.${name}`),
    ...defined.flatMap((one) => (isPlain(one) ? [] : one[0])),
  ];
  if (leftOut.length) notes.push(`Built without ${leftOut.join(", ")} of ${file}.`);
  // Parcel reads them from package.json, and Craco has webpack's in a field of their own.
  const alias = { ...manifestOf(project).alias, ...source?.alias, ...webpack?.alias, ...resolve?.alias };
  return {
    resolve: { alias: toAliases(alias, root) },
    define: Object.fromEntries(defined.filter((one) => isPlain(one) && one[0] !== "process.env.NODE_ENV")),
  };
}

/** What webpack's or Rspack's DefinePlugin and EnvironmentPlugin put in place of names in the code. */
function definitionsOf(plugin?: Record<string, any>): object | undefined {
  if (plugin?.name === "DefinePlugin") return plugin._args[0];
  const { definitions, keys, defaultValues } = plugin ?? {};
  const set = (key: string) => [`process.env.${key}`, JSON.stringify(process.env[key] ?? defaultValues[key])];
  return definitions ?? (defaultValues && Object.fromEntries(keys.map(set)));
}

const flatten = (given: object, prefix = ""): [name: string, code: string][] =>
  Object.entries(given).flatMap(([name, value]) =>
    value && typeof value === "object" ? flatten(value, `${prefix}${name}.`) : [[prefix + name, String(value)]],
  );

export async function vuePlugins({ file, project }: BundleInput, own?: Plugin[]): Promise<Plugin[]> {
  if (project.framework !== "vue") return [];
  // Projects on webpack, Rspack or the Vue CLI do not have it, and Nuxt has it several packages deep.
  const vue = own ? undefined : (await import(new URL("./vendor/plugin-vue.js", import.meta.url).href)).default;
  // Left to itself it looks the compiler up from the root, where a Nuxt project has no Vue.
  const plugins = vue ? [vue({ compiler: compilerSfc(project.root) })] : [];
  if (!/\.[jt]sx$/.test(file) || own?.some(({ name }) => name === "vite:vue-jsx")) return plugins;
  const name = "@vitejs/plugin-vue-jsx";
  const vueJsx = await importPackage(name, project.root);
  if (vueJsx) return [...plugins, vueJsx()];
  const message = `${name} is not installed; Vue needs it to compile ${path.basename(file)}.`;
  throw new UserError(message, installing(name, project));
}

interface Compiled {
  code: string;
  map: Rollup.ExistingRawSourceMap;
}
/** Half of the build of an app that compiles all of its components. */
const compiled = new Kept<Compiled>("react-compiler", 50 * 2 ** 20);

/** For projects without a Vite config; the others have it among their own plugins. */
export async function reactCompiler({ root }: Project, notes: string[], on?: boolean | object) {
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
