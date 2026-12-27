import path from "node:path";
import ts = require("typescript");
import { moduleEndings } from "./component-files.js";
import { firstExisting, nearest, SCRIPT } from "./files.js";
import { keep } from "./stale.js";
import type { Project } from "./types.js";

export const NEXT_CONFIGS = ["js", "mjs", "ts", "mts"].map((ext) => `next.config.${ext}`);

export const setupName = ({ framework }: Pick<Project, "framework">) => `120fps.setup.${framework.h ? "ts" : "tsx"}`;

export const setupPlace = (project: Pick<Project, "framework">) => `${setupName(project)} next to your package.json`;
export const elsewhere = (project: Project) => `Set that up in ${setupPlace(project)}.`;

/** The provider wrapper for this component: the nearest `120fps.setup.*` up to the workspace root. */
export function findSetup(file: string, project: Project): string | undefined {
  const names = moduleEndings().map((ext) => `120fps.setup.${ext}`);
  return nearest(path.dirname(file), names, project);
}

export const nuxtConfig = (root: string) => firstExisting(root, ["nuxt.config.ts", "nuxt.config.js"]);

export const HOST: ts.ParseConfigHost = {
  ...ts.sys,
  // Listing the files it includes takes half a second for a whole project.
  readDirectory: () => [],
  fileExists(file) {
    keep(file);
    return ts.sys.fileExists(file);
  },
  readFile(file) {
    // Stylesheets are kept, and its paths decide what they are made of.
    keep(file);
    return ts.sys.readFile(file);
  },
};

export const parseTsconfig = (file: string, config = ts.readConfigFile(file, HOST.readFile).config ?? {}) =>
  ts.parseJsonConfigFileContent(config, HOST, path.dirname(file));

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

export function findSidecar(file: string, kind: "120fps" | "stories", exportName?: string): string | undefined {
  // Stories that are markup themselves export nothing.
  const endings = kind === "stories" ? SCRIPT : moduleEndings();
  const names = endings.map((ext) => `${sidecarStem(file, exportName)}.${kind}.${ext}`);
  return firstExisting(path.dirname(file), names);
}
