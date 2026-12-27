import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { moduleEndings } from "./component-files.js";
import { ancestors, captured, firstExisting, nearest } from "./files.js";
import { FRAMEWORKS, type Framework } from "./frameworks/index.js";
import { packageDirectory, packageNameOf, readPackage } from "./packages.js";
import { NothingToMeasure, UserError, type Project } from "./types.js";

/** What 120fps knows by name only. */
const OTHERS: Record<string, string> = {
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
  const framework = frameworkOf(file, dependencies);
  if (typeof framework === "string") {
    const known = new Intl.ListFormat("en-GB").format(FRAMEWORKS.map(({ name }) => name));
    throw new NothingToMeasure(
      `${path.basename(file)} is written for ${framework}. 120fps measures ${known} components.`,
    );
  }
  const { name, oldest } = framework;
  const [id] = framework.packages;
  const installed = oldest && packageDirectory(id, root);
  const version = installed ? readPackage(installed).version : (dependencies[id] ?? "");
  const [, major] = /^\D*(\d+)\./.exec(version) ?? [];
  if (oldest && Number(major) < oldest)
    throw new UserError(`This project has ${name} ${version}. 120fps needs ${name} ${oldest}.`);
  return { root, appRoot: root, workspace, dependencies, framework, viteConfig: firstExisting(root, VITE_CONFIGS) };
}

/** Only the name of one that is not supported. */
function frameworkOf(file: string, dependencies: Project["dependencies"]): Framework | string {
  const ending = path.extname(file).slice(1);
  const written = FRAMEWORKS.find((one) => ending && one.ending === ending);
  if (written) return written;
  if (/^(svelte|astro)$/.test(ending)) return ending.replace(/^./, (letter) => letter.toUpperCase());
  const names = [...FRAMEWORKS.flatMap(({ packages }) => packages), ...Object.keys(OTHERS)];
  const source = existsSync(file) ? readFileSync(file, "utf8") : "";
  const named =
    importedBy(file, source).find((name) => names.includes(name) && !SAYS_NOTHING.test(name)) ??
    names.find((name) => name in dependencies) ??
    "react";
  // Through an alias, React's imports lead to Preact.
  const isPreact = named === "react" && "preact" in dependencies && !("react" in dependencies);
  const own = isPreact ? "preact" : named;
  return FRAMEWORKS.find(({ packages }) => packages.includes(own)) ?? OTHERS[own] ?? own;
}

/** Svelte's components are all in `.svelte`, and any file of a Nuxt app may import from it. */
const SAYS_NOTHING = /^(svelte|nuxt)$/;

/** The packages, without what strings and comments say. */
function importedBy(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const code = tree.statements.find((statement) => !ts.isExpressionStatement(statement));
  const head = source.slice(0, code?.getStart(tree));
  const specifiers = tree.statements.flatMap((statement) => {
    const from = ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement);
    return from && statement.moduleSpecifier ? [(statement.moduleSpecifier as ts.StringLiteral).text] : [];
  });
  return [...captured(head, /@jsxImportSource\s+([@\w/-]+)/g), ...specifiers].map(packageNameOf);
}

export const setupName = ({ framework }: Pick<Project, "framework">) => `120fps.setup.${framework.h ? "ts" : "tsx"}`;

export const setupPlace = (project: Pick<Project, "framework">) => `${setupName(project)} next to your package.json`;
export const elsewhere = (project: Project) => `Set that up in ${setupPlace(project)}.`;

/** The provider wrapper for this component: the nearest `120fps.setup.*` up to the workspace root. */
export function findSetup(file: string, project: Project): string | undefined {
  const names = moduleEndings().map((ext) => `120fps.setup.${ext}`);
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

export function findSidecar(file: string, kind: "120fps" | "stories", exportName?: string): string | undefined {
  const names = moduleEndings().map((ext) => `${sidecarStem(file, exportName)}.${kind}.${ext}`);
  return firstExisting(path.dirname(file), names);
}
