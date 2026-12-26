import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { fileURLToPath } from "node:url";
import type { InlineConfig, Plugin, Rollup, UserConfig } from "vite";
import { findDocumentAttributes } from "./app-shell.js";
import { Chunk } from "./chunk.js";
import type { Overlay } from "./compare.js";
import { keepFiles, withoutExit } from "./guard.js";
import { contentOf, environment, filesIn, isFile } from "./env.js";
import { nextConfig, otherLoaders, toAliases } from "./next-config.js";
import { nuxtPlugin } from "./nuxt.js";
import { loadPostcss, tailwindPlugin } from "./postcss.js";
import {
  findGlobalImports,
  firstExisting,
  importFile,
  importPackage,
  mappedPaths,
  modulesAt,
  packageDirectory,
  packageNameOf,
  posix,
  readPackage,
  setupName,
  type Import,
  type Project,
  installing,
} from "./project.js";
import { allProviders, shellId } from "./providers.js";
import { shimPlugin, webpackStyleImports } from "./shims.js";
import { NothingToMeasure, UserError, type Location } from "./types.js";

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
  /** What the page has on `<html>` and `<body>`; null to leave it out. */
  frame?: ReturnType<typeof findDocumentAttributes> | null;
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

/** `notes` are filled even when the build fails: what it left out may be the reason. */
export const bundle = (input: BundleInput, notes: string[] = []) =>
  build(input, notes).catch((error) => {
    const failure = explain(error, input);
    if (!(failure instanceof NothingToMeasure)) failure.details.kind ??= "build";
    throw failure;
  });

const pathOf = (id: string) => id.split("?")[0]!;

/** What the project's own config may change. */
function defaults({ project, development }: BundleInput, env: ReturnType<typeof environment>): InlineConfig {
  const mode = development ? "development" : "production";
  return {
    root: project.root,
    mode,
    define: {
      ...env.inlined,
      "process.env.NODE_ENV": JSON.stringify(mode),
      "process.env": JSON.stringify({ ...env.processEnv, NODE_ENV: mode }),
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
    envPrefix: env.prefixes,
  };
}

async function build(input: BundleInput, notes: string[]): Promise<Bundle> {
  const { project } = input;
  keepFiles(project.workspace);
  // Vite goes by it, too, and the shell may have another one.
  process.env.NODE_ENV = "production";
  const { vite, isOlder } = await loadVite(project, notes);
  const own = await userConfig(vite, project, notes).catch((error): OwnConfig => {
    const name = path.basename(project.viteConfig ?? bundlerConfig(project) ?? "package.json");
    notes.push(`${name} could not be loaded, built without it: ${reasonOf(error, project)}`);
    return {};
  });
  project.appRoot = own.root ?? project.root;
  const styles = findGlobalImports(project, input.file);
  const usesTailwind = Object.keys(project.dependencies).some((name) => /^@?tailwindcss\b/.test(name));
  // A stylesheet behind an alias or an import cannot be read here, so it gets the benefit of the doubt.
  const loadsTailwind = styles.some(({ specifier, importer }) =>
    /tailwind|@import\s+["'](?!https?:)/.test(contentOf(path.resolve(path.dirname(importer), specifier)) ?? "tailwind"),
  );
  const isBare = !styles.length && !input.setup && project.root !== project.workspace;
  if (usesTailwind && !loadsTailwind)
    notes.push("Found no global stylesheet that loads Tailwind, so its utilities are missing here.");
  else if (isBare && /^(?![^]*(<style|\.(css|s[ac]ss|less)\b))[^]*\bclass(Name)?=/.test(contentOf(input.file) ?? ""))
    notes.push(`This package loads no global stylesheet. Import the one of your app in ${setupName(project)}.`);
  const env = environment(vite, project, own, input.madeUp);
  notes.push(...env.notes);
  const { plugins: ownPlugins, reactCompiler: compiling, ...ownConfig } = own;
  const reachable: Reachable = new Map();
  const { frame = findDocumentAttributes(project, notes, input.file) } = input;
  const config: InlineConfig = {
    ...vite.mergeConfig(defaults(input, env), ownConfig),
    configFile: false,
    base: "/",
    // Before Vite 8, the default import of a CommonJS package was its `default` everywhere.
    legacy: { inconsistentCjsInterop: isOlder },
    logLevel: "silent",
    // Vite logs who imports a missing stylesheet; the error it throws next names neither.
    customLogger: { ...vite.createLogger("silent"), error: (text) => failOnMissingSheet(text, project) },
    ...(!own.css?.postcss && { css: { ...own.css, postcss: await loadPostcss(project) } }),
    plugins: [
      harnessPlugin({ ...input, frame }, styles, reachable, notes),
      shimPlugin(project, notes, input.file),
      await reactCompiler(project, notes, compiling),
      ownPlugins,
      tailwindPlugin(project, notes),
      await vuePlugins(input, ownPlugins),
      jsonAsCode,
      { name: "120fps:unread-files", enforce: "post" as const, transform: refuseUnread },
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
        moduleTypes: { ".js": "jsx" },
        // Without it, `.js` follows the tsconfig, which may leave the JSX in.
        ...(project.framework !== "vue" && { transform: { jsx: { runtime: "automatic", development: false } } }),
        // One icon from a package of thousands loads that icon only.
        experimental: { lazyBarrel: true },
        shimMissingExports: true,
        onwarn: (warning) => void notes.push(...missingPart(warning, project)),
        output: { entryFileNames: "entry.js", keepNames: true } as object,
      },
    },
  };
  const noted = notes.length;
  const building = vite.build(config).catch((error) => {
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
  try {
    // Files load side by side, so what is noted about them comes in another order each time.
    const built = await building.finally(() => notes.push(...notes.splice(noted).sort()));
    const [{ output }] = [built].flat() as [Rollup.RollupOutput];
    return assemble(output, input, reachable, notes, path.resolve(project.appRoot, own.publicDir || "public"));
  } catch (error) {
    if (!frame?.without) throw error;
    const built = await build({ ...input, frame: null }, notes);
    notes.push(frame.without);
    return built;
  }
}

async function loadVite(project: Project, notes: string[]) {
  const directory = project.viteConfig && packageDirectory("vite", project.root);
  const major = directory ? Number.parseInt(readPackage(directory).version) : 8;
  // Older ones bundle with Rollup, which takes three times as long. Their plugins run in ours, too.
  const isOlder = major < 8;
  if (isOlder) notes.push(`Built with Vite 8, not with your project's Vite ${major}.`);
  const own = directory && !isOlder && (await importPackage("vite", project.root));
  return { vite: (own || (await import("vite"))) as typeof import("vite"), isOlder };
}

type OwnConfig = Omit<UserConfig, "plugins"> & { plugins?: Plugin[]; reactCompiler?: boolean | object };

async function userConfig(vite: typeof import("vite"), project: Project, notes: string[]): Promise<OwnConfig> {
  if (!project.viteConfig) {
    const textOf = (file = "") => contentOf(path.join(project.root, file)) ?? "";
    const [babel = ""] = globSync("{.babelrc{,.*},babel.config.*}", { cwd: project.root });
    if (/\bplugins\b/.test(textOf(babel))) notes.push(`Built without plugins of ${babel}.`);
    const own = manifestOf(project).babel;
    if (own?.plugins) notes.push("Built without babel.plugins of package.json.");
    const next = await nextConfig(vite, project);
    if (next) notes.push(...next.notes);
    // Expo brings the compiler along and only needs the switch.
    const files = [babel, bundlerConfig(project), ...globSync("app.{json,config.*}", { cwd: project.root })];
    const switches = [JSON.stringify(own), ...files.map(textOf)].join();
    const reactCompiler = /react-compiler|reactCompiler["']?:\s*true/.test(switches);
    return next
      ? { ...next.config, reactCompiler: next.config.reactCompiler ?? reactCompiler }
      : { reactCompiler, ...(await bundlerSettings(project, notes)) };
  }
  const env = { command: "build", mode: "production" } as const;
  const loaded = await withoutExit(vite.loadConfigFromFile(env, project.viteConfig, project.root, "silent"));
  const { root, plugins = [], server: _server, ...config } = loaded?.config ?? {};
  const flat = (await Promise.all(plugins.flat(Infinity as 1))).flat(Infinity as 1) as (Plugin | false | null)[];
  // Nothing is written, and what a plugin does with written files, like adding up their size, crashes.
  for (const plugin of flat) if (plugin) plugin.closeBundle = undefined;
  return {
    ...config,
    ...(root && { root: path.resolve(project.root, root) }),
    plugins: flat.filter((plugin): plugin is Plugin => !!plugin && !FOREIGN_PLUGINS.test(plugin.name)),
  };
}

const manifestOf = ({ root }: Project) => (existsSync(path.join(root, "package.json")) ? readPackage(root) : {});

/** The one in the project's folder, else the one its scripts name. */
function bundlerConfig(project: Project): string | undefined {
  const { scripts = {} } = manifestOf(project);
  const commands = [scripts.build, ...Object.values(scripts)].join("\n");
  return (
    globSync("{next,craco,webpack,rspack,rsbuild}.config.{js,cjs,mjs,ts,mts}", { cwd: project.root })[0] ??
    /\b(?:webpack|rspack|rsbuild)\b.*?--config[= ](\S+)/.exec(commands)?.[1]
  );
}

async function bundlerSettings(project: Project, notes: string[]): Promise<OwnConfig> {
  const { root } = project;
  const file = bundlerConfig(project);
  const given = file && (await importFile(path.join(root, file)));
  const called = typeof given === "function" ? await given({ production: true }, { mode: "production" }) : given;
  const { module, plugins = [], resolve, source, tools, webpack } = [called].flat()[0] || {};
  const defined = flatten({ ...source?.define, ...Object.assign({}, ...plugins.map(definitionsOf)) });
  // Vite takes no other expressions.
  const isPlain = ([name, code]: string[]) =>
    /^[\w$.]+$/.test(name!) && /^([\w$.]+|"([^"\\]|\\.)*"|[[{][^]*)$/.test(code!);
  const others = defined.filter((one) => !isPlain(one)).map(([name]) => name);
  const leftOut = [
    ...otherLoaders(module?.rules),
    ...Object.keys(tools ?? {}).map((name) => `tools.${name}`),
    ...others,
  ];
  if (leftOut.length) notes.push(`Built without ${leftOut.join(", ")} of ${file}.`);
  const folders = [resolve?.modules ?? []].flat().filter((name) => !name.includes("node_modules"));
  const inFolders = folders.flatMap((folder) =>
    globSync("*", { cwd: path.resolve(root, folder) })
      .map((entry) => path.parse(entry).name)
      .filter((name) => !packageDirectory(name, root))
      .map((name) => [name, path.resolve(root, folder, name)]),
  );
  // Parcel reads them from package.json, and Craco has webpack's in a field of their own.
  const alias = { ...manifestOf(project).alias, ...source?.alias, ...webpack?.alias, ...resolve?.alias };
  return {
    resolve: { alias: [...toAliases(alias, root), ...toAliases(Object.fromEntries(inFolders), root)] },
    define: Object.fromEntries(defined.filter((one) => isPlain(one) && one[0] !== "process.env.NODE_ENV")),
  };
}

/** What webpack's or Rspack's DefinePlugin and EnvironmentPlugin put in place of names in the code. */
function definitionsOf(plugin: any): object | undefined {
  if (plugin?.name === "DefinePlugin") return plugin._args[0];
  const { definitions, keys, defaultValues } = plugin ?? {};
  const set = (key: string) => [`process.env.${key}`, JSON.stringify(process.env[key] ?? defaultValues[key])];
  return definitions ?? (defaultValues && Object.fromEntries(keys.map(set)));
}

const flatten = (given: object, prefix = ""): [name: string, code: string][] =>
  Object.entries(given).flatMap(([name, value]) =>
    value && typeof value === "object" ? flatten(value, `${prefix}${name}.`) : [[prefix + name, String(value)]],
  );

async function vuePlugins({ file, project }: BundleInput, own?: Plugin[]): Promise<Plugin[]> {
  if (project.framework !== "vue") return [];
  // Projects on webpack, Rspack or the Vue CLI do not have it, and Nuxt has it several packages deep.
  const plugins = own ? [] : [(await import(new URL("./vendor/plugin-vue.js", import.meta.url).href)).default()];
  if (!/\.[jt]sx$/.test(file) || own?.some(({ name }) => name === "vite:vue-jsx")) return plugins;
  const name = "@vitejs/plugin-vue-jsx";
  const vueJsx = await importPackage(name, project.root);
  if (!vueJsx)
    throw new UserError(
      `${name} is not installed; Vue needs it to compile ${path.basename(file)}.`,
      installing(name, project),
    );
  return [...plugins, vueJsx()];
}

/** A Vite project has it among its own plugins. */
async function reactCompiler(project: Project, notes: string[], on?: boolean | object): Promise<Plugin | undefined> {
  if (!on) return;
  const [compiler, next = ""] = ["babel-plugin-react-compiler", "next"].map((name) =>
    packageDirectory(name, project.root),
  );
  const inNext = path.join(next, "dist/compiled/babel/core.js");
  const babel =
    (await importPackage("@babel/core", project.root)) ?? (existsSync(inNext) && (await importFile(inNext)));
  if (!compiler || !babel)
    return void notes.push(
      "Built without the React Compiler, because babel-plugin-react-compiler or @babel/core is not installed: your app may re-render less than this.",
    );
  const options = typeof on === "object" ? on : {};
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

function harnessPlugin(input: BundleInput, styles: Import[], reachable: Reachable, notes: string[]): Plugin {
  const { file, project, overlay, frame } = input;
  const shells = new Map([...(input.shell ?? [])].map(([from, source]) => [shellId(from), source]));
  if (frame) shells.set(frame.id, frame.source);
  const showsPages = /router-?view/i.test(overlay?.get(file) ?? readFileSync(file, "utf8"));
  return {
    name: "120fps",
    enforce: "pre",
    async resolveId(id, importer, options) {
      const find = (target: string, kind?: string) =>
        this.resolve(target, importer, { kind } as object).catch(() => null);
      if (id === ENTRY || shells.has(id)) return id;
      if (id.startsWith(STYLE)) {
        const style = styles[Number(id.slice(STYLE.length))]!;
        const found = await this.resolve(style.specifier, style.importer);
        const file = pathOf(found?.id ?? "");
        // An alias becomes a path, file or not, and keeps the name. A plugin that makes a sheet up changes it.
        const isMadeUp = path.basename(file) !== path.basename(style.specifier);
        if (found && (isMadeUp || existsSync(file) || !posix(file).startsWith(posix(project.workspace)))) return found;
        notes.push(`Measured without ${style.specifier}, which does not resolve. Is it built?`);
        return "\0empty:120fps";
      }
      if (importer === ENTRY) {
        if (path.isAbsolute(id)) return id;
        const [renderer, react] = ["react-dom", "react"].map((name) => versionOf(name, project.root));
        if (/^react-dom\b/.test(id) && renderer && react && renderer !== react) return fromWorkspace(id, project);
        const found = await this.resolve(id, file);
        // The project's alias for a package has been applied once already and may match its own result.
        const isFile = found && path.isAbsolute(found.id);
        return (isFile ? found : await this.resolve(id, importer)) ?? fromWorkspace(id, project);
      }
      if (id.startsWith(".prisma/") && !(await find(id)))
        throw new UserError("Prisma's client is not generated. Run npx prisma generate, then measure again.");
      if (!importer) return null;
      if (id === "react-native")
        throw new NothingToMeasure(
          `${posix(path.relative(project.root, importer))} uses React Native, and without react-native-web that runs in no browser.`,
        );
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
      return (overlay && deletedFile(id, importer, overlay)) ?? (isBare ? sourceOf(id, from) : undefined);
    },
    load(id) {
      if (id === ENTRY) return entrySource(input, styles.length);
      if (id === "\0empty:120fps") return "";
      // Usually an optional package, required inside a try.
      if (id.startsWith("\0missing:")) return `throw new Error("Cannot find module '${id.slice(9)}'");`;
      const shell = shells.get(id);
      if (shell) return { code: shell, ...(/\.js\?/.test(id) && { moduleType: "jsx" }) };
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
    transform: (code) =>
      !showsPages && ROUTE_TABLE.test(code)
        ? { code: code.replace(ROUTE_PAGE, "async () => ({ render: () => null })"), map: null }
        : null,
  };
}

const jsonAsCode: Plugin = {
  name: "120fps:json-as-code",
  enforce: "pre",
  transform(code, id) {
    if (!/\.json$/.test(pathOf(id))) return;
    // A plugin that turns JSON into code leaves the name, and Vite would read the code as JSON again.
    if (/^\s*(export|import|const|var|let)\b/m.test(code)) return { code, map: null, moduleType: "js" };
    try {
      if (id.endsWith(".json")) JSON.parse(code.replace(/^\uFEFF/, ""));
    } catch (error) {
      // Vite's own message names no file.
      const { message } = error as Error;
      const line = Number(/\(line (\d+)/.exec(message)?.[1] ?? 1);
      throw new UserError(`${path.basename(id)} is not valid JSON: ${message}`, {
        at: { file: path.normalize(id), line },
      });
    }
  },
};

/** What the project's own files ask for in vain. The build goes on without, and the page fails once it needs it. */
function missingPart({ message, id = "" }: Rollup.RollupLog, project: Project): string[] {
  const [, name, file = id] = /"(.+?)" has been shimmed in module "(.+?)"/.exec(message) ?? [];
  const shown = posix(path.relative(project.root, file));
  const source = /(^|\/)(\.|node_modules)/.test(shown) ? undefined : contentOf(path.resolve(file));
  // Made up by a plugin, or a type, which is missing in the code as well when it is exported further.
  if (!source || new RegExp(`\\b(type|interface) ${name}\\b`).test(source)) return [];
  if (name) return [`${shown} exports no "${name}", so what imports that gets undefined.`];
  const [, specifier] = /UNRESOLVED_IMPORT[^]*\bimport\(["'](.+?)["']/.exec(message) ?? [];
  if (!specifier) return [];
  const { at, fix = "" } = unresolvedImport(specifier, [file], project).details;
  return [`${shown}:${at?.line} loads "${specifier}", which does not resolve. ${fix}`];
}

/** A file that no plugin turned into code would be read as JavaScript, and import as nothing. */
function refuseUnread(code: string, id: string): void {
  if (/\.(ya?ml|toml|graphql|gql|mdx?|csv|xml)$/.test(pathOf(id)) && !/\bexport[\s{*]|\bmodule\.exports\b/.test(code))
    throw new UserError(`No plugin of this build reads ${pathOf(id)}. Add one to vite.config, or use .json or .ts.`);
}

/** Build output of the repository itself brings its source map, so that findings name the source. */
function withSourceMap(id: string, { workspace }: Project) {
  if (!/\.[mc]?jsx?$/.test(id) || id.includes("node_modules") || !posix(id).startsWith(posix(workspace))) return;
  const code = contentOf(id) ?? "";
  const [, inline, file = ""] = code.match(/\/\/# sourceMappingURL=(?:data:.*?base64,(.+)|(\S+))\s*$/) ?? [];
  try {
    const map = inline ? Buffer.from(inline, "base64") : file && readFileSync(path.resolve(path.dirname(id), file));
    return map ? { code, map: JSON.parse(String(map)) } : undefined;
  } catch {
    // Not there, half written, or a pointer to where Git keeps the real one.
  }
}

/** The old version may import a file that is gone by now. An alias has been replaced by its path here. */
function deletedFile(id: string, importer: string, overlay: Overlay): string | undefined {
  const targets =
    id.startsWith(".") || path.isAbsolute(id) ? [path.resolve(path.dirname(importer), id)] : mappedPaths(id, importer);
  const file = targets.flatMap(modulesAt).find((name) => !existsSync(name) && typeof overlay.get(name) === "string");
  return file && posix(file);
}

const versionOf = (name: string, from: string) => {
  const directory = packageDirectory(name, from);
  return directory && readPackage(directory).version;
};

/** React for a package that only lists it as a peer: a copy the workspace installed, for react-dom one that fits its React. */
function fromWorkspace(id: string, { root, workspace }: Project): string | null {
  const [name = ""] = id.split("/");
  const copies = globSync(`{,*/*/}node_modules/{,.pnpm/${name}@*/node_modules/}${name}`, { cwd: workspace });
  const from = copies.map((copy) => path.join(workspace, copy, "../.."));
  const wanted = versionOf("react", root);
  const directory = packageDirectory(name, from.find((copy) => versionOf(name, copy) === wanted) ?? from[0] ?? root);
  return directory ? path.join(directory, `${id.slice(name.length + 1) || "index"}.js`) : null;
}

/** A workspace sibling whose declared entry is not built yet: use its sources. */
function sourceOf(id: string, importer: string): string | undefined {
  const packageName = packageNameOf(id);
  const subpath = id.slice(packageName.length + 1);
  const directory = packageDirectory(packageName, path.dirname(importer));
  // The tsconfig.base.json of Nx, for a library without one of its own.
  if (!directory) return firstExisting("", mappedPaths(id, importer).flatMap(modulesAt), isFile);
  const { source, module, main, types } = readPackage(directory);
  // What a build would write, like dist/index.mjs, has its source under src.
  const built = `src/${subpath.replace(/^(dist|build|lib)\//, "").replace(/\.[mc]?js$/, "")}`;
  const stems = subpath
    ? [built, built.replace(/css$/, "scss"), subpath]
    : [source, module, main, types, "src/index"].filter(Boolean).flatMap((entry: string) => {
        const stem = entry.replace(/^\.\//, "").replace(/(\.d)?\.\w+$/, "");
        return [stem, ...["src", "source"].map((folder) => stem.replace(/^[^/]+/, folder))];
      });
  return firstExisting(directory, stems.flatMap(modulesAt), isFile);
}

function entrySource(input: BundleInput, styleCount: number): string {
  const { file, project, exportName, setup, stories, sidecar, libraries, frame } = input;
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
    // What a layout imports may be part of this file, so it is not awaited, and what it throws is not the component's fault.
    frame?.without
      ? `import("${frame.id}").catch(() => __fps.notes.push(${JSON.stringify(frame.without)})).then(() => (__fps.ready = true));`
      : `${frame ? `import "${frame.id}";` : ""} __fps.ready = true;`,
  ].join("\n");
}

function assemble(
  output: Rollup.RollupOutput["output"],
  { file, project, overlay }: BundleInput,
  reachable: Reachable,
  notes: string[],
  publicDir: string,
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
  const isOwn = (id: string) => path.isAbsolute(id) && !packageOf(id);
  return {
    assets,
    publicDir,
    packages,
    notes,
    serverFile: [...reachable].find(([id]) => id.includes("__vite-browser-external"))?.[1].importer,
    html: `<!doctype html><html><head><meta charset="utf-8"><style>:where(html,body,#root){height:100%}</style>${sheets.join("")}</head><body><div id="root"></div><script type="module" src="/entry.js"></script></body></html>`,
    framework: project.framework,
    // The script, template and styles of a .vue file are modules of their own.
    files: [...new Set([...reachable.keys()].filter(isOwn).map((id) => path.normalize(pathOf(id))))],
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

/** The first line of the file that has one of these texts, or 0. */
const lineOf = (file: string, texts: string[]) =>
  (contentOf(pathOf(file)) ?? "").split("\n").findIndex((line) => texts.some((text) => line.includes(text))) + 1;

function failOnMissingSheet(logged: string, project: Project): void {
  const [, specifier, directory] = plainText(logged).match(/resolve `@import "(.+)"` from (.+)/) ?? [];
  if (!specifier || !directory) return;
  const sheets = filesIn(directory, "*.{css,s[ac]ss,less,vue}");
  const error = unresolvedImport(specifier, sheets, project);
  const importer = path.relative(project.root, error.details.at?.file ?? directory);
  throw Object.assign(error, { message: `${posix(importer)}: ${error.message}` });
}

function unresolvedImport(specifier: string, importers: string[], project: Project): UserError {
  const quoted = [`"${specifier}"`, `'${specifier}'`];
  const file = importers.map(pathOf).find((id) => path.isAbsolute(id) && lineOf(id, quoted));
  const at = file && { file, line: lineOf(file, quoted) };
  const question = at ? ". Is it installed, generated or built?" : " from this package. Is it installed?";
  const [mapped] = file && specifier[0] !== "." ? mappedPaths(specifier, file) : [];
  // With nothing but a baseUrl, every package counts as mapped onto its own name.
  const isMapped = mapped && !posix(mapped).endsWith(`/${specifier}`);
  return new UserError(`"${specifier}" does not resolve${question}`, {
    ...(at && { at }),
    ...installing(specifier, project, file && path.dirname(file)),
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
  // The importer is a copy of the config that Vite deletes, under another name in every run.
  return reason
    .replace(/^((\w*Error: )|\[[^\]]+\]\s*)+/, "")
    .replace(/ imported from .*\.timestamp-.*$/, "")
    .replaceAll(root + path.sep, "")
    .replaceAll(`${posix(root)}/`, "");
}

/** Rollup and Rolldown errors, reduced to what the reader can act on. */
interface BuildError extends Error {
  id?: string;
  loc?: { line: number };
}

function explain(error: unknown, input: BundleInput): UserError {
  const { project } = input;
  // Rolldown hands on what a plugin threw in a list of its own.
  const errors = [error, ...((error as { errors?: unknown[] }).errors ?? [])] as BuildError[];
  const thrown = errors.find((candidate): candidate is UserError => candidate instanceof UserError);
  // Rollup puts the plugin in front of the message and the file below it.
  if (thrown) return Object.assign(thrown, { message: reasonOf(thrown, project) });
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
  const [, command, written = ""] = text.match(/Command failed: (.+)([^]*?)(?=\n +at |$)/) ?? [];
  if (command) {
    // The reason comes last; cmd.exe needs two lines for it.
    const reason = written.trim().split(/\s*\n/).slice(-2).join(" ");
    const message = `A command that your build runs failed: ${command}${reason && `. ${reason}`}`;
    return new UserError(message, { kind: "setup", fix: `Run it in your project folder to see more: ${command}` });
  }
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
  const [, ...named] = reason.match(/(?:^|\s)[`'"]([^`'"]+)[`'"]/) ?? [];
  // Escaped like this, it is a module of ours or of a plugin.
  const at =
    file && !file.startsWith("\\0")
      ? { file: path.resolve(project.root, pathOf(file)), line: Number(line) }
      : sheet && { file: path.resolve(pathOf(sheet)), line: lineOf(sheet, named) || 1 };
  return new UserError(`Build failed: ${reason}`, {
    ...(at && { at }),
    ...(sheet && { fix: "Correct the stylesheet, then measure again." }),
  });
}
