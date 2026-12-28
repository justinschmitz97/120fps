import { createRequire } from "node:module";
import path from "node:path";
import type { Alias, SassPreprocessorOptions } from "vite";
import { withLimit } from "./browser.js";
import { firstExisting, nearest, packageOf, pathIn, pathOf, posix } from "./files.js";
import { withoutExit } from "./guard.js";
import { NEXT_CONFIG_MS } from "./limits.js";
import { packageNameOf, readPackage } from "./packages.js";
import { NEXT_CONFIGS } from "./project.js";
import { temporaryModule } from "./scratch.js";
import { keep, whileLoading } from "./stale.js";
import type { Project } from "./types.js";

export const toAliases = (given: object, root: string): Alias[] =>
  Object.entries(given).flatMap(([find, target]) => {
    const value = target?.browser ?? target;
    // With webpack's `$` at its end, a name stands for itself only.
    const exact = find.endsWith("$") && new RegExp(`^${find.replace(/[^\w$]/g, "\\$&")}`);
    return typeof value === "string"
      ? { find: exact || find, replacement: value.startsWith(".") ? path.resolve(root, value) : value }
      : [];
  });

/** Folders besides `node_modules` that webpack looks for packages in. */
export const moduleFolders = (folders: string[] = [], root: string): string[] =>
  folders.filter((folder) => path.basename(folder) !== "node_modules").map((folder) => path.resolve(root, folder));

const DONE_BY_VITE =
  /^((builtin:)?((next-.*|babel|ts|swc|esbuild|css|style|sass|less|postcss|file|url|vue|lightningcss|thread|cache|source-map)-loader)|next|mini-css-extract-plugin|@rspack\/core|@svgr\/webpack|@tailwindcss\/(webpack|turbopack))$/;

/** The loaders that rules of webpack, Rspack or Turbopack name, as package or as file of the project. */
export function otherLoaders(rules: unknown, root: string): string[] {
  const loadersIn = (rule: unknown, key: string): string[] => {
    if (typeof rule === "string") return /^(use|loaders?|.*\*.*)$/.test(key) ? [rule] : [];
    if (Array.isArray(rule)) return rule.flatMap((one) => loadersIn(one, key));
    // The options of a loader may hold anything.
    const inner = Object.entries(rule ?? {}).filter(([name]) => /^(use|loaders?|rules|oneOf|.*\*.*)$/.test(name));
    return inner.flatMap(([name, one]) => loadersIn(one, name));
  };
  const nameOf = (loader: string) => {
    const file = pathOf(loader);
    return (
      packageOf(file) ?? (/^\.|^\w:|^\//.test(file) ? pathIn(root, path.resolve(root, file)) : packageNameOf(file))
    );
  };
  return [...new Set(loadersIn(rules, "").map(nameOf))].filter((name) => !DONE_BY_VITE.test(name));
}

type BundlerPlugin = Record<string, any>;

/** What webpack's or Rspack's DefinePlugin and EnvironmentPlugin put in place of names in the code. */
function definitionsOf(plugin?: BundlerPlugin): object | undefined {
  if (plugin?.name === "DefinePlugin") return plugin._args[0];
  const { definitions, keys, defaultValues } = plugin ?? {};
  const set = (key: string) => [`process.env.${key}`, JSON.stringify(process.env[key] ?? defaultValues[key])];
  return definitions ?? (defaultValues && Object.fromEntries(keys.map(set)));
}

const flatten = (given: object, prefix = ""): [name: string, code: string][] =>
  Object.entries(given).flatMap(([name, value]) =>
    value && typeof value === "object" ? flatten(value, `${prefix}${name}.`) : [[prefix + name, String(value)]],
  );

/** As Vite takes them, which knows no expressions but names and values. */
export function definesOf(plugins: (BundlerPlugin | undefined)[], given: object = {}) {
  const isPlain = ([name, code]: [string, string]) =>
    /^[\w$.]+$/.test(name) && /^([\w$.]+|"([^"\\]|\\.)*"|[[{][^]*)$/.test(code);
  const defined = flatten({ ...given, ...Object.assign({}, ...plugins.map(definitionsOf)) });
  const define = defined.filter((one) => isPlain(one) && one[0] !== "process.env.NODE_ENV");
  return {
    define: Object.fromEntries(define),
    others: defined.filter((one) => !isPlain(one)).map(([name]) => name),
  };
}

interface Turbopack {
  resolveAlias?: object;
  rules?: unknown;
}

interface WebpackConfig {
  resolve?: { alias?: object; modules?: string[] };
  module?: { rules?: unknown };
  plugins?: BundlerPlugin[];
}

interface NextConfig {
  basePath?: string;
  env?: Record<string, string>;
  compiler?: Record<string, unknown>;
  sassOptions?: Pick<SassPreprocessorOptions, "additionalData"> & {
    prependData?: SassPreprocessorOptions["additionalData"];
    loadPaths?: string[];
    includePaths?: string[];
  };
  reactCompiler?: boolean | object;
  turbopack?: Turbopack;
  experimental?: { turbo?: Turbopack; swcPlugins?: unknown; reactCompiler?: boolean | object };
  webpack?(config: WebpackConfig, options: object): WebpackConfig | undefined;
}

/** Enough of webpack's own config for the usual recipes to run on, SVGR's included. */
function webpackSettings(config: NextConfig, dir: string): WebpackConfig | undefined {
  const images = { test: /\.(svg|png|jpe?g)$/, loader: "next-image-loader", issuer: {}, resourceQuery: { not: [] } };
  const resolve = { alias: {}, fallback: {}, extensions: [], modules: ["node_modules"] };
  const module = { rules: [images] };
  const given = { context: dir, resolve, module, plugins: [], externals: [], experiments: {}, optimization: {} };
  // Next.js brings webpack along; its plugins only have to tell later what they were given.
  const pluginOf = (_: object, name: string) =>
    class {
      name = name;
      _args: unknown[];
      constructor(...args: unknown[]) {
        this._args = args;
      }
    };
  const webpack = new Proxy({}, { get: pluginOf });
  const app = { distDir: ".next", ...config };
  const options = { isServer: false, dev: false, dir, config: app, defaultLoaders: { babel: {} }, webpack };
  // Some plugins build a worker of their own right here, into the project.
  for (const [file, webpackPackage] of Object.entries(createRequire(import.meta.url).cache))
    if (/webpack[\\/]lib[\\/]index\.js$/.test(file)) webpackPackage!.exports.Compiler.prototype.run = () => {};
  try {
    return config.webpack?.(given, options) ?? given;
  } catch {
    // Without a result, `webpack()` is named among what the build leaves out.
  }
}

/** Vite hands a config function one argument and Next.js two, so a file of ours calls it. */
function callerOf(file: string, workspace: string): string {
  const { type } = readPackage(path.dirname(nearest(path.dirname(file), ["package.json"], { workspace }) ?? ""));
  const ext = type === "module" || /\.m[jt]s$/.test(file) ? "mjs" : "cts";
  const code = `import * as given from ${JSON.stringify(posix(file))};
const config = given.default?.default ?? given.default ?? given;
export default () => typeof config === "function" ? config("phase-production-build", { defaultConfig: {} }) : config;`;
  return temporaryModule(`next-config.${ext}`, code);
}

/** Next.js follows the paths of the tsconfig in its config, too. */
async function withPaths(vite: typeof import("vite"), caller: string, root: string) {
  const { module, dependencies } = await vite.runnerImport<{ default: () => unknown }>(caller, {
    root,
    configFile: false,
    logLevel: "silent",
    define: { __dirname: JSON.stringify(root) },
    resolve: { tsconfigPaths: true },
  });
  return { config: await module.default(), dependencies };
}

const configs: Record<string, ReturnType<typeof readConfig>> = {};
/** The project's next.config, read once for all builds of this run. */
export const nextConfig = (vite: typeof import("vite"), project: Project) =>
  (configs[project.root] ??= whileLoading(() => readConfig(vite, project)));

/** As far as a Vite build can follow it; nothing without one. */
async function readConfig(vite: typeof import("vite"), { root, workspace }: Project) {
  const file = firstExisting(root, NEXT_CONFIGS);
  if (!file) return;
  const [env, write] = [process.env, process.stdout.write];
  // Next.js has read the .env files by the time it reads its config.
  process.env = { NODE_ENV: "production", SKIP_ENV_VALIDATION: "1", ...vite.loadEnv("production", root, "") };
  // What the config prints must not end up in the report.
  process.stdout.write = process.stderr.write.bind(process.stderr);
  try {
    const caller = callerOf(file, workspace);
    const loading = vite.loadConfigFromFile({} as never, caller, root, "silent").catch(async (error) => {
      if (!/^Cannot find (package|module) /.test((error as Error).message)) throw error;
      return withPaths(vite, caller, root).catch(() => {
        throw error;
      });
    });
    const loaded = await withoutExit(() => withLimit(loading, "it", NEXT_CONFIG_MS));
    for (const name of loaded?.dependencies ?? []) keep(path.resolve(name));
    return settingsOf((loaded?.config ?? {}) as NextConfig, root, path.basename(file));
  } finally {
    process.env = env;
    process.stdout.write = write;
  }
}

function settingsOf(config: NextConfig, root: string, name: string) {
  const { compiler, experimental, sassOptions = {} } = config;
  const webpack = webpackSettings(config, root);
  const plugins = (webpack?.plugins ?? []).filter(Boolean);
  const { define, others } = definesOf(plugins);
  const turbopack = config.turbopack ?? experimental?.turbo;
  const leftOut = [
    ...(webpack ? [] : ["webpack()"]),
    ...["styledComponents", "emotion"].filter((one) => compiler?.[one]),
    ...(experimental?.swcPlugins ? ["swcPlugins"] : []),
    ...plugins.flatMap((one) =>
      definitionsOf(one) ? [] : (one.name ?? one.constructor.name.replace(/^Object$/, "an unnamed plugin")),
    ),
    ...others,
    ...otherLoaders([webpack?.module?.rules, turbopack?.rules], root),
  ];
  const { prependData, additionalData = prependData, loadPaths = [], includePaths = [] } = sassOptions;
  const sass = { additionalData, loadPaths: [...loadPaths, ...includePaths].map((dir) => path.resolve(root, dir)) };
  // The config may set some of these itself.
  const shared = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("NEXT_PUBLIC_")));
  const defined = Object.entries({ __NEXT_ROUTER_BASEPATH: config.basePath ?? "", ...shared, ...config.env });
  const values = [
    ...Object.entries(compiler?.define ?? {}),
    ...defined.map(([name, value]) => [`process.env.${name}`, value]),
  ];
  return {
    notes: leftOut.length ? [`Built without ${leftOut.join(", ")} of ${name}.`] : [],
    config: {
      resolve: { alias: toAliases({ ...webpack?.resolve?.alias, ...turbopack?.resolveAlias }, root) },
      modules: moduleFolders(webpack?.resolve?.modules, root),
      define: { ...define, ...Object.fromEntries(values.map(([name, value]) => [name, JSON.stringify(value)])) },
      css: { preprocessorOptions: { scss: sass, sass } },
      reactCompiler: config.reactCompiler ?? experimental?.reactCompiler ?? false,
    },
  };
}
