import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type tsc from "typescript";
import type { Plugin, ResolvedConfig } from "vite";
import { appOf, polyfillsOf, usesZone, withoutPages, type AngularApp } from "./angular-app.js";
import { componentsIn } from "./angular-props.js";
import { contentOf, filesIn, nearest, onlyFor, packageOf, posix } from "./files.js";
import { hashOf, Kept } from "./kept.js";
import { importFile, installing, packageDirectory, packageNameOf, readPackage } from "./packages.js";
import { VERSION } from "./report.js";
import { syntaxError } from "./syntax.js";
import { UserError, type BundleInput, type Project } from "./types.js";

const CLI = "@angular/compiler-cli";
/** Has something for Angular to compile; all else is plain TypeScript. */
const COMPILED =
  /@(Component|Directive|Pipe|Injectable|NgModule|Service)\b|\b(input|model|output|(view|content)Child(ren)?)\b/;
/** Of a file that belongs to a component without being imported by it. */
const RESOURCE = /\?120fps$/;

interface Compiled {
  program: tsc.Program;
  compiler: any;
  transformers: tsc.CustomTransformers;
  needs: Set<string>;
}

interface Emitted {
  code: string;
  map: any;
  moduleType: "js";
  /** The templates and stylesheets in it, with what they contained. */
  needs: [file: string, hash: string][];
}

const emitted = new Kept<Emitted>("angular-files", 50_000_000);
const linked = new Kept<{ code: string; map: any }>("angular", 200_000_000);

/** What compiling needs of the project: its Angular, its settings, and how a file of it is read. */
async function angularOf({ file, project, overlay }: BundleInput) {
  const app = appOf(project);
  const cli = packageDirectory(CLI, project.root);
  if (!cli) {
    const message = `${CLI} is not installed; 120fps compiles ${path.basename(file)} with it.`;
    throw new UserError(message, installing(CLI, project));
  }
  const fromCli = createRequire(path.join(cli, "package.json"));
  const ts: typeof tsc = fromCli("typescript");
  const angular = await importFile(path.join(cli, "bundles/index.js"));
  const { version } = readPackage(cli);
  const hasZone = usesZone(polyfillsOf(project));
  const builder = ["@angular/build", "@angular-devkit/build-angular"].flatMap(
    (name) => packageDirectory(name, project.root) ?? [],
  )[0];
  const esbuildFrom = packageDirectory("esbuild", builder ?? project.root);
  const esbuild = esbuildFrom && createRequire(import.meta.url)(esbuildFrom);

  const named = app?.options.tsConfig && path.join(app.base, app.options.tsConfig);
  const own = nearest(path.dirname(file), ["tsconfig.app.json", "tsconfig.lib.json", "tsconfig.json"], project);
  const { options: given } = angular.readConfiguration(own ?? named);
  const options: tsc.CompilerOptions = {
    ...given,
    ...{ noEmit: false, noEmitOnError: false, declaration: false, declarationMap: false, emitDeclarationOnly: false },
    ...{ composite: false, incremental: false, verbatimModuleSyntax: false, skipLibCheck: true },
    ...{ importHelpers: false, noEmitHelpers: false },
    ...{ sourceMap: true, inlineSourceMap: false, inlineSources: false, sourceRoot: undefined, mapRoot: undefined },
    ...{ outDir: undefined, rootDir: undefined, module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
    // As Angular's own build has it.
    useDefineForClassFields: (given.target ?? 0) >= ts.ScriptTarget.ES2022 && given.useDefineForClassFields,
    ...{ supportTestBed: false, supportJitMode: false, compilationMode: "full" },
  };
  const alone = {
    ...options,
    ...{ compilationMode: "experimental-local", isolatedModules: true, noResolve: true, noLib: true, types: [] },
  };
  const replaced = new Map<string, string>(
    (app?.options.fileReplacements ?? []).map((one: { replace: string; with: string }) =>
      [one.replace, one.with].map((name) => path.join(app?.base ?? "", name)),
    ),
  );
  const read = (name: string): string | undefined => {
    const file = path.normalize(name);
    const source = replaced.get(file) ?? file;
    if (overlay?.get(source) === null) return;
    const text = overlay?.read(source)?.toString() ?? ts.sys.readFile(source);
    return text && file.endsWith(".ts") && !packageOf(file) ? withoutPages(text) : text;
  };
  return { app, cli, fromCli, ts, angular, version, hasZone, builder, esbuild, named, given, options, alone, read };
}

type Angular = Awaited<ReturnType<typeof angularOf>>;

/** Compiles single files, and the whole program for what a file alone cannot do. */
function compilerOf(setup: Angular, input: BundleInput) {
  const { project, overlay } = input;
  const { app, cli, fromCli, ts, angular, version, named, options, alone, read } = setup;
  let config: ResolvedConfig;
  const toCss = async (css: string, file: string, needs: Set<string>) => {
    if (!css.trim()) return "";
    const { preprocessCSS } = await import("vite");
    const { code, deps } = await preprocessCSS(css, file, config);
    for (const one of deps ?? []) needs.add(one);
    return code;
  };

  async function compile(roots: string[], options: tsc.CompilerOptions): Promise<Compiled> {
    const host: any = ts.createCompilerHost(options, true);
    const needs = new Set<string>();
    host.jsDocParsingMode = ts.JSDocParsingMode?.ParseForTypeErrors;
    host.readFile = read;
    host.fileExists = (name: string) => {
      const old = overlay?.get(path.normalize(name));
      return old === undefined ? ts.sys.fileExists(name) : old !== null;
    };
    // A folder of the old version may be gone.
    if (overlay) host.directoryExists = undefined;
    host.resourceNameToFileName = (name: string, from: string) => {
      const file = path.resolve(path.dirname(from), name);
      return read(file) === undefined ? null : file;
    };
    host.readResource = (file: string) => {
      needs.add(file);
      return (/\.(html?|svg)$/i.test(file) && read(file)) || "";
    };
    host.transformResource = async (text: string, { type, containingFile, resourceFile }: Record<string, string>) => {
      if (type !== "style") return null;
      const inline = `${containingFile}.inline.${app?.options.inlineStyleLanguage ?? "css"}`;
      const css = resourceFile ? (read(resourceFile) ?? "") : text;
      return { content: await toCss(css, resourceFile ?? inline, needs) };
    };
    const built = new angular.NgtscProgram(roots.map(posix), options, host);
    const { compiler } = built;
    await compiler.analyzeAsync();
    const { transformers } = compiler.prepareEmit();
    return { compiler, program: built.getTsProgram(), transformers, needs };
  }

  const postcss = filesIn(project.root, "{postcss,tailwind}.config.*").map(contentOf);
  const setting = [VERSION, cli, version, ...[alone, app?.options, postcss].map((one) => JSON.stringify(one))].join(
    "\0",
  );
  let whole: Promise<Compiled> | undefined;
  async function emit(file: string) {
    const sourceIn = ({ program }: Compiled) => program.getSourceFile(posix(file));
    const key = hashOf([setting, file, read(file)].join("\0"));
    const known = emitted.get(key);
    if (known?.needs.every(([one, hash]) => hashOf(read(one) ?? "") === hash)) return known;
    const single = await compile([file], alone);
    const [broken] = single.program.getSyntacticDiagnostics(sourceIn(single));
    if (broken) throw syntaxError(file, broken);
    await checkTemplates(file);
    const errorsIn = (one: Compiled): tsc.Diagnostic[] =>
      one.compiler.getDiagnosticsForFile(sourceIn(one), 1).filter(({ category }: tsc.Diagnostic) => category === 1);
    const isDeferring = [file, ...single.needs].some((one) => /@defer\b/.test(read(one) ?? ""));
    const isWhole = isDeferring || errorsIn(single).length > 0;
    const ownFiles = [input.file, input.sidecar, input.setup, input.stories].filter((one) => one !== undefined);
    const all = () => [...ownFiles, ...(named ? angular.readConfiguration(named).rootNames : [])];
    const used = isWhole ? await (whole ??= compile(all(), options)) : single;
    const source = sourceIn(used);
    if (!source) return null;
    // Angular leaves a class with such a mistake as it is; those above are about types only.
    const mistake = isWhole && errorsIn(used).find(({ code }) => /^-99[1-6]/.test(`${code}`));
    if (mistake) throw syntaxError(path.normalize(mistake.file?.fileName ?? file), mistake);
    let [code, map] = ["", ""];
    const { before = [], ...others } = used.transformers;
    const write = (name: string, text: string) => void (name.endsWith(".map") ? (map = text) : (code = text));
    const transformers = { ...others, before: [...before, placed(ts)] };
    used.program.emit(source, write, undefined, undefined, transformers);
    const resources: string[] = used.compiler.getResourceDependencies(source);
    const parsed = JSON.parse(map);
    const sources = parsed.sources.map((name: string) => posix(path.resolve(path.dirname(file), name)));
    const result: Emitted = {
      code: [
        code
          .replace(/\/\/# sourceMappingURL=.*$/m, "")
          // Without the other files it leaves what a module declares to the browser. As long as before, for the map.
          .replaceAll("|| ngJitMode) && i0.ɵɵsetNgModuleScope", "|| (1 /**/)) && i0.ɵɵsetNgModuleScope"),
        ...resources.map((one) => `import ${JSON.stringify(`${posix(one)}?120fps`)};`),
      ].join("\n"),
      map: { ...parsed, sources },
      moduleType: "js",
      needs: [...single.needs].map((one) => [one, hashOf(read(one) ?? "")]),
    };
    // A tool that reads the disk past `read` would keep the new stylesheet as the old one.
    const isMixed = overlay && [...single.needs].some((one) => overlay.get(one) !== undefined);
    if (!isWhole && !isMixed) emitted.set(key, result);
    return result;
  }

  /** A file alone does not say that its template has a mistake, and shows what is left of it. */
  async function checkTemplates(file: string) {
    const { parseTemplate } = await import(pathToFileURL(fromCli.resolve("@angular/compiler")).href);
    for (const { template } of componentsIn(file, read(file) ?? "", read)) {
      const [error] = parseTemplate(template.text, template.file, {}).errors ?? [];
      if (!error) continue;
      const at = { file: template.file, line: template.line + error.span.start.line + 1 };
      throw new UserError(`Syntax error: ${error.msg.replace(/ in \S+@\d+:\d+$/, "")}`, { kind: "build", at });
    }
  }

  return { emit, configure: (resolved: ResolvedConfig) => void (config = resolved) };
}

/** What a package ships for Angular to finish. */
async function link({ version, cli, fromCli }: Angular, code: string, file: string) {
  const key = hashOf(version + code);
  const known = linked.get(key);
  if (known) return known;
  const { createEs2015LinkerPlugin } = await import(
    pathToFileURL(path.join(cli, "bundles/linker/babel/index.js")).href
  );
  const silent = { level: 4, debug() {}, info() {}, warn() {}, error() {} };
  const plugin = createEs2015LinkerPlugin({
    fileSystem: { ...path, exists: existsSync, readFile: readFileSync },
    logger: silent,
    // It keeps what a module of a package declares.
    linkerJitMode: true,
    sourceMapping: false,
    unknownDeclarationVersionHandling: "ignore",
  });
  const { code: output, map } = await fromCli("@babel/core").transformAsync(code, {
    ...{ filename: file, configFile: false, babelrc: false, browserslistConfigFile: false, compact: false },
    ...{ sourceMaps: true, inputSourceMap: false, plugins: [plugin] },
  });
  const result = { code: output, map };
  linked.set(key, result);
  return result;
}

/** esbuild on the way in, for what only Angular's own build would rewrite. */
function loweringOf({ hasZone, esbuild, options }: Angular, project: Project, notes: string[]): Plugin {
  // Zone.js does not notice what comes after a native await. Angular's own build replaces both, too.
  const supported = { "async-await": !hasZone, "object-rest-spread": false };
  return {
    name: "120fps:angular-lowering",
    enforce: "pre",
    transform: {
      filter: { id: /\.(ts|m?js)$/, code: hasZone ? /\.\.\.|\basync\b/ : /\.\.\./ },
      async handler(code, id) {
        const tsconfigRaw = {
          compilerOptions: {
            experimentalDecorators: true,
            useDefineForClassFields: options.useDefineForClassFields ?? true,
          },
        };
        if (!esbuild) {
          const note = `What comes after an await in ${path.basename(id)} may be missing: Zone.js does not notice it without esbuild, which Angular's own build uses. ${installing("esbuild", project).fix}`;
          const isOwn = posix(id).startsWith(posix(project.workspace)) && !packageOf(id);
          if (hasZone && isOwn && /\bawait\b/.test(code)) notes.push(note);
          return null;
        }
        const loader = id.endsWith(".ts") ? "ts" : "js";
        const how = { loader, supported, tsconfigRaw, sourcefile: id, sourcemap: "external", logLevel: "silent" };
        return esbuild.transform(code, how).catch(({ errors: [{ text, location }] }: any) => {
          const at = { file: path.normalize(id), line: location?.line ?? 1 };
          throw new UserError(`Syntax error: ${text}`, { kind: "build", at });
        });
      },
    },
  };
}

/** Compiles with the project's Angular. A file alone takes a few milliseconds; what that cannot do, like a template with a mistake or `@defer`, takes the whole program. */
export async function angularPlugins(input: BundleInput, _own: unknown, notes: string[]): Promise<Plugin[]> {
  const { project, overlay, development } = input;
  const setup = await angularOf(input);
  const { app, builder, given, read } = setup;
  const compiler = compilerOf(setup, input);
  const packages = { findFileUrl: inPackage(project.root) };
  const sass = overlay
    ? { importers: [sheetsIn(loadPathsOf(app), read), packages] }
    : { loadPaths: loadPathsOf(app), importers: [packages] };
  const compiling: Plugin = {
    name: "120fps:angular",
    enforce: "pre",
    config: () => ({
      define: {
        ...(!development && { ngDevMode: "false" }),
        ...{ ngJitMode: "false", ngI18nClosureMode: "false", ngHmrMode: "false" },
      },
      resolve: {
        conditions: ["es2022", "es2020", "module", "browser", "development|production"],
        alias: aliasesOf(given.paths, given.pathsBasePath),
      },
      css: {
        preprocessorOptions: {
          scss: sass,
          sass,
          less: { paths: loadPathsOf(app) },
        },
      },
    }),
    async configResolved(resolved) {
      compiler.configure(resolved);
      // With pnpm only Angular's builder reaches Sass, and Vite keeps the one that it finds first.
      const isHidden =
        builder && !packageDirectory("sass", project.root) && !packageDirectory("sass-embedded", project.root);
      const { preprocessCSS } = await import("vite");
      // Only so that Vite finds Sass: what fails here fails again, and is told, with the first stylesheet.
      if (isHidden) await preprocessCSS("", "120fps.scss", { ...resolved, root: builder }).catch(() => {});
    },
    resolveId: onlyFor({ id: RESOURCE }, (id: string) => id),
    load: onlyFor({ id: RESOURCE }, () => ({ code: "export {};", moduleType: "js" as const })),
    transform: onlyFor(
      { id: [/^(?!.*node_modules).*\.ts$/, /node_modules.*\.m?js$/] },
      async (code: string, id: string) => {
        if (!packageOf(id)) {
          if (COMPILED.test(code)) {
            const result = await compiler.emit(path.normalize(id));
            return result && { ...result, meta: { parts: result.needs.map(([file]) => file) } };
          }
          const text = read(id) ?? code;
          return text === code ? null : { code: text, map: null };
        }
        return code.includes("ɵɵngDeclare") ? link(setup, code, id) : null;
      },
    ),
  };
  return [compiling, loweringOf(setup, project, notes)];
}

/** Finds what Sass imports by a name in these folders, for the old version: given only the folders, Sass reads the disk. */
function sheetsIn(folders: string[], read: (file: string) => string | undefined) {
  const filesOf = (place: string, only: string[]) => {
    const { dir, base } = path.parse(place);
    // In the order of Sass: what it built itself, a `tone.css` beside `_tone.scss`, comes last.
    const named = (names: string[]) =>
      [...only, "", ".scss", ".sass", ".css"].flatMap((ending) => names.map((name) => path.join(dir, name + ending)));
    return [...named([base, `_${base}`]), ...named([`${base}/_index`, `${base}/index`])];
  };
  return {
    canonicalize(url: string, { fromImport }: { fromImport: boolean }) {
      const name = decodeURI(url);
      const places = url.startsWith("file:") ? [fileURLToPath(url)] : folders.map((folder) => path.join(folder, name));
      const only = fromImport ? [".import.scss", ".import.sass"] : [];
      const found = places
        .flatMap((place) => filesOf(place, only))
        .find((file) => /\.(s[ac]ss|css)$/.test(file) && read(file) !== undefined);
      return found ? pathToFileURL(found) : null;
    },
    load(url: URL) {
      const syntax: "indented" | "css" | "scss" = /\.sass$/.test(url.pathname)
        ? "indented"
        : /\.css$/.test(url.pathname)
          ? "css"
          : "scss";
      return { contents: read(fileURLToPath(url)) ?? "", syntax };
    },
  };
}

const loadPathsOf = (app?: AngularApp): string[] =>
  (app?.options.stylePreprocessorOptions?.includePaths ?? []).map((one: string) => path.join(app?.base ?? "", one));

/** Of a tsconfig.app.json, which nothing else reads. */
const aliasesOf = (paths: Record<string, string[]> = {}, base = "") =>
  Object.entries(paths).flatMap(([name, targets]) => {
    const target = targets.map((one) => path.resolve(base, one)).find((one) => existsSync(one.split("*")[0] ?? ""));
    const [start = "", end] = name.split("*").map((part) => part.replace(/\W/g, "\\$&"));
    if (!target || !start) return [];
    const find = new RegExp(end === undefined ? `^${start}$` : `^${start}(.*)${end}$`);
    return [{ find, replacement: posix(target).replace("*", "$1") }];
  });

/** Angular takes a stylesheet from a package that does not export it, too. */
const inPackage =
  (root: string) =>
  (url: string, { containingUrl }: { containingUrl: URL | null }) => {
    const address = url.replace(/^~/, "");
    const from = containingUrl?.protocol === "file:" ? path.dirname(fileURLToPath(containingUrl)) : root;
    const folder = /^[@\w]/.test(address) && packageDirectory(packageNameOf(address), from);
    return folder ? pathToFileURL(path.join(folder, address.slice(packageNameOf(address).length))) : null;
  };

/** The function of a template has no place in the source itself, so a profile would show it in the file before. */
const placed =
  (ts: typeof tsc): tsc.TransformerFactory<tsc.SourceFile> =>
  (context) =>
  (source) => {
    const firstPlace = (node: tsc.Node): tsc.SourceMapRange | undefined => {
      const range = ts.getSourceMapRange(node);
      return range.source ? range : ts.forEachChild(node, firstPlace);
    };
    const visit = (node: tsc.Node): tsc.Node => {
      const isFunction = ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node);
      const place = isFunction && node.name?.text.includes("_Template") && node.body && firstPlace(node.body);
      if (place) ts.setSourceMapRange(node, place);
      return ts.visitEachChild(node, visit, context);
    };
    return ts.visitEachChild(source, visit, context);
  };
