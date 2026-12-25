import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Alias, InlineConfig, Plugin, Rollup, UserConfig } from "vite";
import { findDocumentAttributes } from "./app-shell.js";
import { Chunk } from "./chunk.js";
import type { Overlay } from "./compare.js";
import { keepFiles } from "./guard.js";
import { environment } from "./env.js";
import { nextConfig, otherLoaders, toAliases } from "./next-config.js";
import { nuxtPlugin } from "./nuxt.js";
import { loadPostcss, tailwindPlugin } from "./postcss.js";
import {
  findGlobalImports,
  firstExisting,
  mappedPaths,
  NEXT_CONFIGS,
  packageDirectory,
  packageEntry,
  posix,
  readPackage,
  type Import,
  type Project,
  installing,
} from "./project.js";
import { allProviders, shellId } from "./providers.js";
import { shimPlugin, webpackStyleImports } from "./shims.js";
import { UserError, type Location } from "./types.js";

export interface BundleInput {
  file: string;
  exportName: string;
  project: Project;
  setup?: string;
  stories?: string;
  sidecar?: string;
  /** What the made-up props take from packages and files of the project. */
  libraries: string[];
  providers: Provider[];
  /** Values for variables nothing sets, used once the component did not load without them. */
  madeUp?: Record<string, string>;
  /** The app's own providers. */
  shell?: Map<string, string>;
  /** Readable error messages instead of production's error codes. */
  development?: boolean;
  /** The other side of `--vs`: file contents that replace the ones on disk. */
  overlay?: Overlay;
}

export interface Provider {
  from: string;
  /** What it would have in the app. */
  without?: string;
  imports: string;
  wrap: string;
}

export interface Bundle {
  assets: Map<string, string | Uint8Array>;
  html: string;
  publicDir: string;
  /** What the component itself pulls in: bytes per npm package or project file, and what the project imports to get it. */
  packages: Map<string, { bytes: number; through: string }>;
  /** The project's files among it, the measured one first. */
  files: string[];
  notes: string[];
  /** The project file that pulls in Node's own modules. */
  serverFile?: string;
  locate(asset: string, line: number, column?: number): (Location & { external?: string }) | undefined;
  /** The file's text as this build saw it, empty when there is no such file. */
  sourceOf(file: string): string;
  framework: Project["framework"];
}

/** For each module the project file that leads to it and what that file imports for it. */
type Reachable = Map<string, { importer: string; through: string }>;

const ENTRY = "\0virtual:120fps";
const STYLE = "virtual:120fps-style-";
/** What the router loads for an address, which is the whole app when its providers include the router. */
const ROUTE_PAGE = /\(\)\s*=>\s*import\([^()]*\)/g;
const ROUTE_TABLE = /\bRouteRecordRaw\b|\bcreateRouter\(|\bcomponent:\s*(async\s*)?\(\)\s*=>\s*import\(/;
const RUNTIME = path.join(path.dirname(fileURLToPath(import.meta.url)), "runtime");
/** Plugins that take over the whole build, write into the project or only matter for deployment. */
const FOREIGN_PLUGINS =
  /react-router|remix|astro|sveltekit|tanstack|router-generator|nitro|pwa|workbox|sentry|checker|visualizer|compress|legacy|dts|devtools|cloudflare|netlify|vercel|mkcert|inspect|html-transform|singlefile|electron|external|lib-inject/i;
const EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".vue"];

/** `notes` are filled even when the build fails: what it left out may be the reason. */
export const bundle = (input: BundleInput, notes: string[] = []) =>
  build(input, notes).catch((error) => Promise.reject(explain(error, input)));

const contentOf = (file: string) =>
  statSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file, "utf8") : undefined;
const pathOf = (id: string) => id.split("?")[0]!;

/** Settings that only the project's own build tool would apply. */
function noteLeftOut({ root, viteConfig }: Project, notes: string[], readNext: boolean): void {
  const next = readNext ? undefined : firstExisting(root, NEXT_CONFIGS);
  const babel = viteConfig ? [] : globSync("{.babelrc{,.js,.json},babel.config.{js,json,cjs}}", { cwd: root });
  for (const [config, settings] of [
    [next, /\b(env|resolveAlias|sassOptions|styledComponents|swcPlugins|webpack)\s*[:(]/g],
    [babel[0] && path.join(root, babel[0]), /\b(plugins)\b/g],
  ] as const) {
    const names = new Set([...((config && contentOf(config)) ?? "").matchAll(settings)].map(([, name]) => name));
    if (config && names.size) notes.push(`Built without ${[...names].join(", ")} of ${path.basename(config)}.`);
  }
  if (!viteConfig && firstExisting(root, ["package.json"]) && readPackage(root).babel?.plugins)
    notes.push("Built without babel.plugins of package.json.");
}

/** What the project's own config may change. */
function defaults({ project, development }: BundleInput, env: ReturnType<typeof environment>): InlineConfig {
  const mode = development ? "development" : "production";
  return {
    root: project.root,
    mode,
    define: {
      "process.env.NODE_ENV": JSON.stringify(mode),
      "process.env": JSON.stringify({ ...env.processEnv, NODE_ENV: mode }),
      ...env.importMeta,
      global: "globalThis",
    },
    resolve: {
      dedupe: ["react", "react-dom", "vue", "preact"],
      // Packages keep their readable errors behind this condition.
      ...(development && { conditions: ["module", "browser", mode] }),
      alias: [
        ...(project.isPreact ? [{ find: /^react(-dom)?(?=\/|$)/, replacement: "preact/compat" }] : []),
        ...(project.viteConfig || "nuxt" in project.dependencies ? [] : [webpackStyleImports]),
      ],
      ...(!project.viteConfig && { tsconfigPaths: true }),
    },
    // Vue's JSX is its plugin's, and an older one sets `esbuild`, which Vite ignores next to `oxc`.
    ...((project.framework !== "vue" || !project.viteConfig) && {
      oxc: {
        ...(project.framework !== "vue" && { jsx: { runtime: "automatic", development: false } }),
        // Next.js and Babel drop an import of nothing but types, whatever the tsconfig says.
        ...(!project.viteConfig && { typescript: { onlyRemoveTypeImports: false } }),
      },
    }),
    // Bun hands these to import.meta.env too.
    envPrefix: project.viteConfig ? env.prefixes : [...env.prefixes, "BUN_PUBLIC_"],
  };
}

async function build(input: BundleInput, notes: string[]): Promise<Bundle> {
  const { project } = input;
  const vite = await loadVite(project, notes);
  const own = await userConfig(vite, project, notes);
  project.appRoot = own.root ?? project.root;
  const styles = findGlobalImports(project);
  const usesTailwind = Object.keys(project.dependencies).some((name) => /^@?tailwindcss\b/.test(name));
  // A stylesheet behind an alias or an import cannot be read here, so it gets the benefit of the doubt.
  const loadsTailwind = styles.some(({ specifier, importer }) =>
    /tailwind|@import\s+["'](?!https?:)/.test(contentOf(path.resolve(path.dirname(importer), specifier)) ?? "tailwind"),
  );
  if (usesTailwind && !loadsTailwind)
    notes.push("Found no global stylesheet that loads Tailwind, so its utilities are missing here.");
  noteLeftOut(project, notes, own.reactCompiler !== undefined);
  const env = environment(vite, project, own, input.madeUp);
  notes.push(...env.notes);
  const { plugins: ownPlugins, reactCompiler: compiling, ...ownConfig } = own;
  const reachable: Reachable = new Map();
  const layout = findDocumentAttributes(project);
  const config: InlineConfig = {
    ...vite.mergeConfig(defaults(input, env), ownConfig),
    configFile: false,
    base: "/",
    logLevel: "silent",
    // Vite logs who imports a missing stylesheet; the error it throws next names neither.
    customLogger: { ...vite.createLogger("silent"), error: (text) => failOnMissingSheet(text, project) },
    ...(!own.css?.postcss && { css: { ...own.css, postcss: await loadPostcss(project) } }),
    plugins: [
      harnessPlugin(input, styles, layout, vite, reachable, notes),
      shimPlugin(project, notes, input.file),
      await reactCompiler(project, notes, compiling),
      ownPlugins,
      tailwindPlugin(project, notes),
      await vuePlugins(input, ownPlugins),
      jsonAsCode,
      unreadFiles(project),
      "nuxt" in project.dependencies && nuxtPlugin(project),
    ],
    build: {
      // Absolute, so that no other root or plugin moves it: source map paths start here.
      outDir: path.join(project.root, "dist"),
      write: false,
      minify: false,
      sourcemap: true,
      target: "esnext",
      modulePreload: false,
      reportCompressedSize: false,
      cssCodeSplit: false,
      rollupOptions: {
        input: ENTRY,
        // One icon from a package of thousands loads that icon only.
        experimental: { lazyBarrel: true },
        shimMissingExports: true,
        onwarn() {},
        output: { entryFileNames: "entry.js", keepNames: true } as object,
      },
    },
  };
  const result = await vite.build(config).catch((error) => {
    const { plugin, hook } = error.errors?.[0] ?? error;
    const index = ownPlugins?.findIndex(({ name }) => name === plugin) ?? -1;
    // One that fails on a file says what is wrong with that file.
    if (hook !== "buildStart" || index < 0) throw error;
    ownPlugins?.splice(index, 1);
    notes.push(`Built without ${plugin}, which failed: ${reasonOf(error, project)}`);
    return vite.build(config).catch((second) => {
      // Probably what the plugin would have generated.
      throw /resolve|could not load/i.test(plainText(second)) ? error : second;
    });
  });
  const [{ output }] = [result].flat() as [Rollup.RollupOutput];
  const publicDir = path.resolve(project.appRoot, own.publicDir || "public");
  return assemble(output, input, reachable, notes, publicDir, indexHtml(project, layout?.file, notes));
}

async function loadVite(project: Project, notes: string[]): Promise<typeof import("vite")> {
  const directory = project.viteConfig && packageDirectory("vite", project.root);
  const entry = directory && path.join(directory, "dist/node/index.js");
  // Older ones bundle with Rollup, which takes three times as long. Their plugins run in ours, too.
  if (!entry || !existsSync(entry)) return import("vite");
  const major = Number.parseInt(readPackage(directory).version);
  if (major >= 8) return import(pathToFileURL(entry).href);
  notes.push(`Built with Vite 8, not with your project's Vite ${major}.`);
  return import("vite");
}

type OwnConfig = Omit<UserConfig, "plugins"> & { plugins?: Plugin[]; reactCompiler?: boolean | object };

async function userConfig(vite: typeof import("vite"), project: Project, notes: string[]): Promise<OwnConfig> {
  if (!project.viteConfig) {
    const next = await nextConfig(vite, project, notes).catch(
      (error) => void notes.push(`next.config could not be loaded, built without it: ${reasonOf(error, project)}`),
    );
    // An alias that cannot be read is named once an import needs it.
    return next ?? { resolve: { alias: await bundlerAliases(project, notes).catch(() => []) } };
  }
  keepFiles(project.workspace);
  try {
    const loaded = await vite.loadConfigFromFile(
      { command: "build", mode: "production" },
      project.viteConfig,
      project.root,
      "silent",
    );
    const { root, plugins = [], server: _server, ...config } = loaded?.config ?? {};
    const flat = (await Promise.all(plugins.flat(Infinity as 1))).flat(Infinity as 1) as (Plugin | false | null)[];
    return {
      ...config,
      ...(root && { root: path.resolve(project.root, root) }),
      plugins: flat
        .filter((plugin): plugin is Plugin => !!plugin && !FOREIGN_PLUGINS.test(plugin.name))
        // Nothing is written, and what they do with the written files, like adding up their size, crashes.
        .map((plugin) => Object.assign(plugin, { closeBundle: undefined })),
    };
  } catch (error) {
    notes.push(
      `${path.basename(project.viteConfig)} could not be loaded, built without it: ${reasonOf(error, project)}`,
    );
    return {};
  }
}

const bundlerConfig = ({ root }: Pick<Project, "root">) =>
  globSync("{webpack,rspack,rsbuild,next}.config.{js,cjs,mjs,ts,mts}", { cwd: root })[0];

async function bundlerAliases({ root }: Project, notes: string[]): Promise<Alias[]> {
  const file = bundlerConfig({ root });
  let config: any = {};
  if (file && !file.startsWith("next.")) {
    const { default: given } = await import(pathToFileURL(path.join(root, file)).href);
    config = typeof given === "function" ? await given({ env: "production" }, { mode: "production" }) : given;
    const loaders = otherLoaders(config.module?.rules);
    if (loaders.length) notes.push(`Built without ${loaders.join(", ")} of ${file}.`);
  }
  // Parcel reads them from package.json.
  return toAliases({ ...readPackage(root).alias, ...config.source?.alias, ...config.resolve?.alias }, root);
}

async function vuePlugins({ file, project }: BundleInput, own?: Plugin[]): Promise<Plugin[]> {
  if (project.framework !== "vue") return [];
  const hasJsx = own?.some(({ name }) => name === "vite:vue-jsx");
  const missing = [
    ...(own ? [] : ["@vitejs/plugin-vue"]),
    ...(/\.[jt]sx$/.test(file) && !hasJsx ? ["@vitejs/plugin-vue-jsx"] : []),
  ];
  // Nuxt brings the plugins along, several packages deep.
  const host = ["nuxt", "@nuxt/vite-builder"].reduce(
    (from, name) => packageDirectory(name, from) ?? from,
    project.root,
  );
  return Promise.all(
    missing.map(async (name) => {
      const directory = packageDirectory(name, host);
      // Projects on webpack, Rspack or the Vue CLI do not have it.
      if (!directory && name === "@vitejs/plugin-vue")
        return (await import(new URL("./vendor/plugin-vue.js", import.meta.url).href)).default();
      if (!directory)
        throw new UserError(`${name} is not installed; Vue needs it to compile ${path.basename(file)}.`, {
          fix: `npm install --save-dev ${name}`,
        });
      return (await import(pathToFileURL(packageEntry(directory)).href)).default();
    }),
  );
}

/** Next.js runs it by itself; a Vite project has it among its own plugins. */
async function reactCompiler(project: Project, notes: string[], on?: boolean | object): Promise<Plugin | undefined> {
  if (on === false || project.viteConfig || !("babel-plugin-react-compiler" in project.dependencies)) return;
  const [compiler, core, next] = ["babel-plugin-react-compiler", "@babel/core", "next"].map((name) =>
    packageDirectory(name, project.root),
  );
  const babelEntry = core ? packageEntry(core) : path.join(next ?? "", "dist/compiled/babel/core.js");
  if (!compiler || !existsSync(babelEntry))
    return void notes.push(
      "Built without the React Compiler, because @babel/core is not installed: your app may re-render less than this.",
    );
  const babel = await import(pathToFileURL(babelEntry).href).then((module) => module.default ?? module);
  const config = firstExisting(project.root, NEXT_CONFIGS);
  // Without it, components are compiled that the app leaves as they are.
  const [, written = "infer"] = (config && contentOf(config)!.match(/compilationMode:\s*["'](\w+)/)) || [];
  const options = typeof on === "object" ? on : on ? {} : { compilationMode: written };
  return {
    name: "120fps:react-compiler",
    enforce: "pre",
    transform(code, id) {
      if (id.includes("node_modules") || !/\.[jt]sx?$/.test(id)) return null;
      return babel.transformAsync(code, {
        filename: id,
        plugins: [[compiler, options]],
        parserOpts: { plugins: ["jsx", ...(/\.tsx?$/.test(id) ? ["typescript"] : [])] },
        configFile: false,
        babelrc: false,
        sourceMaps: true,
      });
    },
  };
}

function harnessPlugin(
  input: BundleInput,
  styles: Import[],
  layout: ReturnType<typeof findDocumentAttributes>,
  vite: typeof import("vite"),
  reachable: Reachable,
  notes: string[],
): Plugin {
  const { file, project, overlay } = input;
  const shells = new Map([...(input.shell ?? [])].map(([from, source]) => [shellId(from), source]));
  const layoutId = layout && `${posix(layout.file)}?120fps-document`;
  if (layoutId) shells.set(layoutId, layout!.source);
  const showsPages = /router-?view/i.test(overlay?.get(file) ?? readFileSync(file, "utf8"));
  return {
    name: "120fps",
    enforce: "pre",
    async resolveId(id, importer, options) {
      const find = (target: string, kind?: string) =>
        this.resolve(target, importer, { skipSelf: true, kind } as object).catch(() => null);
      if (id === ENTRY || shells.has(id)) return id;
      if (id.startsWith(STYLE)) {
        const style = styles[Number(id.slice(STYLE.length))]!;
        const found = await this.resolve(style.specifier, style.importer, { skipSelf: true });
        if (!found) notes.push(`Measured without ${style.specifier}, which does not resolve. Is it built?`);
        return found ?? "\0empty:120fps";
      }
      if (importer === ENTRY) {
        if (path.isAbsolute(id)) return id;
        const found = await this.resolve(id, file, { skipSelf: true });
        // The project's alias for a package has been applied once already and may match its own result.
        const isFile = found && path.isAbsolute(found.id);
        return (isFile ? found : await this.resolve(id, importer, { skipSelf: true })) ?? fromWorkspace(id, project);
      }
      if (id.startsWith(".prisma/") && !(await find(id)))
        throw new UserError("Prisma's client is not generated. Run npx prisma generate, then measure again.");
      if (!importer) return null;
      const isPackage = importer.includes("node_modules");
      const { kind } = options as { kind?: string };
      if (isPackage && kind === "require-call") return (await find(id, kind)) ?? `\0missing:${id}`;
      const from = path.normalize(importer);
      const origin = overlay?.origin(from) ?? from;
      if (origin !== from && id.startsWith(".")) id = posix(path.resolve(path.dirname(origin), id));
      // Some frameworks bring this alias along and only write it into a tsconfig they generate.
      const folders = /^[@~]\//.test(id) ? ["src", "app", "."] : [];
      const isBare = /^[@\w]/.test(id);
      // The shims have something to say about server-only.
      if (!folders.length && (isPackage || /^(virtual:|server-only$)/.test(id) || !(isBare || overlay))) return null;
      for (const target of [id, ...folders.map((name) => path.join(project.root, name, id.slice(2)))]) {
        const found = await find(target);
        if (found) return found;
      }
      return (overlay && deletedFile(id, importer, overlay)) ?? (isBare ? workspaceSource(id, importer) : undefined);
    },
    load(id) {
      if (id === ENTRY) return entrySource(input, styles.length, layoutId);
      if (id === "\0empty:120fps") return "";
      // Usually an optional package, required inside a try.
      if (id.startsWith("\0missing:")) return `throw new Error("Cannot find module '${id.slice(9)}'");`;
      if (shells.has(id)) return shells.get(id);
      const changed = /\.(vue|[mc]?[jt]sx?|css|s[ac]ss|less|json)$/.test(id) ? overlay?.get(path.normalize(id)) : null;
      return changed ?? withSourceMap(id, project);
    },
    generateBundle() {
      const queue = [...this.getModuleIds()]
        .filter((id) => posix(id) === posix(file))
        .map((id) => ({ id, importer: id, through: id }));
      for (const { id, ...origin } of queue) {
        if (reachable.has(id)) continue;
        reachable.set(id, origin);
        for (const next of this.getModuleInfo(id)?.importedIds ?? [])
          queue.push({ id: next, ...(packageOf(id) ? origin : { importer: id, through: packageOf(next) ?? next }) });
      }
    },
    async transform(source, id) {
      const name = pathOf(id);
      const hasRoutes = !showsPages && ROUTE_TABLE.test(source);
      const code = hasRoutes ? source.replace(ROUTE_PAGE, "async () => ({ render: () => null })") : source;
      if (name.endsWith(".js") && !name.includes("node_modules") && /<[A-Za-z>]/.test(code))
        return vite.transformWithOxc(code, name, { lang: "jsx", jsx: { runtime: "automatic" } });
      return hasRoutes ? { code, map: null } : null;
    },
  };
}

/** A plugin that turns JSON into code leaves the name, and Vite would read the code as JSON again. */
const jsonAsCode: Plugin = {
  name: "120fps:json-as-code",
  enforce: "pre",
  transform: (code, id) =>
    /\.json$/.test(pathOf(id)) && /^\s*(export|import|const|var|let)\b/m.test(code)
      ? { code, map: null, moduleType: "js" }
      : null,
};

/** A file that no plugin turned into code would be read as JavaScript, and import as nothing. */
const unreadFiles = ({ root }: Project): Plugin => ({
  name: "120fps:unread-files",
  enforce: "post",
  transform(code, id) {
    const [, kind] = pathOf(id).match(/\.(ya?ml|toml|graphql|gql|mdx?|csv|xml)$/) ?? [];
    if (!kind || /\bexport\s*(default\b|[{*]|(const|let|var)\s)|\bmodule\.exports\b/.test(code)) return null;
    throw new UserError(`No plugin of this build reads .${kind} files: ${posix(path.relative(root, pathOf(id)))}.`, {
      fix: `Add the Vite plugin for .${kind} files to vite.config, or move the data into a .json or .ts file.`,
    });
  },
});

/** Build output of the repository itself brings its source map, so that findings name the source. */
function withSourceMap(id: string, { workspace }: Project) {
  if (!/\.[mc]?jsx?$/.test(id) || id.includes("node_modules") || !posix(id).startsWith(posix(workspace))) return;
  const code = contentOf(id);
  const [, url = ""] = code?.match(/\/\/# sourceMappingURL=(\S+)\s*$/) ?? [];
  const map = url && !url.startsWith("data:") && contentOf(path.resolve(path.dirname(id), url));
  return map ? { code: code!, map } : undefined;
}

/** The old version may import a file that is gone by now. An alias has been replaced by its path here. */
function deletedFile(id: string, importer: string, overlay: Overlay): string | undefined {
  const targets =
    id.startsWith(".") || path.isAbsolute(id) ? [path.resolve(path.dirname(importer), id)] : mappedPaths(id, importer);
  const names = targets.flatMap((target) =>
    ["", ...EXTENSIONS, ...EXTENSIONS.map((ext) => `/index${ext}`)].map((ending) => target + ending),
  );
  const file = names.find((name) => !existsSync(name) && typeof overlay.get(name) === "string");
  return file && posix(file);
}

/** React for a package that only lists it as a peer: any copy the workspace installed. */
function fromWorkspace(id: string, { workspace }: Project): string | null {
  const [name] = id.split("/");
  const [sibling] = globSync(`*/*/node_modules/${name}`, { cwd: workspace });
  const directory = packageDirectory(name!, workspace) ?? (sibling && path.join(workspace, sibling));
  return directory ? path.join(directory, `${id.slice(name!.length + 1) || "index"}.js`) : null;
}

/** A workspace sibling whose declared entry is not built yet: use its sources. */
function workspaceSource(id: string, importer: string): string | undefined {
  const [scope, name] = id.split("/");
  const packageName = id.startsWith("@") ? `${scope}/${name}` : scope!;
  const subpath = id.slice(packageName.length + 1);
  const directory = packageDirectory(packageName, path.dirname(importer));
  if (!directory) return;
  const { source, module, main, types } = readPackage(directory);
  // What a build would write, like dist/index.mjs, has its source under src.
  const built = subpath.replace(/^(dist|build|lib)\//, "").replace(/\.[mc]?js$/, "");
  const stems = subpath
    ? [`src/${built}`, subpath, `src/${built}/index`]
    : [source, module, main, types, "src/index"].filter(Boolean).flatMap((entry: string) => {
        const stem = entry.replace(/^\.\//, "").replace(/(\.d)?\.\w+$/, "");
        return [stem, stem.replace(/^[^/]+/, "src")];
      });
  const endings = /\.(css|s[ac]ss|less)$/.test(subpath) ? [""] : EXTENSIONS;
  return firstExisting(
    directory,
    stems.flatMap((stem) => endings.map((ending) => stem + ending)),
  );
}

function entrySource(input: BundleInput, styleCount: number, layoutId?: string): string {
  const { file, project, exportName, setup, stories, sidecar, libraries } = input;
  const isVue = project.framework === "vue";
  const providers = allProviders(input);
  const from = (target: string) => JSON.stringify(posix(target));
  const parts = Object.entries({ module: file, setup, stories, sidecar }).flatMap(([name, target]) =>
    target ? [{ name, target }] : [],
  );
  const given = [
    // Vue's runtime mounts the default export, which only a .vue file always has.
    ...(isVue && !file.endsWith(".vue")
      ? [`module: { default: module[${JSON.stringify(exportName)}] ?? module.default }`]
      : ["module"]),
    ...parts.slice(1).map(({ name }) => name),
    `libraries: { ${libraries.map((library, index) => `${from(library)}: library${index}`).join(", ")} }`,
  ].join(", ");
  const wraps = providers.map(({ wrap }) => wrap).join();
  return [
    ...Array.from({ length: styleCount }, (_, index) => `import "${STYLE}${index}";`),
    ...(layoutId ? [`import ${JSON.stringify(layoutId)};`] : []),
    ...parts.map(({ name, target }) => `import * as ${name} from ${from(target)};`),
    ...providers.map(({ imports }) => imports),
    ...libraries.map((library, index) => `import * as library${index} from ${from(library)};`),
    isVue
      ? `import * as vue from "vue";
import { start } from ${from(path.join(RUNTIME, "vue.js"))};
await start({ vue, ${given}, install: [${wraps}] });`
      : `import * as React from "react";
import { anyValue as any } from ${from(path.join(RUNTIME, "values.js"))};
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { start } from ${from(path.join(RUNTIME, "react.js"))};
const h = React.createElement;
await start({ React, createRoot, flushSync, ${given}, exportName: ${JSON.stringify(exportName)}, providers: [${wraps}] });`,
  ].join("\n");
}

/** What `index.html` writes on `<html>` and `<body>`, and a note about the stylesheets the app links from elsewhere. */
function indexHtml({ appRoot }: Project, layout: string | undefined, notes: string[]) {
  const file = firstExisting(appRoot, ["index.html", "public/index.html"]);
  const page = (contentOf(file ?? "") ?? "").replace(/<!--[\s\S]*?-->/g, "");
  const links = `${page}${contentOf(layout ?? "") ?? ""}`.matchAll(
    /<link\b[^>]*?href=["']((?:https?:)?\/\/[^"']+)[^>]*>/g,
  );
  const sheets = [...links].filter(([tag]) => /stylesheet|fonts\.googleapis/.test(tag));
  // Without the query, which makes Google's addresses longer than a note.
  const remote = [...new Set(sheets.map(([, href]) => href!.split("?")[0]))];
  if (remote.length)
    notes.push(
      `There is no network while measuring, so these stylesheets are missing: ${remote.join(", ")}. To include them, install them as packages and import them.`,
    );
  return ["html", "body"].map((tag) => {
    const [opening = ""] = page.match(new RegExp(`<${tag}\\s[^>]*>`, "i")) ?? [];
    const attributes = opening.match(/\s(class|lang|dir|data-[\w-]+)=("[^"]*"|'[^']*')/g) ?? [];
    // Placeholders are filled by the server or the bundler.
    return attributes.filter((attribute) => !/<%|\{\{|%\w+%/.test(attribute)).join("");
  });
}

function assemble(
  output: Rollup.RollupOutput["output"],
  { file, project, overlay }: BundleInput,
  reachable: Reachable,
  notes: string[],
  publicDir: string,
  [onHtml, onBody]: string[],
): Bundle {
  const assets = new Map<string, string | Uint8Array>();
  const chunks = new Map<string, Chunk>();
  const packages: Bundle["packages"] = new Map();
  for (const item of output) {
    assets.set(`/${item.fileName}`, item.type === "chunk" ? item.code : item.source);
    if (item.type !== "chunk") continue;
    const unresolved = item.imports.find((name) => !output.some(({ fileName }) => fileName === name));
    if (unresolved) throw unresolvedImport(unresolved, [file, ...Object.keys(item.modules)], project);
    if (item.map) {
      const chunk = new Chunk(item.code, item.map);
      chunks.set(`/${item.fileName}`, chunk);
      assets.set(`/${item.fileName}`, chunk.code);
    }
    for (const [id, module] of Object.entries(item.modules)) {
      const origin = reachable.get(id);
      if (!origin) continue;
      const name = packageOf(id) ?? pathOf(id);
      const { bytes, through } = packages.get(name) ?? { bytes: 0, through: origin.through };
      packages.set(name, { bytes: bytes + module.renderedLength, through });
    }
  }
  const sheets = [...assets.keys()]
    .filter((name) => name.endsWith(".css"))
    .map((name) => `<link rel="stylesheet" href="${name}">`);
  return {
    assets,
    publicDir,
    packages,
    notes,
    serverFile: [...reachable].find(([id]) => id.includes("__vite-browser-external"))?.[1].importer,
    html: `<!doctype html><html${onHtml}><head><meta charset="utf-8"><style>:where(html,body,#root){height:100%}</style>${sheets.join("")}</head><body${onBody}><div id="root"></div><script type="module" src="/entry.js"></script></body></html>`,
    framework: project.framework,
    files: [...reachable.keys()]
      .filter((id) => path.isAbsolute(id) && !packageOf(id))
      .map((id) => path.normalize(pathOf(id))),
    sourceOf: (file) => overlay?.get(file) ?? contentOf(file) ?? "",
    locate(asset, line, column) {
      const entry = chunks.get(asset)?.locate(line, column);
      if (!entry?.originalSource) return;
      const directory = path.join(project.root, "dist", path.dirname(asset));
      const file = path.resolve(directory, entry.originalSource.replace(/^file:\/\/\//, ""));
      const external = file.startsWith(RUNTIME) ? "120fps" : packageOf(file);
      return { file, line: entry.originalLine! + 1, ...(external && { external }) };
    },
  };
}

function failOnMissingSheet(logged: string, project: Project): void {
  const [, specifier, directory] = plainText(logged).match(/resolve `@import "(.+)"` from (.+)/) ?? [];
  if (!specifier || !directory) return;
  const sheets = globSync("*.{css,s[ac]ss,less,vue}", { cwd: directory }).map((name) => path.join(directory, name));
  const error = unresolvedImport(specifier, sheets, project);
  const importer = path.relative(project.root, error.details.at?.file ?? directory);
  throw Object.assign(error, { message: `${posix(importer)}: ${error.message}` });
}

function unresolvedImport(specifier: string, importers: string[], project: Project): UserError {
  const isNamed = (text = "") => text.includes(`"${specifier}"`) || text.includes(`'${specifier}'`);
  const file = importers.map(pathOf).find((id) => path.isAbsolute(id) && isNamed(contentOf(id)));
  const at = file && { file, line: contentOf(file)!.split("\n").findIndex(isNamed) + 1 };
  const config = bundlerConfig(project);
  const keys = config ? readFileSync(path.join(project.root, config), "utf8").matchAll(/([\w@~#./-]+)["']?\s*:/g) : [];
  const alias = [...keys].find(([, key]) => `${specifier}/`.startsWith(`${key}/`))?.[1];
  const question = at ? ". Is it installed, generated or built?" : " from this package. Is it installed?";
  const [mapped] = file && specifier[0] !== "." ? mappedPaths(specifier, file) : [];
  // With nothing but a baseUrl, every package counts as mapped onto its own name.
  const isMapped = mapped && !posix(mapped).endsWith(`/${specifier}`);
  return new UserError(`"${specifier}" does not resolve${question}`, {
    ...(at && { at }),
    ...installing(specifier, project, file && path.dirname(file)),
    ...(alias && { fix: `The alias ${alias} in ${config} could not be read. Add it to paths in tsconfig.json.` }),
    ...(isMapped && {
      fix: `tsconfig.json maps it to ${posix(path.relative(project.root, mapped))}, which does not exist.`,
    }),
  });
}

function packageOf(id: string): string | undefined {
  return posix(id).match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];
}

const plainText = (error: unknown) => stripVTControlCharacters(String((error as Error)?.message ?? error));

/** The line that says what went wrong, below those that only say where. */
function reasonOf(error: unknown, { root }: Project): string {
  const lines = plainText(error)
    .replace(/^[^]*\nCaused by:/, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const reason =
    lines.find(
      (line) =>
        !/:undefined:\w+$|^((Build|Transform) failed with|\[plugin [^\]]+\]( .*\.\w+(\?\S*)?(:\d+)*)?$)/.test(line),
    ) ?? "";
  return reason
    .replace(/^((\w*Error: )|\[[^\]]+\]\s*)+/, "")
    .replaceAll(root + path.sep, "")
    .replaceAll(`${posix(root)}/`, "");
}

/** Rollup and Rolldown errors, reduced to what the reader can act on. */
interface BuildError extends Error {
  id?: string;
  loc?: { line: number };
}

function explain(error: unknown, input: BundleInput): Error {
  const { project } = input;
  // Rolldown hands on what a plugin threw in a list of its own.
  const errors = [error, ...((error as { errors?: unknown[] }).errors ?? [])] as BuildError[];
  const thrown = errors.find((candidate) => candidate instanceof UserError);
  // Rollup puts the plugin in front of the message and the file below it.
  if (thrown) return Object.assign(thrown, { message: reasonOf(thrown, project) }) as UserError;
  const text = plainText(error);
  const [, extended] =
    text.match(/failed to resolve "extends":"([^"]+)"|Failed to load tsconfig '([^']+)'/)?.filter(Boolean) ?? [];
  if (extended)
    return new UserError(`The tsconfig.json needs ${extended}, which does not exist.`, {
      fix: extended.includes(".nuxt/")
        ? "Run: npx nuxt prepare"
        : "Run the script that writes it, like the project's postinstall.",
    });
  const [, missing, importer = input.file] =
    text.match(/Could not resolve ['"]([^'"]+)['"](?: (?:from|in) ['"]?([^\s'"]+))?/i) ??
    text.match(/find stylesheet to import[^]*?["']([^"'\n]+)["'][^]*?\n +(\S.*\.s[ac]ss) \d/) ??
    [];
  if (missing) return unresolvedImport(missing, [path.resolve(importer)], project);
  // Plugins name the place; Rolldown, Sass and PostCSS only have it in the text.
  const placed = errors.find((candidate) => candidate.id && candidate.loc?.line);
  const [, file = placed?.id, line = placed?.loc!.line] =
    text.match(/\[ ([^\]\n]+?):(\d+):\d+ \]/) ??
    text.match(/^\s*(\S.*\.s[ac]ss) (\d+):\d+ /m) ??
    text.match(/(\S+\.(?:css|less)):(\d+):\d+: /) ??
    [];
  const reason = reasonOf(error, project).replace(/ \(\d+:\d+\)$/, "");
  // A stylesheet's error often has no line: the name it complains about leads there.
  const sheet = errors.find(({ id }) => /\.(css|s[ac]ss|less)$/.test(id ?? ""))?.id;
  const [, named] = reason.match(/(?:^|\s)[`'"]([^`'"]+)[`'"]/) ?? [];
  const namedOn =
    (contentOf(pathOf(sheet ?? ""))
      ?.split("\n")
      .findIndex((text) => text.includes(named!)) ?? 0) + 1;
  const at = file
    ? { file: path.resolve(project.root, pathOf(file)), line: Number(line) }
    : sheet && { file: path.resolve(pathOf(sheet)), line: namedOn || 1 };
  return new UserError(`Build failed: ${reason}`, {
    ...(at && { at }),
    ...(sheet && { fix: "Correct the stylesheet, then measure again." }),
  });
}
