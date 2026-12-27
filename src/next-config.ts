import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Alias, SassPreprocessorOptions } from "vite";
import { withLimit } from "./browser.js";
import { firstExisting, nearest, packageOf, pathIn, pathOf, posix } from "./files.js";
import { withoutExit } from "./guard.js";
import { packageDirectory, packageNameOf, readPackage } from "./packages.js";
import { NEXT_CONFIGS } from "./project.js";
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

/** Folders besides `node_modules` that webpack looks for packages in, as an alias for each thing in them. */
export const moduleAliases = (folders: string[] = [], root: string): Alias[] =>
  folders.flatMap((folder, index) => {
    const directory = path.resolve(root, folder);
    const isLater = folders.slice(0, index).includes("node_modules");
    const names = path.basename(folder) === "node_modules" || !existsSync(directory) ? [] : readdirSync(directory);
    return names
      .map((name) => ({ find: name.replace(/\.\w+$/, ""), replacement: path.join(directory, name) }))
      .filter(({ find }) => find && !(isLater && packageDirectory(find, root)));
  });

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

interface Turbopack {
  resolveAlias?: object;
  rules?: unknown;
}

interface WebpackConfig {
  resolve?: { alias?: object; modules?: string[] };
  module?: { rules?: unknown };
  plugins?: unknown[];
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
  const webpack = new Proxy({}, { get: () => class {} });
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
  const caller = path.join(mkdtempSync(path.join(tmpdir(), `120f${process.pid}-`)), `next-config.${ext}`);
  const code = `import * as given from ${JSON.stringify(posix(file))};
const config = given.default?.default ?? given.default ?? given;
export default () => typeof config === "function" ? config("phase-production-build", { defaultConfig: {} }) : config;`;
  writeFileSync(caller, code);
  return caller;
}

const configs: Record<string, ReturnType<typeof readConfig>> = {};
/** The project's next.config, read once for all builds of this run. */
export const nextConfig = (vite: typeof import("vite"), project: Project) =>
  (configs[project.root] ??= readConfig(vite, project));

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
    const loading = vite.loadConfigFromFile({} as never, callerOf(file, workspace), root, "silent");
    const loaded = await withoutExit(() => withLimit(loading, "it", 10_000));
    return settingsOf((loaded?.config ?? {}) as NextConfig, root, path.basename(file));
  } finally {
    process.env = env;
    process.stdout.write = write;
  }
}

function settingsOf(config: NextConfig, root: string, name: string) {
  const { compiler, experimental, sassOptions = {} } = config;
  const webpack = webpackSettings(config, root);
  const turbopack = config.turbopack ?? experimental?.turbo;
  const leftOut = [
    ...(webpack ? [] : ["webpack()"]),
    ...["styledComponents", "emotion"].filter((one) => compiler?.[one]),
    ...(experimental?.swcPlugins ? ["swcPlugins"] : []),
    ...(webpack?.plugins?.length ? ["webpack plugins"] : []),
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
      resolve: {
        alias: [
          ...toAliases({ ...webpack?.resolve?.alias, ...turbopack?.resolveAlias }, root),
          ...moduleAliases(webpack?.resolve?.modules, root),
        ],
      },
      define: Object.fromEntries(values.map(([name, value]) => [name, JSON.stringify(value)])),
      css: { preprocessorOptions: { scss: sass, sass } },
      reactCompiler: config.reactCompiler ?? experimental?.reactCompiler ?? false,
    },
  };
}
