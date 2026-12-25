import { existsSync, globSync, lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts = require("typescript");
import { argument, COMMAND, managerOf } from "./env.js";
import { NothingToMeasure, UserError } from "./types.js";

export interface Project {
  /** The nearest directory with a package.json or a config of its own. */
  root: string;
  /** Where index.html lies: Vite's `root`, which bundle() sets once it has loaded the config. */
  appRoot: string;
  /** Topmost package.json that still belongs to the same repository. */
  workspace: string;
  dependencies: Record<string, string>;
  framework: "react" | "vue";
  /** Runs on Preact, which stands in for React. */
  isPreact: boolean;
  viteConfig?: string;
}

export interface Import {
  specifier: string;
  importer: string;
}

/** What a component can be written for, by package; one app can mix them. */
const LIBRARIES: Record<string, string> = {
  react: "React",
  vue: "Vue",
  nuxt: "Vue",
  preact: "Preact",
  "solid-js": "Solid",
  svelte: "Svelte",
  "@angular/core": "Angular",
  lit: "Lit",
};
const SCRIPT = ["tsx", "ts", "jsx", "js", "mts", "mjs"];
const MODULE = [...SCRIPT, "vue"];
const VITE_CONFIGS = ["js", "mjs", "ts", "cjs", "mts", "cts"].map((ext) => `vite.config.${ext}`);
export const NEXT_CONFIGS = ["js", "mjs", "ts", "mts"].map((ext) => `next.config.${ext}`);

export const posix = (file: string) => file.replaceAll("\\", "/");

/** What the first group of `pattern` finds in `text`, each time. */
export const captured = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1]!);

export function firstExisting(directory: string, names: string[]): string | undefined {
  return names.map((name) => path.join(directory, name)).find((file) => existsSync(file));
}

function ancestors(directory: string): string[] {
  const parent = path.dirname(directory);
  return parent === directory ? [directory] : [directory, ...ancestors(parent)];
}

const foldersUpTo = (top: string, from: string) =>
  ancestors(from).filter((directory) => !path.relative(top, directory).startsWith(".."));

/** The first of these names in `from` or above it, up to the workspace root. */
export function nearest(from: string, names: string[], { workspace }: Pick<Project, "workspace">): string | undefined {
  return foldersUpTo(workspace, from)
    .map((directory) => firstExisting(directory, names))
    .find(Boolean);
}

export function readPackage(directory: string): Record<string, any> {
  const file = path.join(directory, "package.json");
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new UserError(`${file} cannot be read: ${(error as Error).message}`);
  }
}

export function findProject(file: string): Project {
  const directories = ancestors(path.dirname(file));
  const repository = directories.findIndex((directory) => existsSync(path.join(directory, ".git")));
  const packages = directories
    .slice(0, repository < 0 ? undefined : repository + 1)
    .filter((directory) => existsSync(path.join(directory, "package.json")));
  if (!packages[0]) throw new UserError(`No package.json above ${file}. Run this on a component inside a project.`);
  const manifest = readPackage(packages[0]);
  const workspace = packages.at(-1)!;
  const dependencies = { ...manifest.peerDependencies, ...manifest.devDependencies, ...manifest.dependencies };
  // An Nx app has a config, but shares the package.json at the top.
  const root = path.dirname(
    nearest(path.dirname(file), ["package.json", ...VITE_CONFIGS, ...NEXT_CONFIGS], { workspace })!,
  );
  const library = libraryOf(file, dependencies);
  if (!/^(React|Preact|Vue)$/.test(library))
    throw new NothingToMeasure(
      `${path.basename(file)} is a ${library} component. 120fps measures React, Preact and Vue components.`,
    );
  const vue = library === "Vue" && packageDirectory("vue", root);
  const version = vue ? readPackage(vue).version : (dependencies.vue ?? "");
  if (/^\D*2\./.test(version)) throw new UserError(`This project has Vue ${version}. 120fps needs Vue 3.`);
  return {
    root,
    appRoot: root,
    workspace,
    dependencies,
    framework: library === "Vue" ? "vue" : "react",
    isPreact: library === "Preact",
    viteConfig: firstExisting(root, VITE_CONFIGS),
  };
}

export function checkInstalled(project: Project): void {
  const name = project.isPreact ? "preact" : project.framework;
  if (packageDirectory(name, project.root)) return;
  if (firstExisting(project.workspace, [".pnp.cjs"]))
    throw new UserError("120fps needs a node_modules folder, but this project uses Yarn Plug'n'Play.", {
      kind: "setup",
      fix: "Put nodeLinker: node-modules into .yarnrc.yml and run: yarn install",
    });
  throw new UserError(`${name} is not installed in this project.`, { kind: "setup", ...installing(name, project) });
}

/** How to get a missing package. What package.json does not list may just as well be an alias. */
export function installing(specifier: string, project: Project, importer = project.root): { fix?: string } {
  const { dependencies, workspace, root } = project;
  const [name] = /^(@[^/]+\/)?[^/]+/.exec(specifier) ?? [];
  const manager = managerOf(workspace) ?? "npm";
  // A package of the workspace has to write its own files first.
  const manifest =
    specifier[0] === "."
      ? nearest(importer, ["package.json"], project)
      : name && path.join(packageDirectory(name, root) ?? root, "package.json");
  const directory = manifest && path.dirname(manifest);
  if (directory && path.relative(directory, root).startsWith("..") && !directory.includes("node_modules")) {
    const { scripts = {} } = readPackage(directory);
    const script =
      ["build", "generate", "ready", "prepare"].find((one) => one in scripts) ??
      Object.keys(scripts).find((one) => one.startsWith("build:"));
    const folder = posix(path.relative(workspace, directory));
    if (script) return { fix: `Build that package first, in ${folder}: ${manager} run ${script}` };
  }
  const links = name ? [root, workspace].map((folder) => path.join(folder, "node_modules", name)) : [];
  const [gone] = links
    .filter((link) => lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() && !existsSync(link))
    .map((link) => posix(path.relative(workspace, path.resolve(path.dirname(link), readlinkSync(link)))))
    // Below node_modules it is one of pnpm's own links.
    .filter((target) => !target.includes("node_modules"));
  if (gone) return { fix: `${name} is a package of this workspace, but ${gone} is gone. Restore it.` };
  if (name && name in dependencies) return { fix: `Run: ${manager} install` };
  // Anything else, like `@/x` or `virtual:x`, is no package's name.
  return /^(@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*$/.test(name ?? "") ? { fix: `Run: ${manager} add ${name}` } : {};
}

function libraryOf(file: string, dependencies: Project["dependencies"]): string {
  const [, own] = file.match(/\.(vue|svelte|astro)$/) ?? [];
  if (own) return own[0]!.toUpperCase() + own.slice(1);
  const source = existsSync(file) ? readFileSync(file, "utf8") : "";
  const [, imported] =
    source.match(/(?:\bfrom\s+["']|@jsxImportSource\s+)(react|vue|preact|solid-js|lit)(?![\w-])/) ?? [];
  // Through an alias, React's imports lead to Preact.
  if (imported === "react" && "preact" in dependencies && !("react" in dependencies)) return "Preact";
  return LIBRARIES[imported ?? Object.keys(LIBRARIES).find((name) => name in dependencies) ?? "react"]!;
}

/** Works for packages whose `exports` hide package.json, and for those pnpm keeps out of node_modules. */
export function packageDirectory(name: string, from: string): string | undefined {
  const found = ancestors(from)
    .flatMap((directory) =>
      ["", ".pnpm/node_modules"].map((hidden) => path.join(directory, "node_modules", hidden, name)),
    )
    .find((directory) => existsSync(path.join(directory, "package.json")));
  return found && realpathSync(found);
}

export function packageEntry(directory: string): string {
  const { exports } = readPackage(directory);
  if (!exports) return createRequire(import.meta.url).resolve(directory);
  let entry = exports["."] ?? exports;
  while (typeof entry === "object") entry = entry.import ?? entry.node ?? entry.default ?? entry.require;
  return path.join(directory, entry);
}

/** The default export of a module, else all it exports. */
export async function importFile(file: string): Promise<any> {
  const module = await import(pathToFileURL(file).href);
  return module.default ?? module;
}

export async function importPackage(name: string, from: string): Promise<any> {
  const directory = packageDirectory(name, from);
  return directory && importFile(packageEntry(directory));
}

/** The provider wrapper for this component: the nearest `120fps.setup.*` up to the workspace root. */
export function findSetup(file: string, project: Project): string | undefined {
  return nearest(
    path.dirname(file),
    MODULE.map((ext) => `120fps.setup.${ext}`),
    project,
  );
}

/** Where `paths` and `baseUrl` of the nearest tsconfig or jsconfig may point for this specifier. */
export function mappedPaths(specifier: string, importer: string): string[] {
  const file = ["tsconfig.json", "jsconfig.json"]
    .map((name) => ts.findConfigFile(path.dirname(importer), ts.sys.fileExists, name))
    .find(Boolean);
  if (!file) return [];
  const { options } = ts.parseJsonConfigFileContent(
    ts.readConfigFile(file, ts.sys.readFile).config ?? {},
    { ...ts.sys, readDirectory: () => [] },
    path.dirname(file),
  );
  const base = options.baseUrl ?? String(options.pathsBasePath);
  const targets = Object.entries(options.paths ?? {}).flatMap(([pattern, paths]) => {
    const [prefix = "", suffix] = pattern.split("*");
    if (suffix === undefined) return specifier === pattern ? paths : [];
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return [];
    const matched = specifier.slice(prefix.length, specifier.length - suffix.length);
    return paths.map((target) => target.replace("*", matched));
  });
  return [...targets, ...(options.baseUrl ? [specifier] : [])].map((target) => path.resolve(base, target));
}

/** `Table.tsx` → `Table`; its other exports go by their own name, so `Table.tsx#Row` has `Row.stories.tsx`. */
export function scenesName(file: string, exportName?: string): string {
  const { name } = path.parse(file);
  const plain = (text: string) => text.replace(/[\W_]/g, "").toLowerCase();
  return exportName && plain(exportName) !== plain(name) ? exportName : name;
}

/** `Button.120fps.tsx` or `Button.stories.tsx` beside `Button.tsx`. */
export function findSidecar(file: string, kind: "120fps" | "stories", exportName?: string): string | undefined {
  const name = scenesName(file, exportName);
  const names = MODULE.map((ext) => `${name}.${kind}.${ext}`);
  return firstExisting(path.dirname(file), names);
}

const ANY_SCRIPT = `{${SCRIPT}}`;
const ENTRIES = [
  "src/{main,index,client}",
  "{,src/}app/layout",
  "{,src/}pages/_app",
  "{app,src}/root",
  "src/routes/__root",
  "{resources/js,app,entrypoints/popup}/{app,main}",
  "src/App",
  // Often a server or a library, so only when there is nothing else.
  "{main,index}",
].map((stem) => `${stem}.${ANY_SCRIPT}`);
const PREVIEW = `.storybook/preview.${ANY_SCRIPT}`;
const SHEETS = [
  "{,src/}app/{globals,global}",
  "{,src/}styles/{globals,global,index,main}",
  "{src,app}/{index,global,globals,style,styles,app}",
  "{src,app/assets,resources}/css/{app,main}",
].map((stem) => `${stem}.{css,scss,less}`);

/** The first file for the first of these patterns that has any. */
function firstMatch(directory: string, patterns: string[]): string | undefined {
  const [name] = patterns.flatMap((pattern) => globSync(pattern, { cwd: directory }));
  return name && path.join(directory, name);
}

export const findPage = ({ appRoot }: Project) => firstExisting(appRoot, ["index.html", "public/index.html"]);
export const findPreview = ({ root }: Project) => firstMatch(root, [PREVIEW]);

/** Files that index.html loads itself. */
function fromHtml(project: Project, pattern: RegExp, directories = [""]): string[] {
  const html = findPage(project);
  const names = html ? captured(readFileSync(html, "utf8"), pattern) : [];
  return names.flatMap((name) => {
    const places = directories.map((directory) => path.join(directory, name));
    return firstExisting(project.appRoot, places) ?? [];
  });
}

/** The file the app starts from, or the layout every page goes through. */
export function findEntry(project: Project): string | undefined {
  const { root, appRoot } = project;
  const [script] = fromHtml(project, /<script[^>]+src=["']([^"']+)["']/g);
  // A layout below a route group or a locale takes the place of the root layout.
  const [nested] = globSync("{,src/}app/{[[]*,(*}/layout.{tsx,jsx,js}", { cwd: root });
  return (
    script ??
    firstMatch(appRoot, ENTRIES) ??
    (nested ? path.join(root, nested) : firstMatch(root, [...ENTRIES, "{,app/}app.vue", PREVIEW]))
  );
}

/** What the app loads globally and no component imports by itself: stylesheets and translations. */
export function findGlobalImports(project: Project, file: string): Import[] {
  const { root, appRoot } = project;
  const entry = findEntry(project);
  // In Next.js all layouts from the root down to the page load theirs, the outer ones first.
  const around = /[\\/]layout\.\w+$/.test(entry ?? "") ? foldersUpTo(root, path.dirname(file)).reverse() : [];
  const layouts = around.flatMap((folder) => firstMatch(folder, [`layout.${ANY_SCRIPT}`]) ?? []);
  const shell = layouts.length ? layouts : [entry ?? []].flat();
  // Umi loads it by itself.
  const setup = globSync("src/global.{ts,js}{x,}", { cwd: root }).map((name) => path.join(root, name));
  const files = new Set(
    [shell.flatMap((one) => [one, ...localImports(one, project)]), findPreview(project) ?? [], setup].flat(),
  );
  const nuxt = firstExisting(root, ["nuxt.config.ts", "nuxt.config.js"]);
  const [, css = ""] = (nuxt && readFileSync(nuxt, "utf8").match(/\bcss:\s*\[([^\]]*)\]/)) || [];
  const loaded = [...files].flatMap(globalImports);
  // The layout and Storybook often load the same one, which resolves only from the layout.
  const isFirst = ({ specifier }: Import, index: number) =>
    specifier[0] === "." || loaded.findIndex((other) => other.specifier === specifier) === index;
  const asImport = (file: string) => ({ specifier: posix(file), importer: file });
  const found = [
    ...fromHtml(project, /<link[^>]+href=["']([^"']+\.(?:css|scss|sass|less))["']/g, ["", "public"]).map(asImport),
    ...captured(css, /["']([^"'\s,]+)["']/g).map((specifier) => ({ specifier, importer: nuxt! })),
    ...loaded.filter(isFirst),
  ];
  const sheet = firstMatch(appRoot, SHEETS) ?? firstMatch(root, SHEETS);
  return !sheet || (found.length && !setup.length) ? found : [...found, asImport(sheet)];
}

function globalImports(importer: string): Import[] {
  const source = readFileSync(importer, "utf8");
  const specifiers = [...source.matchAll(/^\s*import\s+([\w$]+\s+from\s+)?["']([^"'?]+)(?:\?url)?["']/gm)].flatMap(
    ([, binding, specifier]) => {
      const isStyle =
        /\.(css|scss|sass|less|styl)$|^@fontsource|\/css$/.test(specifier!) && !specifier!.includes(".module.");
      // A component called locale-switcher is not a translation.
      const isTranslation = binding ? /(^|\/)(i18n\/.*|(i18n|locales?|intl)(\.\w+)?)$/ : /\/(i18n|locales?|intl)/;
      return isStyle || isTranslation.test(specifier!) ? [specifier!] : [];
    },
  );
  const blocks = importer.endsWith(".vue") ? captured(source, /<style([^>]*)>/g) : [];
  const styles = blocks.flatMap((attributes, index) => {
    if (/\b(scoped|module)\b/.test(attributes)) return [];
    const [, file] = attributes.match(/src=["']([^"']+)/) ?? [];
    const [, lang = "css"] = attributes.match(/lang=["'](\w+)/) ?? [];
    return file ?? `${posix(importer)}?vue&type=style&index=${index}&lang.${lang}`;
  });
  return [...specifiers, ...styles].map((specifier) => ({ specifier, importer }));
}

/** What to measure in place of a component that only runs on the server. */
export function measureInstead(file: string, project = findProject(file)): string {
  const files = new Set([file]);
  // A Set is walked to its end, so this follows what the imports import.
  for (const one of files) for (const next of localImports(one, project)) files.add(next);
  const isClient = (one: string) => /^\s*["']use client["']/m.test(readFileSync(one, "utf8"));
  const client = [...files].find(isClient);
  if (client) return `Measure a client component it renders: ${COMMAND} ${argument(client)}`;
  return "next" in project.dependencies
    ? "It renders no client component of your own, so there is nothing to measure here."
    : "Measure the client components it renders.";
}

export function localImports(entry: string, { appRoot }: Project): string[] {
  return captured(readFileSync(entry, "utf8"), /from\s+["']([^"']+)["']/g).flatMap((specifier) => {
    const roots = specifier.startsWith(".") ? [] : ["src", "app", ""].map((folder) => path.join(appRoot, folder));
    const relative = specifier.replace(/^[@~]\//, "");
    const names = ["", ...SCRIPT.flatMap((ext) => [`.${ext}`, `/index.${ext}`])]
      .map((ext) => relative + ext)
      .filter((name) => /\.\w+$/.test(name));
    return [path.dirname(entry), ...roots].map((base) => firstExisting(base, names)).find(Boolean) ?? [];
  });
}
