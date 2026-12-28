import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { ancestors, captured, firstExisting, nearest } from "./files.js";
import { FRAMEWORKS, type Framework } from "./frameworks/index.js";
import { packageDirectory, packageNameOf, readPackage } from "./packages.js";
import { HOST, NEXT_CONFIGS, parseTsconfig } from "./project.js";
import { NothingToMeasure, UserError, type Project } from "./types.js";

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
  const { name, oldest, ending } = framework;
  if (framework.hasOnlyMarkup && /\.[jt]sx$/.test(file))
    throw new NothingToMeasure(`${path.basename(file)} is no ${name} component, those are in .${ending} files.`);
  const [id] = framework.packages;
  const installed = oldest && packageDirectory(id, root);
  const version = installed ? readPackage(installed).version : (dependencies[id] ?? "");
  const [, major] = /^\D*(\d+)\./.exec(version) ?? [];
  if (oldest && Number(major) < oldest)
    throw new UserError(`This project has ${name} ${version}. 120fps needs ${name} ${oldest}.`);
  framework.checkVersion?.(root, dependencies);
  const appRoot = framework.appRoot?.(file, workspace) ?? root;
  return { root, appRoot, workspace, dependencies, framework, viteConfig: firstExisting(root, VITE_CONFIGS) };
}

const UNSUPPORTED: Record<string, string> = {
  "@builder.io/qwik": "Qwik",
  "@qwik.dev/core": "Qwik",
  "@stencil/core": "Stencil",
  inferno: "Inferno",
  mithril: "Mithril",
};

/** Only the name of one that is not supported. */
function frameworkOf(file: string, dependencies: Project["dependencies"]): Framework | string {
  const ending = path.extname(file).slice(1);
  const byEnding = FRAMEWORKS.find((one) => ending && one.ending === ending);
  if (byEnding) return byEnding;
  if (ending === "astro") return "Astro";
  const names = FRAMEWORKS.flatMap(({ packages }) => packages);
  const source = existsSync(file) ? readFileSync(file, "utf8") : "";
  const marked = FRAMEWORKS.find(({ marks }) => marks?.test(source));
  const isScript = /^[jt]s$/.test(ending);
  // Beside JSX it is there for its styles.
  const isAside = (name: string) =>
    !isScript && !marked && FRAMEWORKS.some(({ marks, packages }) => marks && packages.includes(name));
  // Through an alias, React's imports lead to Preact.
  const isPreact = "preact" in dependencies && !("react" in dependencies);
  const whose = (name: string) => {
    const own = name === "react" && isPreact ? "preact" : name;
    return FRAMEWORKS.find(({ packages }) => packages.includes(own))!;
  };
  const among = (found: string[]) => [...new Set(names.filter((name) => found.includes(name)).map(whose))];
  const { jsx, imports, types } = writtenIn(file, source);
  if (names.includes(jsx)) return whose(jsx);
  const other = imports.find((name) => name in UNSUPPORTED);
  if (other && !imports.some((name) => names.includes(name))) return UNSUPPORTED[other]!;
  const amongImports = (found: string[]) => among(found.filter((name) => !SAYS_NOTHING.test(name) && !isAside(name)));
  const imported = amongImports(imports);
  // It may show a part made with another.
  if (isScript && marked && (!imported.length || imported.includes(marked))) return marked;
  // A type alone may come from the framework of another tool, so all that is installed is asked as well.
  const possible = new Set([...amongImports(types), ...among(Object.keys(dependencies))]);
  const [first, ...others] = imported.length ? imported : possible;
  // A component of one may hold a part made with another.
  const written = others.length ? whose(jsxSource(file)) : first;
  return others.find((one) => one === written) ?? first ?? whose("react");
}

/** Whose JSX the nearest tsconfig or jsconfig says that the file has; Storybook brings React into projects that have none of it. */
function jsxSource(file: string): string {
  const [config] = ["tsconfig.json", "jsconfig.json"]
    .flatMap((name) => ts.findConfigFile(path.dirname(file), HOST.fileExists, name) ?? [])
    .sort((a, b) => path.dirname(b).length - path.dirname(a).length);
  if (!config) return "";
  const { options, projectReferences = [] } = parseTsconfig(config);
  // As in Vite's templates, whose tsconfig.json only names two others.
  const others = projectReferences.map((one) => ts.resolveProjectReferencePath(one)).filter(HOST.fileExists);
  const sources = [options, ...others.map((one) => parseTsconfig(one).options)].map((one) => one.jsxImportSource);
  return packageNameOf(sources.find(Boolean) ?? "");
}

/** Svelte's components are all in `.svelte`, and any file of a Nuxt app may import from it. */
const SAYS_NOTHING = /^(svelte|nuxt)$/;

/** The packages it imports, without what strings and comments say, those only for types, and the one its own comment names for its JSX. */
function writtenIn(file: string, source: string): { jsx: string; imports: string[]; types: string[] } {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const code = tree.statements.find((statement) => !ts.isExpressionStatement(statement));
  const head = source.slice(0, code?.getStart(tree));
  const [imports, types]: [string[], string[]] = [[], []];
  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const from = statement.moduleSpecifier && packageNameOf((statement.moduleSpecifier as ts.StringLiteral).text);
    if (from) (isOnlyForTypes(statement) ? types : imports).push(from);
  }
  const [jsx = ""] = captured(head, /@jsxImportSource\s+([@\w/-]+)/g);
  return { jsx: packageNameOf(jsx), imports, types };
}

function isOnlyForTypes(statement: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(statement)) return statement.isTypeOnly;
  const { isTypeOnly, name, namedBindings } = statement.importClause ?? {};
  const named = !name && namedBindings && ts.isNamedImports(namedBindings) ? namedBindings.elements : [];
  return !!isTypeOnly || (named.length > 0 && named.every((one) => one.isTypeOnly));
}
