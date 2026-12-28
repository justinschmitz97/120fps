import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { bodyAround, declarationsFor, type AppFile } from "./app-shell.js";
import { field } from "./angular-props.js";
import { captured, contentOf, firstExisting, isFile, nearest, posix, sourceFiles } from "./files.js";
import { packageDirectory, packageNameOf, readPackage } from "./packages.js";
import { mappedPaths } from "./project.js";
import { nodesIn } from "./syntax.js";
import type { BundleInput, Project } from "./types.js";

/** What angular.json, or Nx's project.json, says of the app that shows a component. */
export interface AngularApp {
  /** Where the paths in it start. */
  base: string;
  folder: string;
  sourceRoot: string;
  /** Of its production build. */
  options: BuildOptions;
}

/** An entry of `styles` or `polyfills`; `inject: false` leaves it out of the page. */
type Injected = string | { input: string; inject?: boolean };

/** The options of a build that are read here. */
interface BuildOptions {
  tsConfig?: string;
  browser?: string;
  main?: string;
  assets?: (string | { input: string; output?: string })[];
  styles?: Injected[];
  polyfills?: string | Injected[];
  inlineStyleLanguage?: string;
  fileReplacements?: { replace: string; with: string }[];
  stylePreprocessorOptions?: { includePaths?: string[] };
}

/** A project as angular.json, or its own project.json, describes it. */
interface Listed {
  root?: string;
  sourceRoot?: string;
  projectType?: string;
  architect?: Targets;
  targets?: Targets;
}

type Targets = { build?: { options?: BuildOptions; configurations?: { production?: BuildOptions } } };

const readJson = <Read>(file: string): Partial<Read> => ts.readConfigFile(posix(file), ts.sys.readFile).config ?? {};

/** The app around this folder; for a library the one that uses it, or else the first of the workspace. */
export function angularApp(folder: string, workspace: string): AngularApp | undefined {
  const config = nearest(folder, ["angular.json"], { workspace });
  const base = config ? path.dirname(config) : workspace;
  const projects: [folder: string, project: Listed][] = config
    ? Object.values(readJson<{ projects: Record<string, Listed> }>(config).projects ?? {}).map((one) => [
        path.join(base, one.root ?? ""),
        one,
      ])
    : sourceFiles("**/project.json", workspace).map((file) => [path.dirname(file), readJson<Listed>(file)]);
  const apps = projects.flatMap(
    ([root, { projectType, architect, targets, sourceRoot = path.join(path.relative(base, root), "src") }]) => {
      const { options, configurations } = (architect ?? targets)?.build ?? {};
      if (projectType !== "application" || !options?.tsConfig) return [];
      // As Nx writes it.
      const text = JSON.stringify({ ...options, ...configurations?.production })
        .replaceAll("{projectRoot}", posix(path.relative(base, root)) || ".")
        .replaceAll("{workspaceRoot}/", "");
      return [{ base, folder: root, sourceRoot, options: JSON.parse(text) }];
    },
  );
  const folders = projects.map(([root]) => root).sort((a, b) => b.length - a.length);
  const appIn = (root?: string) => apps.find((app) => app.folder === root);
  const own = folders.find((root) => isInside(root, folder));
  const isShared = own && !appIn(own) && apps.length > 1;
  return appIn(isShared ? userOf(own, folders, base, (root) => !!appIn(root)) : own) ?? apps[0];
}

/** What `assets` lists, and at which address. */
export function assetsOf({ base, sourceRoot, options }: AngularApp): { from: string; at: string }[] {
  return (options.assets ?? []).map((one) => {
    const [from, to = ""] = typeof one === "string" ? [one, path.relative(sourceRoot, one)] : [one.input, one.output];
    return { from: path.join(base, from), at: posix(path.join("/", to)) };
  });
}

/** From library to library, by the names that the workspace gives them, until an app imports one. */
function userOf(library: string, folders: string[], base: string, isApp: (folder: string) => boolean) {
  const config = [".base", ""].map((name) => path.join(base, `tsconfig${name}.json`)).find(existsSync);
  const read = config ? readJson<{ compilerOptions: { paths?: Record<string, string[]> } }>(config) : {};
  const names = Object.entries(read.compilerOptions?.paths ?? {});
  const folderOf = (file: string) => folders.find((folder) => isInside(folder, file));
  const sources = sourceFiles("**/*.ts", base).map((file) => ({ file, text: readFileSync(file, "utf8") }));
  const reached = new Set([library]);
  for (const folder of reached) {
    if (isApp(folder)) return folder;
    const own = names.filter(([, [target = ""]]) => folderOf(path.join(base, target)) === folder);
    const isUsedIn = (text: string) => own.some(([name]) => text.includes(`"${name}"`) || text.includes(`'${name}'`));
    for (const { file, text } of sources) if (isUsedIn(text)) reached.add(folderOf(file) ?? folder);
  }
}

const isInside = (folder: string, file: string) => !path.relative(folder, file).startsWith("..");

/** A path from the workspace, or the name of a package. */
export function filesNamed({ base, options }: AngularApp, field: "styles" | "polyfills"): string[] {
  return [options[field] ?? []].flat().flatMap((one) => {
    const { input, inject = true } = typeof one === "string" ? { input: one } : one;
    const file = path.join(base, input);
    const isPackage = !existsSync(file) && packageDirectory(packageNameOf(input), base);
    return inject ? [isPackage ? input : posix(file)] : [];
  });
}

const LOCALIZE = "@angular/localize/init";

/** What runs before all else. */
export function polyfillsOf(project: Project): string[] {
  const app = appOf(project);
  const isInstalled = (name: string) => !!packageDirectory(name, project.root);
  const major = Number.parseInt(readPackage(packageDirectory("@angular/core", project.root) ?? "").version ?? "");
  const named = app ? filesNamed(app, "polyfills") : major < 21 && isInstalled("zone.js") ? ["zone.js"] : [];
  // Angular's own build puts the texts in, so it does not need this for them.
  const isMissing = isInstalled("@angular/localize") && !named.includes(LOCALIZE);
  return isMissing ? [LOCALIZE, ...named] : named;
}

export const usesZone = (polyfills: string[]) =>
  polyfills.some((one) => /\bzone\.js/.test(one) || /["']zone\.js/.test(contentOf(one) ?? ""));

const PAGE = /^(component|loadComponent|loadChildren|can[A-Z]\w+|resolve)$/;

/** Routes lead to every page of the app, which nobody sees here. Blank, so that all else keeps its place. */
export function withoutPages(source: string): string {
  if (!/\bRoutes?\b/.test(source) || !/\bpath:/.test(source)) return source;
  const tree = ts.createSourceFile("routes.ts", source, ts.ScriptTarget.Latest, true);
  const blanks = nodesIn(tree, ts.isObjectLiteralExpression).flatMap(({ properties }) => {
    const names = properties.map(({ name }) => name?.getText() ?? "");
    const pages = names.includes("path") ? properties.filter((_, index) => PAGE.test(names[index] ?? "")) : [];
    // Without any of these it would be no route.
    const isRoute = names.some((name) => /^(children|redirectTo)$/.test(name));
    return pages.map((page, index) => ({ page, instead: isRoute || index ? "" : "children: []," }));
  });
  // The last one first, since what comes in its place can be longer than a page.
  const fromTheEnd = blanks.sort((a, b) => b.page.pos - a.page.pos);
  return fromTheEnd.reduce((text, { page, instead }) => {
    const [comma = ""] = /^\s*,/.exec(text.slice(page.end)) ?? [];
    const [start, end] = [page.getStart(), page.end + comma.length];
    const blank = text.slice(start + instead.length, end).replace(/[^\n]/g, " ");
    return text.slice(0, start) + instead + blank + text.slice(end);
  }, source);
}

/** The providers that `bootstrapApplication(App, config)` or `bootstrapModule(AppModule)` start the app with. */
export function angularShell({ tree, checker }: AppFile): string | undefined {
  const calls = tree ? nodesIn(tree, ts.isCallExpression) : [];
  for (const call of calls) {
    const [, name] = /(?:^|\.)(bootstrap(?:Application|Module))$/.exec(call.expression.getText()) ?? [];
    const given = call.arguments[name === "bootstrapModule" ? 0 : 1];
    if (!name || !given || !tree) continue;
    const scope = [...tree.statements, ...bodyAround(call)];
    const listed = field(given, "providers");
    const all = listed && ts.isArrayLiteralExpression(listed) ? [...listed.elements] : [listed || given];
    // What only the running app knows, like an answer of its server, is missing here.
    const known = all.filter((one) => declarationsFor([one], scope, checker));
    const top = declarationsFor(known, scope, checker) ?? [];
    const texts = known.map((one) => one.getText());
    const providers =
      name === "bootstrapModule" ? [`__from(${texts})`] : listed ? texts : [`...((${texts}).providers ?? [])`];
    if (!texts.length) return;
    return [
      ...top.map((statement) => statement.getText()),
      `import { importProvidersFrom as __from } from "@angular/core";`,
      `export const __wrap = (add) => add(${providers});`,
    ].join("\n");
  }
}

/** What an error says nobody provides: a class or the constant that holds a token, and the file or package that has it. */
export function missingIn(message: string, { file: measured, project }: BundleInput) {
  const [, token = "", name = ""] =
    /No provider (?:found )?for `?(?:InjectionToken ([^`!]+)|_?(\w+?)2?\b)/.exec(message) ?? [];
  if (!token && !name) return;
  const text = token.trim().replace(/\W/g, "\\$&");
  const declared = new RegExp(
    token
      ? `(\\w+)\\s*(?::[^=;]*)?=\\s*new (?:\\w+\\.)?InjectionToken\\b[^;]*?\\(\\s*["'\`]${text}["'\`]`
      : `\\bexport (?:abstract )?class (${name})\\b`,
  );
  // A token of a package is called MAT_DIALOG_DATA and says MatMdcDialogData.
  const isIt = (one: string) =>
    one === name || (/^[A-Z][A-Z\d_]+$/.test(one) && one.split("_").every((word) => new RegExp(word, "i").test(token)));
  for (const file of [measured, ...sourceFiles("**/*.ts", project.root)]) {
    const source = readFileSync(file, "utf8");
    const [, key] = declared.exec(source) ?? [];
    if (key) return { key, file, isService: !token && /@(Injectable|Service)\(/.test(source) };
    for (const [, names = "", from = ""] of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']([^"'.][^"']*)["']/g)) {
      const key = captured(names, /(\w+)/g).find(isIt);
      if (key && packageDirectory(packageNameOf(from), project.root)) return { key, from, isService: !token };
    }
  }
  // A token may be described in words, which are no code.
  if (!/^\w+$/.test(token || name)) return;
  // `inject("BASE_URL")`
  const isText = new RegExp(`["'\`]${name}["'\`]`).test(readFileSync(measured, "utf8"));
  return { key: !token && isText ? `"${name}"` : token || name };
}

/** The addresses that the app's routes give a component, and every parameter that any of them has. */
export function routeTo(file: string, name: string, { appRoot }: Project) {
  const sources = sourceFiles("**/*rout*.ts", appRoot).map((routes) => readFileSync(routes, "utf8"));
  const parts = sources.flatMap((source) => source.split(/\bpath:\s*["'`]/).slice(1));
  const addressOf = (part = "") => /^[^"'`]*/.exec(part)?.[0] ?? "";
  const stem = path.basename(file, ".ts").replace(/\W/g, "\\$&");
  const own = parts.find((part) => new RegExp(`\\b${name}\\b|/${stem}["'\`]`).test(part));
  const names = parts.flatMap((part) => captured(addressOf(part), /:(\w+)/g));
  const steps = addressOf(own).split("/").filter(Boolean);
  return {
    url: steps.map((step) => step.replace(/^:.*/, "1")),
    params: Object.fromEntries(names.map((name) => [name, "1"])),
  };
}

/** The files of modules that declare a component of this name, which know what its template may use. */
export function modulesOf(name: string, files: string[], read: (file: string) => string): string[] {
  const declares = new RegExp(
    `\\bdeclarations\\s*:\\s*\\[[^\\]]*\\b${name}\\b|\\b(const|let)\\s+\\w+[^=]*=\\s*\\[[^\\]]*\\b${name}\\b`,
  );
  return files.filter((file) => {
    const source = read(file);
    return /@NgModule\b/.test(source) && declares.test(source);
  });
}

/** Whether the class of this name in the module is the one of this file: another file may have one, too. */
export function takesFrom(file: string, name: string, module: string, source: string): boolean {
  const imports = new RegExp(`\\bimport\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*["']([^"']+)["']`, "g");
  const places = captured(source, imports).flatMap((from) =>
    from.startsWith(".") ? [path.resolve(path.dirname(module), from)] : mappedPaths(from, module),
  );
  return module === file || places.some((place) => place.replace(/(\.[jt]s)?$/, ".ts") === file);
}

export const appOf = ({ appRoot, workspace }: Project) => angularApp(appRoot, workspace);

/** What `main.ts` is called here. */
export const entryOf = (project: Project): string | undefined => {
  const { base = "", options } = appOf(project) ?? {};
  return firstExisting(base, [options?.browser ?? options?.main ?? []].flat(), isFile);
};
