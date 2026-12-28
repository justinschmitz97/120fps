import path from "node:path";
import type { InlineConfig, Plugin, Rollup } from "vite";
import { explain, failOnMissingSheet, plainText, reasonOf } from "./build-error.js";
import { findDocumentAttributes } from "./document.js";
import { environment } from "./env.js";
import { contentOf, onlyFor, OWN, packageOf, pathOf, posix } from "./files.js";
import { FRAMEWORKS } from "./frameworks/index.js";
import { findGlobalImports } from "./global-styles.js";
import { duringBuild, keepFiles, queue } from "./guard.js";
import { ENTRY, harnessPlugin, type Reachable } from "./harness.js";
import { STYLES } from "./import-graph.js";
import { nuxtPlugins } from "./nuxt.js";
import { buildOld, ignoredFiles } from "./old-build.js";
import { asOf, deletedSheets, followFiles, oldWorkerFiles } from "./old-files.js";
import { assemble } from "./output.js";
import { importPackage, packageDirectory, readPackage } from "./packages.js";
import { loadPostcss, nuxtTailwind, tailwindPlugin } from "./postcss.js";
import { noteProgress } from "./progress.js";
import { setupName } from "./project.js";
import { sheetsOnce } from "./sheets.js";
import { shimPlugins, webpackStyleImports } from "./shims.js";
import { whileBuilding } from "./stale.js";
import { unwrittenPlugin } from "./unwritten.js";
import {
  NothingToMeasure,
  UserError,
  type Bundle,
  type BundleInput,
  type Import,
  type Project,
  type Vite,
} from "./types.js";
import { bundlerConfig, lendExports, turnsCompilerOn, userConfig, type OwnConfig } from "./user-config.js";

/** `notes` are filled even when the build fails: what it left out may be the reason. */
export const bundle = (input: BundleInput, notes: string[] = []) =>
  duringBuild(() => build(input, notes)).catch((error) => {
    const failure = explain(error, input);
    if (!(failure instanceof NothingToMeasure)) failure.details.kind ??= "build";
    throw failure;
  });

/** All others may keep what they made of a file by its name, like Vue's: then the old and the new version would mix. */
const KEEPS_NOTHING = /^(vite:react|vite-tsconfig-paths|120fps:react-compiler)/;
const oneByOne = queue();

async function build(given: BundleInput, notes: string[]): Promise<Bundle> {
  const old = given.overlay && followFiles(given.overlay);
  const input = old ? { ...given, overlay: old.overlay } : given;
  const { project, overlay } = input;
  // Before anything of them is read.
  const ignored = overlay && ignoredFiles(project.workspace);
  keepFiles(project.workspace);
  // Vite goes by it, too, and the shell may have another one.
  process.env.NODE_ENV = "production";
  const { vite, isOlder } = await loadVite(project, notes);
  const own = await userConfig(vite, project, notes).catch((error): OwnConfig => {
    const config = path.resolve(project.root, project.viteConfig ?? bundlerConfig(project) ?? "package.json");
    const reactCompiler = turnsCompilerOn(contentOf(config));
    const kept = reactCompiler ? ", but with the React Compiler" : "";
    notes.push(`${path.basename(config)} could not be loaded, built without it${kept}: ${reasonOf(error, project)}`);
    return { reactCompiler };
  });
  project.appRoot = own.root ?? project.appRoot;
  const all = findGlobalImports(project, input.file);
  const styles = input.withoutTexts ? all.filter(isSheet) : all;
  const moduleCss = nuxtTailwind(input);
  if (moduleCss) styles.unshift({ specifier: posix(moduleCss.sheet), importer: moduleCss.sheet });
  noteMissingStyles(input, styles, notes);
  const env = environment(vite, project, own, input.madeUp);
  notes.push(...env.notes);
  const { plugins: inConfig, reactCompiler: _, modules, ...ownConfig } = own;
  const tailwind = tailwindPlugin(input, notes);
  // Its own plugin knows nothing of the old version, and searches the project again for each build.
  const ownPlugins = tailwind ? inConfig?.filter(({ name }) => !name.startsWith("@tailwindcss/vite")) : inConfig;
  const reachable: Reachable = new Map();
  const sheets = new Set<string>();
  const { frame = findDocumentAttributes(project, notes, input.file) } = input;
  const { config: forFramework = {}, plugins } = project.framework;
  const compilers = (await plugins?.(input, own, notes)) ?? [];
  const config: InlineConfig = {
    ...vite.mergeConfig(vite.mergeConfig(defaults(input, env), forFramework), ownConfig),
    ...fixedConfig(project),
    // Before Vite 8, the default import of a CommonJS package was its `default` everywhere.
    legacy: { inconsistentCjsInterop: isOlder },
    customLogger: { ...vite.createLogger("silent"), error: (text) => failOnMissingSheet(text, project) },
    css: {
      ...own.css,
      ...(!own.css?.postcss && { postcss: (await loadPostcss(input)) ?? (await moduleCss?.postcss()) }),
      // A thread of its own would read what is on the disk.
      ...(overlay && { preprocessorMaxWorkers: 0 }),
    },
    ...(overlay && {
      worker: { ...own.worker, plugins: () => [oldWorkerFiles(overlay), own.worker?.plugins?.()] },
    }),
    plugins: [
      unwrittenPlugin(project, notes),
      harnessPlugin({ ...input, frame }, styles, reachable, notes, modules),
      ...shimPlugins(project, notes, input.file),
      ownPlugins,
      tailwind,
      compilers,
      jsonAsCode(),
      !overlay && sheetsOnce,
      {
        name: "120fps:unread-files",
        enforce: "post" as const,
        transform: onlyFor({ id: [OWN, UNREAD] }, refuseUnread(project)),
        // Without what was dropped again, like the CSS module of a component that nothing uses.
        renderChunk(_code, { moduleIds }) {
          for (const id of moduleIds) {
            const { parts = [], imported = [] } = this.getModuleInfo(id)?.meta ?? {};
            for (const file of [id, ...parts, ...imported])
              if (STYLES.test(file) && !packageOf(file)) sheets.add(path.normalize(pathOf(file)));
          }
        },
      },
      "nuxt" in project.dependencies && nuxtPlugins(project),
      old?.plugin,
    ],
  };
  const noted = notes.length;
  const missed = () => old?.missed() ?? [];
  try {
    // Files load side by side, so what is noted about them comes in another order each time.
    const setting = { vite: vite.version, own, styles, env, frame, ignored };
    // Sass goes on with all that is open at once, so one version would read the files of the other.
    const hasSass = ["sass", "sass-embedded"].some((name) => packageDirectory(name, project.root));
    const mayMix = hasSass || [...(ownPlugins ?? []), ...compilers].some(({ name }) => !KEEPS_NOTHING.test(name));
    const bundling = () => runBuild(vite, config, ownPlugins, project, notes);
    const start = () => (overlay ? asOf(overlay, bundling) : bundling());
    const run = () => (mayMix ? oneByOne(start) : start());
    const building = overlay ? buildOld({ ...input, overlay }, setting, reachable, notes, run, missed) : run();
    const output = await building.finally(() => notes.push(...notes.splice(noted).sort()));
    const sources = env.differing.length ? [...reachable.keys()].filter((id) => !packageOf(id)) : [];
    const read = env.differing.filter((name) =>
      sources.some((id) => new RegExp(`\\b${name}\\b`).test(contentOf(pathOf(id)) ?? "")),
    );
    if (read.length)
      notes.push(`.env.development has another value for ${read.join(", ")}: measured as in production.`);
    const publicDir = own.publicDir || ("@docusaurus/core" in project.dependencies ? "static" : "public");
    const folder = path.resolve(project.appRoot, publicDir);
    return { ...assemble(output, input, reachable, notes, folder, missed()), sheets: [...sheets] };
  } catch (error) {
    if (frame?.without) {
      const built = await build({ ...input, frame: null }, notes);
      notes.push(frame.without);
      return built;
    }
    const texts = styles.filter((one) => !isSheet(one)).map(({ specifier }) => specifier);
    if (!texts.length || !/resolve/i.test(plainText(error))) throw error;
    const built = await build({ ...input, withoutTexts: true }, notes);
    notes.push(`Measured without ${texts.join(" and ")} of the app: ${reasonOf(error, project)}`);
    return built;
  }
}

const isSheet = ({ specifier }: Import) => /\b(css|s[ac]ss|less|styl|@?fontsource)\b/.test(specifier);

async function runBuild(vite: Vite, config: InlineConfig, plugins: Plugin[] = [], project: Project, notes: string[]) {
  const run = async () => ([await whileBuilding(() => vite.build(config))].flat() as [Rollup.RollupOutput])[0].output;
  return run().catch((error) => {
    const { plugin, hook } = error.errors?.[0] ?? error;
    const index = plugins.findIndex(({ name }) => name === plugin);
    // One that fails on a file says what is wrong with that file.
    if (hook !== "buildStart" || index < 0) throw error;
    plugins.splice(index, 1);
    notes.push(`Built without ${plugin}, which failed: ${reasonOf(error, project)}`);
    return run().catch((second) => {
      // Probably what the plugin would have generated.
      throw /resolve|could not load/i.test(plainText(second)) ? error : second;
    });
  });
}

async function loadVite(project: Project, notes: string[]) {
  const directory = project.viteConfig && packageDirectory("vite", project.root);
  const major = directory ? Number.parseInt(readPackage(directory).version) : 8;
  // Older ones bundle with Rollup, which takes three times as long. Their plugins run in ours, too.
  const isOlder = major < 8;
  if (isOlder) notes.push(`Built with Vite 8, not with your project's Vite ${major}.`);
  const own = directory && !isOlder && (await importPackage("vite", project.root));
  const vite: Vite = own || (await import("vite"));
  if (directory && isOlder) lendExports(vite, directory);
  return { vite, isOlder };
}

function defaults({ project, development, overlay }: BundleInput, env: ReturnType<typeof environment>): InlineConfig {
  const mode = development ? "development" : "production";
  return {
    root: project.root,
    mode,
    define: {
      ...env.inlined,
      "process.env.NODE_ENV": JSON.stringify(mode),
      // What webpack has in every module.
      "module.hot": "undefined",
      "process.env": JSON.stringify({ ...env.processEnv, NODE_ENV: mode }),
      global: "globalThis",
    },
    resolve: {
      dedupe: ["react-dom", ...FRAMEWORKS.flatMap(({ packages }) => packages)],
      // Packages keep their readable errors behind this condition.
      ...(development && { conditions: ["module", "browser", mode] }),
      // Those of the project and its framework come before these.
      alias: [
        ...(overlay ? deletedSheets(overlay) : []),
        ...(project.viteConfig || "nuxt" in project.dependencies ? [] : [webpackStyleImports]),
      ],
      ...(!project.viteConfig && { tsconfigPaths: true }),
    },
    // Next.js and Babel drop an import of nothing but types, whatever the tsconfig says.
    ...(!project.viteConfig && { oxc: { typescript: { onlyRemoveTypeImports: false } } }),
    envPrefix: env.prefixes,
  };
}

const fixedConfig = (project: Project): InlineConfig => ({
  configFile: false,
  base: "/",
  logLevel: "silent",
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
      ...project.framework.config?.build?.rollupOptions,
      // One icon from a package of thousands loads that icon only.
      experimental: { lazyBarrel: true },
      shimMissingExports: true,
      onwarn() {},
      output: {
        entryFileNames: "entry.js",
        keepNames: true,
        sourcemapExcludeSources: true,
        // Else a version in which only these changed would count as another one.
        comments: { jsdoc: false },
      } as object,
    },
  },
});

function noteMissingStyles({ project, file, setup }: BundleInput, styles: Import[], notes: string[]): void {
  const usesTailwind = Object.keys(project.dependencies).some((name) => /^@?tailwindcss\b/.test(name));
  // A stylesheet behind an alias or an import cannot be read here, so it gets the benefit of the doubt.
  const loadsTailwind = styles.some(({ specifier, importer }) =>
    /tailwind|@import\s+["'](?!https?:)/.test(contentOf(path.resolve(path.dirname(importer), specifier)) ?? "tailwind"),
  );
  const isBare = !styles.length && !setup && project.root !== project.workspace;
  if (usesTailwind && !loadsTailwind)
    notes.push("Found no global stylesheet that loads Tailwind, so its utilities are missing here.");
  else if (isBare && /^(?![^]*(<style|\.(css|s[ac]ss|less)\b))[^]*\bclass(Name)?=/.test(contentOf(file) ?? ""))
    notes.push(`This package loads no global stylesheet. Import the one of your app in ${setupName(project)}.`);
  if ("@nuxt/fonts" in project.dependencies)
    notes.push(
      "Measured without the web fonts that @nuxt/fonts adds, so text has fallback fonts and may wrap differently.",
    );
}

/** A plugin that turns JSON into code leaves the name, and Vite would read the code as JSON again. */
const jsonAsCode = (): Plugin => ({
  name: "120fps:json-as-code",
  enforce: "pre",
  transform: onlyFor({ id: /\.json(\?|$)/ }, (code: string) =>
    /^\s*(export|import|const|var|let)\b/m.test(code) ? { code, map: null, moduleType: "js" as const } : null,
  ),
});

const UNREAD = /\.(ya?ml|toml|graphql|gql|mdx?|csv|xml)(\?|$)/;

/** A file that no plugin turned into code would be read as JavaScript, and import as nothing. */
const refuseUnread = (project: Project) => (code: string, id: string) => {
  noteProgress();
  if (!UNREAD.test(id) || /\bexport[\s{*]|\bmodule\.exports\b/.test(code)) return;
  // Next.js reads no vite.config, and its loaders do not run here.
  const remedy =
    "next" in project.dependencies ? "Measure a component without it" : "Add one to vite.config, or use .json or .ts";
  throw new UserError(`No plugin of this build reads ${pathOf(id)}. ${remedy}.`);
};
