import { existsSync, globSync, readFileSync } from "node:fs";
import * as module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts = require("typescript");
import type { Plugin, UserConfig } from "vite";
import { captured, contentOf } from "./files.js";
import { withoutExit } from "./guard.js";
import { definesOf, moduleFolders, nextConfig, otherLoaders, toAliases } from "./next-config.js";
import { nuxtStyleOptions } from "./nuxt.js";
import { importFile, packageEntry, readPackage } from "./packages.js";
import { temporaryModule } from "./scratch.js";
import { keep } from "./stale.js";
import { nodesIn, parseText } from "./syntax.js";
import type { Project, Vite } from "./types.js";

/** Plugins that take over the whole build, write into the project or only matter for deployment, but not one that removes what users never load. */
const FOREIGN_PLUGINS =
  /^(?!.*:remove-devtools).*(react-router|remix|astro|sveltekit|tanstack|router-generator|nitro|pwa|workbox|sentry|checker|visualizer|compress|legacy|dts|devtools|cloudflare|netlify|vercel|mkcert|inspect|html-transform|singlefile|electron|external|lib-inject|dynamic-base)/i;

export type OwnConfig = Omit<UserConfig, "plugins"> & {
  plugins?: Plugin[];
  reactCompiler?: boolean | object;
  /** Folders with files that are imported like packages. */
  modules?: string[];
};

export async function userConfig(vite: Vite, project: Project, notes: string[]): Promise<OwnConfig> {
  if (!project.viteConfig) return withoutVite(vite, project, notes);
  const env = { command: "build", mode: "production" } as const;
  const { viteConfig, root: directory } = project;
  const load = () => withoutExit(() => vite.loadConfigFromFile(env, viteConfig, directory, "silent"));
  const loaded = await withoutSlow(load);
  // It is loaded anew each time, but stylesheets are kept that a function from there may have changed.
  for (const name of loaded?.dependencies ?? []) keep(path.resolve(name));
  const { root, plugins = [], server: _server, ...config } = loaded?.config ?? {};
  const flat = (await Promise.all(plugins.flat(Infinity as 1))).flat(Infinity as 1) as (Plugin | false | null)[];
  for (const plugin of flat) {
    if (!plugin) continue;
    // Nothing is written, and what a plugin does with written files, like adding up their size, crashes.
    plugin.closeBundle = undefined;
    forgive(plugin, notes);
    // Vite marks these objects, and a package of the workspace may bring another Vite that cannot work with the marks.
    for (const hook of ["resolveId", "load", "transform"] as const)
      if (typeof plugin[hook] === "object") Object.assign(plugin, { [hook]: { ...plugin[hook] } });
    // Takes seconds to look for all the packages it knows, and only for the development server.
    if (plugin.name === "unplugin-auto-import") plugin.config = undefined;
  }
  return {
    ...config,
    ...(root && { root: path.resolve(project.root, root) }),
    plugins: flat.filter((plugin): plugin is Plugin => !!plugin && !FOREIGN_PLUGINS.test(plugin.name)),
  };
}

/** What a plugin asks of the app's finished files, like a certain entry, does not hold for this page. */
function forgive(plugin: Plugin, notes: string[]): void {
  const { generateBundle: own } = plugin;
  const { handler = own, ...rest } = typeof own === "object" ? own : {};
  if (typeof handler !== "function") return;
  plugin.generateBundle = {
    ...rest,
    async handler(...given) {
      try {
        await handler.apply(this, given);
      } catch (error) {
        notes.push(`Built without what ${plugin.name} does with the finished files: ${(error as Error).message}`);
      }
    },
  };
}

// The config of Tailwind may come from a package of the workspace whose index names its components, too.
const { extensions } = module.createRequire(import.meta.url);
for (const ending of [".tsx", ".jsx"])
  extensions[ending] ??= (loaded, file) => {
    try {
      extensions[".js"]?.(loaded, file);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // Nobody may take what it exports for empty.
      const refuse = (_: object, name: string | symbol) => {
        if (typeof name === "symbol" || name === "__esModule") return undefined;
        throw new Error(`A config cannot use ${name} of ${path.basename(file)}, which has JSX`);
      };
      loaded.exports = new Proxy({}, { get: refuse });
    }
  };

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

const nameOf = (one: ts.PropertyAssignment) => one.name.getText().replace(/["']/g, "");

/** By name, without what this build does itself. Read from the text, since a config in JavaScript may ask Babel for something. */
function babelPlugins(config = ""): string[] {
  const code = parseText("babel.js", /^\s*\{/.test(config) ? `(${config})` : config);
  const isOther = (node: ts.Node) => ts.isPropertyAssignment(node) && /^(test|development)$/.test(nameOf(node));
  const named = nodesIn(code, ts.isPropertyAssignment)
    .filter((one) => nameOf(one) === "plugins" && !ts.findAncestor(one, isOther))
    .flatMap(({ initializer }) =>
      ts.isArrayLiteralExpression(initializer) ? [...initializer.elements] : [initializer],
    )
    .map((one) => (ts.isArrayLiteralExpression(one) ? one.elements[0] : one))
    .map((plugin) => (plugin && ts.isStringLiteral(plugin) ? plugin.text : (plugin?.getText() ?? "")));
  return [...new Set(named)].filter((name) => name && !/react-compiler|transform-runtime|plugin-syntax-/.test(name));
}

/** Also for a config that cannot run: without the compiler, the advice would be another one. */
export const turnsCompilerOn = (config = "") =>
  /^(?!\s*\/\/).*(react-compiler|reactCompiler(Preset\(|["']?\s*:\s*(?!false|undefined)\S))/m.test(config);

const lent = new Set<string>();
/** A plugin sees by whom it is called, and then asks the Vite that it imports, an older one, for what only the newer has. */
export function lendExports(vite: Vite, older: string): void {
  const entry = packageEntry(older);
  if (lent.has(entry)) return;
  lent.add(entry);
  const own = captured(readFileSync(entry, "utf8"), /^export \{([^}]*)\}/gm).join();
  // By `rolldownVersion`, others tell which of the two they have imported.
  const missing = Object.keys(vite).filter((name) => !new RegExp(`\\b${name}\\b`).test(`${own} rolldownVersion`));
  const { href } = pathToFileURL(entry);
  const from = JSON.stringify(import.meta.resolve("vite"));
  const code = `export * from ${JSON.stringify(href)};\nexport { ${missing} } from ${from};`;
  const { href: both } = pathToFileURL(temporaryModule("vite.mjs", code));
  // Node has it since 22.15.
  module.registerHooks?.({
    resolve(id, context, next) {
      const found = next(id, context);
      const isAsked = found.url === href && id === "vite";
      return isAsked ? { ...found, url: both } : found;
    },
  });
}

async function withoutVite(vite: Vite, project: Project, notes: string[]): Promise<OwnConfig> {
  const textOf = (file = "") => contentOf(path.join(project.root, file)) ?? "";
  const [babel = ""] = globSync("{.babelrc{,.*},babel.config.*}", { cwd: project.root });
  const own = manifestOf(project).babel;
  for (const [file, text] of [
    [babel, textOf(babel)],
    ["package.json", JSON.stringify(own)],
  ]) {
    const plugins = babelPlugins(text);
    if (plugins.length) notes.push(`Built without the Babel plugins ${plugins.join(", ")} of ${file}.`);
  }
  const next = await nextConfig(vite, project);
  if (next) notes.push(...next.notes);
  if (next) return next.config;
  const css = await nuxtStyleOptions(vite, project, notes);
  // Expo brings the compiler along and only needs the switch.
  const files = [babel, bundlerConfig(project), ...globSync("app.{json,config.*}", { cwd: project.root })];
  const reactCompiler = turnsCompilerOn(JSON.stringify(own) + files.map(textOf));
  return { reactCompiler, ...(await bundlerSettings(project, notes)), ...(css && { css }) };
}

const manifestOf = ({ root }: Project) => (existsSync(path.join(root, "package.json")) ? readPackage(root) : {});

/** The usual name, else the file that the scripts of package.json build with. */
export function bundlerConfig(project: Project): string | undefined {
  const [usual] = globSync("{next,craco,webpack,rspack,rsbuild}.config.{js,cjs,mjs,ts,mts}", { cwd: project.root });
  const { build, ...others } = manifestOf(project).scripts ?? {};
  const scripts = [build, ...Object.values(others)].join("\n");
  const named = captured(scripts, /\b(?:webpack|rspack|rsbuild)\b[^\n&|;]*?\s(?:--config|-c)[= ]["']?([^\s"']+)/g);
  return usual ?? named.find((file) => existsSync(path.join(project.root, file)));
}

async function bundlerSettings(project: Project, notes: string[]): Promise<OwnConfig> {
  const { root } = project;
  const file = bundlerConfig(project);
  const read = async () => {
    const given = await importFile(path.join(root, file ?? ""));
    return typeof given === "function" ? given({ production: true }, { mode: "production" }) : given;
  };
  const called = file && (await withoutExit(read));
  const { module, plugins = [], resolve, source, tools, webpack } = [called].flat()[0] || {};
  // Craco takes a list, or one to `add`, whose entries may be lists of a plugin and its place.
  const added = [webpack?.plugins?.add ?? webpack?.plugins ?? []].flat(2);
  const { define, others } = definesOf([...plugins, ...added], source?.define);
  const leftOut = [
    ...otherLoaders(module?.rules, root),
    ...Object.keys(tools ?? {}).map((name) => `tools.${name}`),
    ...others,
  ];
  if (leftOut.length) notes.push(`Built without ${leftOut.join(", ")} of ${file}.`);
  // Parcel reads them from package.json, and Craco has webpack's in a field of their own.
  const alias = { ...manifestOf(project).alias, ...source?.alias, ...webpack?.alias, ...resolve?.alias };
  return {
    resolve: { alias: toAliases(alias, root) },
    modules: moduleFolders(resolve?.modules, root),
    define,
  };
}
