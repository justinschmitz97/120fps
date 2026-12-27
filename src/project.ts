import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { ancestors, firstExisting, MODULE, nearest } from "./files.js";
import { packageDirectory, readPackage } from "./packages.js";
import { NothingToMeasure, UserError, type Project } from "./types.js";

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

const VITE_CONFIGS = ["js", "mjs", "ts", "cjs", "mts", "cts"].map((ext) => `vite.config.${ext}`);
export const NEXT_CONFIGS = ["js", "mjs", "ts", "mts"].map((ext) => `next.config.${ext}`);

export function findProject(file: string): Project {
  const directories = ancestors(path.dirname(file));
  const repository = directories.findIndex((directory) => existsSync(path.join(directory, ".git")));
  const packages = directories
    .slice(0, repository < 0 ? undefined : repository + 1)
    .filter((directory) => existsSync(path.join(directory, "package.json")));
  const [nearestPackage, workspace = nearestPackage] = [packages[0], packages.at(-1)];
  if (!nearestPackage || !workspace)
    throw new UserError(`No package.json above ${file}. Run this on a component inside a project.`);
  const manifest = readPackage(nearestPackage);
  const dependencies = { ...manifest.peerDependencies, ...manifest.devDependencies, ...manifest.dependencies };
  // An Nx app has a config, but shares the package.json at the top.
  const marks = ["package.json", ...VITE_CONFIGS, ...NEXT_CONFIGS];
  const root = path.dirname(nearest(path.dirname(file), marks, { workspace }) ?? path.join(workspace, "package.json"));
  const library = libraryOf(file, dependencies);
  if (!/^(React|Preact|Vue)$/.test(library))
    throw new NothingToMeasure(
      `${path.basename(file)} is written for ${library}. 120fps measures React, Preact and Vue components.`,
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

function libraryOf(file: string, dependencies: Project["dependencies"]): string {
  const [, own] = file.match(/\.(vue|svelte|astro)$/) ?? [];
  if (own) return own.replace(/^./, (letter) => letter.toUpperCase());
  const source = existsSync(file) ? readFileSync(file, "utf8") : "";
  const [, imported] =
    source.match(/(?:\bfrom\s+["']|@jsxImportSource\s+)(react|vue|preact|solid-js|lit)(?![\w-])/) ?? [];
  // Through an alias, React's imports lead to Preact.
  if (imported === "react" && "preact" in dependencies && !("react" in dependencies)) return "Preact";
  return LIBRARIES[imported ?? Object.keys(LIBRARIES).find((name) => name in dependencies) ?? ""] ?? "React";
}

/** The one to write in such a project; a plain `install` of Vue needs no JSX. */
export const setupName = ({ framework }: { framework: string }) => `120fps.setup.${framework === "vue" ? "ts" : "tsx"}`;

export const setupPlace = (project: { framework: string }) => `${setupName(project)} next to your package.json`;
export const elsewhere = (project: Project) => `Set that up in ${setupPlace(project)}.`;

/** The provider wrapper for this component: the nearest `120fps.setup.*` up to the workspace root. */
export function findSetup(file: string, project: Project): string | undefined {
  const names = MODULE.map((ext) => `120fps.setup.${ext}`);
  return nearest(path.dirname(file), names, project);
}

export const nuxtConfig = (root: string) => firstExisting(root, ["nuxt.config.ts", "nuxt.config.js"]);

/** Without listing the files it includes, which takes half a second for a whole project. */
export const parseTsconfig = (file: string, config = ts.readConfigFile(file, ts.sys.readFile).config ?? {}) =>
  ts.parseJsonConfigFileContent(config, { ...ts.sys, readDirectory: () => [] }, path.dirname(file));

/** Where `paths` and `baseUrl` of the nearest tsconfig or jsconfig may point for this specifier. */
export function mappedPaths(specifier: string, importer: string): string[] {
  const file = ["tsconfig.json", "jsconfig.json", "tsconfig.base.json"]
    .map((name) => ts.findConfigFile(path.dirname(importer), ts.sys.fileExists, name))
    .find(Boolean);
  if (!file) return [];
  const { options } = parseTsconfig(file);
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
export function sidecarStem(file: string, exportName?: string): string {
  const { name } = path.parse(file);
  const plain = (text: string) => text.replace(/[\W_]/g, "").toLowerCase();
  return exportName && exportName !== "default" && plain(exportName) !== plain(name) ? exportName : name;
}

/** `Button.120fps.tsx` or `Button.stories.tsx` beside `Button.tsx`. */
export function findSidecar(file: string, kind: "120fps" | "stories", exportName?: string): string | undefined {
  const names = MODULE.map((ext) => `${sidecarStem(file, exportName)}.${kind}.${ext}`);
  return firstExisting(path.dirname(file), names);
}
