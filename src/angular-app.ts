import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { bodyAround, declarationsFor, type AppFile } from "./app-shell.js";
import { captured, contentOf, nearest, posix, sourceFiles } from "./files.js";
import { packageDirectory, packageNameOf } from "./packages.js";
import { nodesIn } from "./syntax.js";
import type { BundleInput, Project } from "./types.js";

/** What angular.json, or Nx's project.json, says of the app that shows a component. */
export interface AngularApp {
  /** Where the paths in it start. */
  base: string;
  folder: string;
  /** Of its production build. */
  options: Record<string, any>;
}

const readJson = (file: string) => ts.readConfigFile(posix(file), ts.sys.readFile).config ?? {};

/** The app around this folder; for a library the one that uses it, or else the first of the workspace. */
export function angularApp(folder: string, workspace: string): AngularApp | undefined {
  const config = nearest(folder, ["angular.json"], { workspace });
  const base = config ? path.dirname(config) : workspace;
  const projects: [folder: string, project: any][] = config
    ? Object.values<any>(readJson(config).projects ?? {}).map((one) => [path.join(base, one.root ?? ""), one])
    : sourceFiles("**/project.json", workspace).map((file) => [path.dirname(file), readJson(file)]);
  const isAround = ([root]: (typeof projects)[0]) => isInside(root, folder);
  const apps = projects.flatMap(([root, { projectType, architect, targets }]) => {
    const { options, configurations, defaultConfiguration = "production" } = (architect ?? targets)?.build ?? {};
    const isApp = projectType === "application" && options?.tsConfig;
    return isApp ? [{ base, folder: root, options: { ...options, ...configurations?.[defaultConfiguration] } }] : [];
  });
  const [own] = projects.filter(isAround).sort(([a], [b]) => b.length - a.length);
  const around = apps.find(({ folder }) => folder === own?.[0]);
  if (around || apps.length < 2 || !own) return around ?? apps[0];
  const folders = projects.map(([root]) => root).sort((a, b) => b.length - a.length);
  const user = userOf(own[0], folders, base, (folder) => apps.some((app) => app.folder === folder));
  return apps.find(({ folder }) => folder === user) ?? apps[0];
}

/** From library to library, by the names that the workspace gives them, until an app imports one. */
function userOf(library: string, folders: string[], base: string, isApp: (folder: string) => boolean) {
  const config = [".base", ""].map((name) => path.join(base, `tsconfig${name}.json`)).find(existsSync);
  const names = Object.entries<string[]>((config && readJson(config).compilerOptions?.paths) || {});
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
  const listed: (string | { input: string; inject?: boolean })[] = [options[field] ?? []].flat();
  return listed.flatMap((one) => {
    const { input, inject = true } = typeof one === "string" ? { input: one } : one;
    const file = path.join(base, input);
    const isPackage = !existsSync(file) && packageDirectory(packageNameOf(input), base);
    return inject ? [isPackage ? input : posix(file)] : [];
  });
}

const LOCALIZE = "@angular/localize/init";

/** What runs before all else. */
export function polyfillsOf(project: Project): string[] {
  const { dependencies } = project;
  const app = appOf(project);
  const major = Number(/\d+/.exec(dependencies["@angular/core"] ?? "")?.[0]);
  const named = app ? filesNamed(app, "polyfills") : major < 21 && "zone.js" in dependencies ? ["zone.js"] : [];
  // Angular's own build puts the texts in, so it does not need this for them.
  const isMissing = "@angular/localize" in dependencies && !named.includes(LOCALIZE);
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
  return blanks.reduce((text, { page, instead }) => {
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
    const listed =
      ts.isObjectLiteralExpression(given) &&
      given.properties.filter(ts.isPropertyAssignment).find((one) => one.name.getText() === "providers")?.initializer;
    const all = listed && ts.isArrayLiteralExpression(listed) ? [...listed.elements] : [listed || given];
    // What only the running app knows, like an answer of its server, is missing here.
    const known = all.filter((one) => declarationsFor([one], scope, checker));
    const top = declarationsFor(known, scope, checker) ?? [];
    const texts = known.map((one) => one.getText());
    const providers = name === "bootstrapModule" ? [`__from(${texts})`] : listed ? texts : [`...${texts}.providers`];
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
      ? `(\\w+)\\s*(?::[^=;]*)?=\\s*new (?:\\w+\\.)?InjectionToken\\b[^(]*\\(\\s*["'\`]${text}["'\`]`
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
      const key = names
        .split(",")
        .map((one) => one.trim())
        .find(isIt);
      if (key && packageDirectory(packageNameOf(from), project.root)) return { key, from, isService: !token };
    }
  }
  // A token may be described in words, which are no code.
  if (/^\w+$/.test(token || name)) return { key: token || name };
}

/** The addresses that the app's routes give a component, and every parameter that any of them has. */
export function routeTo(file: string, name: string, { appRoot }: Project) {
  const sources = sourceFiles("**/*rout*.ts", appRoot).map((routes) => readFileSync(routes, "utf8"));
  const parts = sources.flatMap((source) => source.split(/\bpath:\s*(?=["'`])/).slice(1));
  const stem = path.basename(file, ".ts").replace(/\W/g, "\\$&");
  const own = parts.find((part) => new RegExp(`\\b${name}\\b|/${stem}["'\`]`).test(part));
  const addresses = parts.map((part) => /^["'`]([^"'`]*)/.exec(part)?.[1] ?? "");
  const names = addresses.flatMap((address) => captured(address, /:(\w+)/g));
  const [, address = ""] = /^["'`]([^"'`]*)/.exec(own ?? "") ?? [];
  return {
    url: address
      .split("/")
      .filter(Boolean)
      .map((part) => part.replace(/^:.*/, "1")),
    params: Object.fromEntries(names.map((name) => [name, "1"])),
  };
}

/** The file of the module that declares a component, which knows what its template may use. */
export function moduleOf(name: string, files: string[]): string | undefined {
  const declares = new RegExp(
    `\\bdeclarations\\s*:\\s*\\[[^\\]]*\\b${name}\\b|\\b(const|let)\\s+\\w+[^=]*=\\s*\\[[^\\]]*\\b${name}\\b`,
  );
  return files.find((file) => {
    const source = readFileSync(file, "utf8");
    return /@NgModule\b/.test(source) && declares.test(source);
  });
}

export const appOf = ({ appRoot, workspace }: Project) => angularApp(appRoot, workspace);
