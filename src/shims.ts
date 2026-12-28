import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import type { Alias, Plugin, PluginOption, Rollup } from "vite";
import { fontPlugin, imagePlugin, serverActionPlugin, svgPlugin, workerPlugin } from "./asset-plugins.js";
import { isMarkup } from "./component-files.js";
import { adviseAlternative } from "./entry.js";
import { extensionPlugins } from "./extensions.js";
import { captured, contentOf, filesIn, onlyFor, OWN, pathIn, pathOf, routeOf, RUNTIME, quotedPath } from "./files.js";
import { importPackage, packageDirectory, packageNameOf, readPackage } from "./packages.js";
import { mappedPaths } from "./project.js";
import { LEGACY, SESSIONS, STAND_INS } from "./stand-ins.js";
import { nodesIn, parseText } from "./syntax.js";
import { NothingToMeasure, type Project } from "./types.js";

/** What frameworks and webpack setups do that a plain Vite build does not. */
export const shimPlugins = (project: Project, notes: string[], file: string): PluginOption[] => [
  "@docusaurus/core" in project.dependencies && docusaurusPlugin(project),
  standInPlugin(project, notes, file),
  !project.viteConfig && "react-native-web" in project.dependencies && expoPlugin,
  macroPlugin(project),
  svgPlugin(project),
  imagePlugin(project, notes),
  fontPlugin(notes),
  workerPlugin(),
  serverActionPlugin(notes),
  hostPlugin(project, notes),
  extensionPlugins(project),
];

const MACRO = /from\s+["'][^"'\n]+[./]macro["']/;
/** Runs the one plugin of Babel without which nothing of a file that imports a macro works. */
function macroPlugin({ root }: Project): Plugin | undefined {
  const macros = packageDirectory("babel-plugin-macros", root);
  if (!macros || !packageDirectory("@babel/core", root)) return;
  return {
    name: "120fps:macros",
    enforce: "pre",
    transform: onlyFor({ id: OWN }, async (code: string, id: string) => {
      if (!MACRO.test(code) || !/\.[cm]?[jt]sx?$/.test(id)) return null;
      const { transformAsync } = await importPackage("@babel/core", root);
      const syntax = [...(/\.[cm]?ts$/.test(id) ? [] : ["jsx"]), ...(/\.[cm]?tsx?$/.test(id) ? ["typescript"] : [])];
      const setting = { babelrc: false, configFile: false, sourceMaps: true, parserOpts: { plugins: syntax } };
      const options = { ...setting, filename: id, plugins: [macros] };
      return transformAsync(code, options).catch((error: { code?: string }) => {
        // Syntax like that of decorators needs other plugins of the project, whose build knows them.
        if (error.code !== "BABEL_PARSE_ERROR") throw error;
        return null;
      });
    }),
  };
}

/** In stylesheets webpack accepts `~package/file` and the paths of the tsconfig; Vite only asks aliases there. */
export const webpackStyleImports: Alias = {
  // The type rules out a promise, the plugin container awaits it.
  find: /^~(?=[@\w])|^(?=[@\w#~])/,
  replacement: "",
  customResolver: async function (this: Rollup.PluginContext, id: string, importer?: string) {
    if (!importer || !(isMarkup(pathOf(importer)) || /\.(css|s[ac]ss|less)(\?|$)/.test(importer))) return null;
    const found = await Promise.all([id, ...mappedPaths(id, importer)].map((target) => this.resolve(target, importer)));
    return found.find(Boolean);
  } as never,
};

const expoPlugin: Plugin = {
  name: "120fps:expo",
  enforce: "pre",
  config: () => ({
    define: { __DEV__: "false" },
    resolve: {
      alias: [{ find: /^react-native$/, replacement: "react-native-web" }],
      extensions: ["tsx", "ts", "jsx", "js"].flatMap((ext) => [`.web.${ext}`, `.${ext}`]),
    },
  }),
};

/** React would take the page's own `<html>` and `<body>` for these, look for its root above them and never stop. */
function withoutPageTags(code: string, id: string): string {
  const tags = nodesIn(parseText(id, code), (node) => ts.isJsxOpeningLikeElement(node) || ts.isJsxClosingElement(node));
  let result = code;
  for (const { tagName } of tags)
    // As long as before, so that the rest keeps its place.
    if (/^(html|body)$/.test(tagName.getText()))
      result = `${result.slice(0, tagName.getStart())}div ${result.slice(tagName.end)}`;
  return result;
}

const STOOD_IN = new RegExp(`^(${[...Object.keys({ ...STAND_INS, ...LEGACY }), "server-only"].join("|")})$`);
const INLINE_SCRIPTS = `import ${quotedPath(path.join(RUNTIME, "inline-scripts.js"))};`;

function standInPlugin(project: Project, notes: string[], file: string): Plugin {
  const { dependencies, root } = project;
  const route = routeOf(file, root);
  const constants = `const BASE = process.env.__NEXT_ROUTER_BASEPATH ?? "", PATH = ${JSON.stringify(route.path)}, PARAMS = ${JSON.stringify(route.params)};`;
  const modules = { ...STAND_INS, ...LEGACY };
  return {
    name: "120fps:shims",
    enforce: "pre",
    resolveId: onlyFor({ id: STOOD_IN }, (id: string, importer = "") => {
      // A stand-in passes on what it does not replace, from the package itself.
      const isOwn = importer === `\0${id}`;
      const isUsed = /^(client-only$|dotenv\/config$|astro:)/.test(id) || packageNameOf(id) in dependencies;
      if (id in STAND_INS && !isOwn && isUsed) return `\0${id}`;
      const legacy = id in LEGACY && packageDirectory(path.dirname(id), root);
      if (legacy && !existsSync(path.join(legacy, `${path.basename(id)}.js`))) return `\0${id}`;
      if (id !== "server-only") return null;
      throw new NothingToMeasure(
        `${pathIn(root, importer)} is server-only code, so this component cannot run in a browser. ${adviseAlternative(file, project)}`,
      );
    }),
    load: onlyFor({ id: /^\0/ }, (id: string) => {
      const name = id.startsWith("\0") ? id.slice(1) : "";
      const code = modules[name];
      if (code === undefined) return null;
      if (name.startsWith("astro:")) notes.push(`What the component calls of ${name} does nothing here.`);
      if (name in SESSIONS) notes.push(`The signed-in user and other data of ${name} are made up.`);
      return `${constants}\n${code}`;
    }),
    transform: onlyFor({ id: [OWN, /\/pinia\/dist\//] }, (code: string, id: string) => {
      // A store that a module takes when it loads needs one before the app gets its own.
      if (/\/pinia\/dist\/pinia\.m?js$/.test(id)) return { code: `${code}\nsetActivePinia(createPinia());`, map: null };
      if (id.startsWith("\0") || id.includes("node_modules")) return null;
      if ("gatsby" in dependencies && /\b(useStaticQuery|StaticQuery)\b/.test(code))
        notes.push("The data of Gatsby's static queries is made up.");
      if (/<style\s+jsx\b/.test(code))
        notes.push("Built without the scoped styles of <style jsx>, so they apply to the whole page here.");
      const inline = /<script\b[^>]*\bdangerouslySetInnerHTML/.test(code) ? INLINE_SCRIPTS : "";
      const isPage = /\.[jt]sx?$/.test(id) && /<(html|body)[\s>]/.test(code);
      return inline || isPage ? { code: inline + (isPage ? withoutPageTags(code, id) : code), map: null } : null;
    }),
  };
}

function docusaurusPlugin({ root }: Project): Plugin {
  const docusaurus = packageDirectory("@docusaurus/core", root);
  const classic = packageDirectory("@docusaurus/theme-classic", root);
  const themes = [`${root}/src/theme`, `${classic}/lib/theme`, `${docusaurus}/lib/client/theme-fallback`];
  const generated: Record<string, string> = {
    "docusaurus.config": `import config from ${quotedPath(path.join(root, "docusaurus.config"))};
const { navbar, ...rest } = config.themeConfig ?? {};
const all = navbar?.items ?? [];
// Such a link leads where only the plugin for the docs knows.
const items = all.filter(({ type }) => !/^doc/.test(type));
if (items.length < all.length) window.__fps.notes.push("Without the navbar's links to the docs, since only a build of the site knows where they lead.");
export default { ...config, future: config.future ?? {}, themeConfig: { colorMode: {}, docs: { sidebar: {} }, metadata: [], ...rest, navbar: { ...navbar, items } } };`,
    other: `export default { currentLocale: "en", localeConfigs: { en: { direction: "ltr", htmlLang: "en" } } };`,
  };
  return {
    name: "120fps:docusaurus",
    enforce: "pre",
    async resolveId(id, importer) {
      const [, area, name = ""] =
        (docusaurus && id.match(/^@(site|theme|docusaurus|generated)(?:-original|-init)?\/(.+)/)) || [];
      if (!area) return null;
      const own = { router: "react-router-dom", helmet: "react-helmet-async" }[name];
      if (area === "generated" && own) return this.resolve(own, `${docusaurus}/package.json`);
      if (area === "generated") return `\0${id}`;
      const folders = area === "theme" ? themes : [root, `${docusaurus}/lib/client/exports`];
      // Older versions and other themes have less around a page.
      const names = /^(Theme|Layout\/)Provider$/.test(name) ? [name, "Root"] : [name];
      for (const file of names.flatMap((one) => folders.map((folder) => path.join(folder, one)))) {
        const found = await this.resolve(file, importer);
        if (found) return found;
      }
    },
    load: (id) => (id.startsWith("\0@generated/") ? (generated[id.slice(12)] ?? generated.other) : null),
  };
}

const GLOBALS = "virtual:120fps-globals";
/** Every field that nobody has set and every answer is itself again, it shows as nothing, and nobody who waits for it goes on. */
/** Chrome and Edge have a `chrome` of their own on every page, without what only extensions get. */
const SILENT_GLOBAL = `const filled = (own) => (own ? new Proxy(own, { get: (own, key) => own[key] ?? silent[key] }) : silent); const own = {}; const silent = new Proxy(() => {}, { apply: () => silent, set: (_, key, value) => ((own[key] = value), true), get: (_, key) => (key in own ? own[key] : key === Symbol.toPrimitive ? () => "" : silent) });`;
/** As right after the extension was installed: nothing but the defaults that the code asks with. */
const EMPTY_STORAGE = `const area = new Proxy({ async get(keys, done) { const found = keys?.constructor === Object ? { ...keys } : {}; (typeof keys === "function" ? keys : done)?.(found); return found; } }, { get: (own, key) => own[key] ?? silent });
silent.storage = { local: area, sync: area, session: area, managed: area, onChanged: silent };`;

/** Globals that a browser extension, Electron's preload script or Tauri sets, as far as this project has them. */
function hostPlugin({ dependencies, root, workspace }: Project, notes: string[]): Plugin | undefined {
  // The types of an extension's API may be installed for all packages of a workspace at once.
  const { devDependencies } = existsSync(path.join(workspace, "package.json")) ? readPackage(workspace) : {};
  const packages = Object.keys({ ...devDependencies, ...dependencies }).join(" ");
  const manifests = filesIn(root, "{,src/,public/}manifest.json").map((file) => contentOf(file));
  const preloads = "electron" in dependencies ? filesIn(root, "{src,app,electron}/**/*preload*{,/*}.{ts,js}") : [];
  const exposed = preloads.map((file) => readFileSync(file, "utf8")).join("\n");
  const globals = [
    ...(/\b(wxt|plasmo|crxjs|types\/chrome|webextension-polyfill)\b/.test(packages) ||
    manifests.some((text) => text?.includes('"manifest_version"'))
      ? ["chrome", "browser"]
      : []),
    ...(packages.includes("@docusaurus/core") ? ["docusaurus"] : []),
    ...(packages.includes("@tauri-apps/") ? ["__TAURI_INTERNALS__"] : []),
    ...(packages.includes("@tauri-apps/plugin-os") ? ["__TAURI_OS_PLUGIN_INTERNALS__"] : []),
    ...captured(exposed, /exposeInMainWorld\(\s*["'](\w+)/g),
  ];
  if (!globals.length) return;
  return {
    name: "120fps:globals",
    enforce: "pre",
    resolveId: (id) => (id === GLOBALS ? id : null),
    load: (id) =>
      id === GLOBALS
        ? `${SILENT_GLOBAL} ${globals.includes("chrome") ? EMPTY_STORAGE : ""} for (const key of ${JSON.stringify(globals)}) globalThis[key] = filled(globalThis[key]);`
        : null,
    transform(code, id) {
      const isUsed = globals.some((name) => new RegExp(`(?<![\\w"'-])${name}(\\?)?\\.`).test(code));
      if (!isUsed || id.startsWith("\0") || !/^\s*(import|export|<)/m.test(code)) return null;
      notes.push(`Only the real app has ${globals.join(" and ")}. Here a stand-in that answers nothing replaces it.`);
      const added = `import "${GLOBALS}";`;
      return { code: isMarkup(id) ? code.replace(/<script\b[^>]*>/, `$&${added}`) : added + code, map: null };
    },
  };
}
