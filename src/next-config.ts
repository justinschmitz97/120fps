import path from "node:path";
import type { Alias } from "vite";
import { keepFiles } from "./guard.js";
import { firstExisting, NEXT_CONFIGS, type Project } from "./project.js";

export const toAliases = (given: object, root: string): Alias[] =>
  Object.entries(given).flatMap(([find, target]) => {
    const value = typeof target === "string" ? target : target?.browser;
    return typeof value === "string"
      ? { find, replacement: value.startsWith(".") ? path.resolve(root, value) : value }
      : [];
  });

const LOADER = /[\w@.-]+-loader\b|@(?!svgr|tailwindcss)[\w-]+\/(webpack|loader)\b/g;
const DONE_BY_VITE = /^(next-.*|(babel|ts|swc|esbuild|css|style|sass|less|postcss|file|url|vue)-)loader$|^mini-css/;

export const otherLoaders = (rules: unknown): string[] =>
  [...new Set(JSON.stringify(rules ?? []).match(LOADER))].filter((name) => !DONE_BY_VITE.test(name));

/** Enough of webpack's own config for the usual recipes to run on, SVGR's included. */
function webpackSettings(config: any, dir: string) {
  const images = { test: /\.(svg|png|jpe?g)$/, loader: "next-image-loader", issuer: {}, resourceQuery: { not: [] } };
  const resolve = { alias: {}, fallback: {}, extensions: [] };
  const module = { rules: [images] };
  const given = { context: dir, resolve, module, plugins: [], externals: [], experiments: {}, optimization: {} };
  const webpack = new Proxy({}, { get: () => class {} });
  const app = { distDir: ".next", ...config };
  const options = { isServer: false, dev: false, dir, config: app, defaultLoaders: { babel: {} }, webpack };
  try {
    return config.webpack?.(given, options) ?? given;
  } catch {}
}

/** The project's next.config, as far as a Vite build can follow it; nothing without one. */
export async function nextConfig(vite: typeof import("vite"), { root, workspace }: Project, notes: string[]) {
  const file = firstExisting(root, NEXT_CONFIGS);
  if (!file) return;
  keepFiles(workspace);
  const [env, write] = [process.env, process.stdout.write];
  // Next.js has read the .env files by the time it reads its config.
  process.env = { NODE_ENV: "production", SKIP_ENV_VALIDATION: "1", ...vite.loadEnv("production", root, "") };
  // What the config prints must not end up in the report.
  process.stdout.write = process.stderr.write.bind(process.stderr);
  let timer: NodeJS.Timeout | undefined;
  try {
    // A function gets the phase where Vite's gets its environment.
    const loaded = await Promise.race([
      vite.loadConfigFromFile("phase-production-build" as never, file, root, "silent"),
      new Promise<never>((_, reject) => (timer = setTimeout(reject, 10_000, new Error("It took over 10 s.")))),
    ]);
    const config: any = loaded?.config ?? {};
    const webpack = webpackSettings(config, root);
    const turbopack = config.turbopack ?? config.experimental?.turbo;
    const leftOut = [
      ...(webpack ? [] : ["webpack()"]),
      ...["basePath", "images"].filter((name) => config[name]),
      ...["styledComponents", "emotion", "define"].filter((name) => config.compiler?.[name]),
      ...(config.experimental?.swcPlugins ? ["swcPlugins"] : []),
      ...(webpack?.plugins.length ? ["webpack plugins"] : []),
      ...otherLoaders([webpack?.module.rules, turbopack?.rules]),
    ];
    if (leftOut.length) notes.push(`Built without ${leftOut.join(", ")} of ${path.basename(file)}.`);
    const { prependData, additionalData = prependData, loadPaths = [], includePaths = [] } = config.sassOptions ?? {};
    const sass = { additionalData, loadPaths: [...loadPaths, ...includePaths].map((dir) => path.resolve(root, dir)) };
    return {
      resolve: { alias: toAliases({ ...webpack?.resolve.alias, ...turbopack?.resolveAlias }, root) },
      define: Object.fromEntries(
        Object.entries(config.env ?? {}).map(([name, value]) => [`process.env.${name}`, JSON.stringify(value)]),
      ),
      css: { preprocessorOptions: { scss: sass, sass } },
      reactCompiler: (config.reactCompiler ?? config.experimental?.reactCompiler ?? false) as boolean | object,
    };
  } finally {
    clearTimeout(timer);
    process.env = env;
    process.stdout.write = write;
  }
}
