import { existsSync, globSync, readFileSync } from "node:fs";
import * as module from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts = require("typescript");
import type { Plugin, Rollup, UserConfig } from "vite";
import { captured, contentOf } from "./files.js";
import { withoutExit } from "./guard.js";
import { hashOf, Kept } from "./kept.js";
import { nextConfig, otherLoaders, toAliases } from "./next-config.js";
import { nuxtStyleOptions } from "./nuxt.js";
import { importFile, importPackage, installing, packageDirectory, readPackage } from "./packages.js";
import { nodesIn, parseText } from "./syntax.js";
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
  const loaded = await withoutSlow(load);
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

/** All that these bring along is left out, and each takes a third of a second or more to load. */
const SLOW_PLUGINS =
  /^(@tanstack\/(router-plugin|react-start)|@react-router\/dev|react-router-devtools|@sentry\/react-router|vite-plugin-vue-devtools)(\/|$)/;

function withoutSlow<Result>(load: () => Promise<Result>): Promise<Result> {
  // Node has it since 22.15.
  const hooks = module.registerHooks?.({
    resolve(id, context, next) {
      const { parentURL = "" } = context;
      const isSlow = SLOW_PLUGINS.test(id.replace(/.*\/node_modules\//, "")) && parentURL.includes(".timestamp-");
      const code = isSlow && standIn(readFileSync(fileURLToPath(parentURL), "utf8"), id);
      if (!code) return next(id, context);
      return { url: `data:text/javascript,${encodeURIComponent(code)}`, format: "module", shortCircuit: true };
    },
  });
  return load().finally(() => hooks?.deregister());
}

/** Only for a config that does nothing with them but call them in its list of plugins. */
function standIn(config: string, id: string): string | undefined {
  const names = config.split("\n").flatMap((line) => {
    const [imported = "", from] = line.split(" from ");
    return line.startsWith("import ") && from?.includes(`"${id}"`) ? captured(imported, /(?<=[ ,{])([\w$]+)/g) : [];
  });
  const isFine = (use: ts.Node) => {
    const call = use.parent;
    if (ts.findAncestor(use, ts.isImportDeclaration)) return true;
    return ts.isCallExpression(call) && call.expression === use && /^plugins: *\[/.test(call.parent.parent.getText());
  };
  const uses = nodesIn(parseText("config.js", config), ts.isIdentifier).filter(({ text }) => names.includes(text));
  if (!names.length || names.includes("as") || !uses.every(isFine)) return;
  const given = names.filter((name) => name !== "default").map((name) => `none as ${name}`);
  return `const none = () => []; export { ${["none as default", ...given]} };`;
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
  if (project.framework.id !== "vue") return [];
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
