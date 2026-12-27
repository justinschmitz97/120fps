import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { ancestors, captured, firstExisting, nearest } from "./files.js";
import { FRAMEWORKS, type Framework } from "./frameworks/index.js";
import { packageDirectory, packageNameOf, readPackage } from "./packages.js";
import { HOST, NEXT_CONFIGS, parseTsconfig } from "./project.js";
import { NothingToMeasure, UserError, type Project } from "./types.js";

/** What 120fps knows by name only. */
const OTHERS: Record<string, string> = {
  svelte: "Svelte",
  "@angular/core": "Angular",
  lit: "Lit",
};

const VITE_CONFIGS = ["js", "mjs", "ts", "cjs", "mts", "cts"].map((ext) => `vite.config.${ext}`);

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
  const [present, another] = names.filter((name) => name in dependencies);
  const named =
    importedBy(file, source).find((name) => names.includes(name) && !SAYS_NOTHING.test(name)) ??
    (another && names.find((name) => name === jsxSource(file))) ??
    present ??
    "react";
  // Through an alias, React's imports lead to Preact.
  const isPreact = named === "react" && "preact" in dependencies && !("react" in dependencies);
  const own = isPreact ? "preact" : named;
  return FRAMEWORKS.find(({ packages }) => packages.includes(own)) ?? OTHERS[own] ?? own;
}

/** Whose JSX the nearest tsconfig says that the file has; Storybook brings React into projects that have none of it. */
function jsxSource(file: string): string {
  const config = ts.findConfigFile(path.dirname(file), HOST.fileExists);
  if (!config) return "";
  const { options, projectReferences = [] } = parseTsconfig(config);
  // As in Vite's templates, whose tsconfig.json only names two others.
  const others = projectReferences.map((one) => ts.resolveProjectReferencePath(one)).filter(HOST.fileExists);
  const sources = [options, ...others.map((one) => parseTsconfig(one).options)].map((one) => one.jsxImportSource);
  return packageNameOf(sources.find(Boolean) ?? "");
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
