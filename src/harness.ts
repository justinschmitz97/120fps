import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin, Rollup } from "vite";
import { isMarkup, modulesAt } from "./component-files.js";
import { oldSource } from "./old-files.js";
import {
  contentOf,
  firstExisting,
  isFile,
  onlyFor,
  OWN,
  packageOf,
  pathIn,
  pathOf,
  posix,
  RUNTIME,
  quotedPath,
} from "./files.js";
import { exposing } from "./made-up-data.js";
import { installing, packageDirectory, packageNameOf, readPackage } from "./packages.js";
import { jsonError } from "./syntax.js";
import { noteProgress } from "./progress.js";
import { mappedPaths } from "./project.js";
import { allProviders, shellId } from "./providers.js";
import { NothingToMeasure, type BundleInput, type Import, type Overlay, type Project } from "./types.js";

/** For each module the project file that leads to it and what that file imports for it. */
export type Reachable = Map<string, { importer: string; through: string }>;

export const ENTRY = "\0virtual:120fps";
const STYLE = "virtual:120fps-style-";
const EMPTY = "\0empty:120fps";
const MISSING = "\0missing:";
/** What the router loads for an address, which is the whole app when its providers include the router. */
const ROUTE_PAGE = /\(\)\s*=>\s*import\([^()]*\)/g;
const ROUTE_TABLE = /\bRouteRecordRaw\b|\bcreateRouter\(|\bcomponent:\s*(async\s*)?\(\)\s*=>\s*import\(/;

export function harnessPlugin(
  input: BundleInput,
  styles: Import[],
  reachable: Reachable,
  notes: string[],
  modules: string[] = [],
): Plugin {
  const { file, project, overlay, frame } = input;
  const shells = new Map([...(input.shell ?? [])].map(([from, code]) => [shellId(from), code]));
  if (frame) shells.set(frame.id, frame.source);
  if (input.together) shells.set(input.together.id, input.together.code);
  const showsPages = /router-?view/i.test(overlay?.get(file) ?? readFileSync(file, "utf8"));
  return {
    name: "120fps",
    enforce: "pre",
    async resolveId(id, importer, options) {
      // Files of packages never get to the hooks of the plugins below.
      noteProgress();
      if (id === ENTRY || shells.has(id)) return id;
      const style = id.startsWith(STYLE) && styles[Number(id.slice(STYLE.length))];
      if (style) return resolveStyle(this, style, project, notes);
      if (importer === ENTRY) return resolveForEntry(this, id, input);
      const { kind } = options as { kind?: string };
      // Not found here may still be found below; what nothing finds fails the build.
      const find: Find = (target, kind) => this.resolve(target, importer, { kind } as object).catch(() => null);
      if (!importer) return null;
      if (id === "react-native") {
        const inPackage = pathIn(project.workspace, project.root);
        const fix = `To measure it as it runs on the web, install react-native-web${inPackage && ` in ${inPackage}`}.`;
        const why = `${path.basename(importer)} uses React Native, which runs in no browser by itself.`;
        throw new NothingToMeasure(why, { fix });
      }
      if (importer.includes("node_modules") && kind === "require-call")
        return (await find(id, kind)) ?? `${MISSING}${id}`;
      return resolveSource(find, id, path.normalize(importer), input, modules);
    },
    load: onlyFor({ id: [OWN, /^\0/] }, (id: string) => {
      if (id === ENTRY) return entrySource(input, styles.length);
      if (id === EMPTY) return "";
      // Usually an optional package, required inside a try.
      if (id.startsWith(MISSING)) return `throw new Error("Cannot find module '${id.slice(MISSING.length)}'");`;
      const shell = shells.get(id);
      if (shell) return { code: shell, ...(/\.js\?/.test(id) && { moduleType: "jsx" }) };
      return oldSource(id, overlay) ?? withSourceMap(id, project);
    }),
    generateBundle() {
      const queue = [...this.getModuleIds()]
        .filter((id) => posix(id) === posix(file))
        .map((id) => ({ id, importer: id, through: id }));
      for (const { id, ...origin } of queue) {
        if (reachable.has(id)) continue;
        reachable.set(id, origin);
        for (const next of this.getModuleInfo(id)?.importedIds ?? [])
          queue.push({ id: next, ...(packageOf(id) ? origin : { importer: id, through: packageOf(next) ?? next }) });
      }
    },
    transform: onlyFor({ id: input.data?.length ? /./ : [OWN, /\.json$/] }, (code: string, id: string) => {
      const broken =
        /\.json$/.test(id) && !/^\s*(export|import|const|var|let|module)\b/.test(code) && jsonError(id, code);
      if (broken) throw broken;
      const exports = exposing(posix(id), code, input.data);
      const isRouteTable = !showsPages && ROUTE_TABLE.test(code);
      if (!exports && !isRouteTable) return null;
      const shown = isRouteTable ? code.replace(ROUTE_PAGE, "async () => ({ render: () => null })") : code;
      return { code: `${shown}\n${exports}`, map: null };
    }),
  };
}

type Find = (target: string, kind?: string) => Promise<Rollup.ResolvedId | null>;

async function resolveStyle(
  context: Rollup.PluginContext,
  { specifier, importer }: Import,
  project: Project,
  notes: string[],
) {
  const found = await context.resolve(specifier, importer);
  const file = pathOf(found?.id ?? "");
  // An alias becomes a path, file or not, and keeps the name. A plugin that makes a sheet up changes it.
  const isMadeUp = path.basename(file) !== path.basename(specifier);
  if (found && (isMadeUp || existsSync(file) || !posix(file).startsWith(posix(project.workspace)))) return found;
  const { fix = "Is it built?" } = installing(specifier, project, path.dirname(importer));
  notes.push(`Measured without ${specifier}, which does not resolve. ${fix}`);
  return EMPTY;
}

async function resolveForEntry(context: Rollup.PluginContext, id: string, { file, project }: BundleInput) {
  if (path.isAbsolute(id)) return id;
  const isOdd = () => versionOf("react-dom", project.root) !== versionOf("react", project.root);
  if (/^react-dom\b/.test(id) && isOdd()) return fromWorkspace(id, project);
  const found = await context.resolve(id, file);
  // The project's alias for a package has been applied once already and may match its own result.
  const isFound = found && path.isAbsolute(found.id);
  if (isFound) return found;
  // What a made-up value needs may be a package that pnpm keeps for others.
  const hidden = packageDirectory(packageNameOf(id), project.root);
  const inHidden = () => hidden && context.resolve(id, path.join(hidden, "package.json"));
  return (await context.resolve(id, ENTRY)) ?? (await inHidden()) ?? fromWorkspace(id, project);
}

/** For the project's own files what Vite does not know: old places, aliases of frameworks, packages that are not built. */
async function resolveSource(
  find: Find,
  id: string,
  importer: string,
  { project, overlay }: BundleInput,
  modules: string[],
) {
  const origin = overlay?.origin(importer) ?? importer;
  if (origin !== importer && id.startsWith(".")) id = posix(path.resolve(path.dirname(origin), id));
  const isBare = /^[@\w]/.test(id);
  const isAliased = /^[@~]\//.test(id);
  // Frameworks may write this alias only into a tsconfig they generate, and webpack may look for packages in `app`.
  const folders = isAliased || /^\w[\w-]*\//.test(id) ? ["src", "app", "."] : [];
  // The shims have something to say about server-only.
  const isOthers = importer.includes("node_modules") || /^(virtual:|server-only$)/.test(id) || !(isBare || overlay);
  if (!isAliased && isOthers) return null;
  const inside = isAliased ? id.slice(2) : id;
  const places = [...(isBare ? modules : []), ...folders.map((name) => path.join(project.root, name))];
  for (const target of [id, ...places.map((folder) => path.join(folder, inside))]) {
    const found = await find(target);
    if (found) return found;
  }
  return (overlay && deletedFile(id, importer, overlay)) ?? (isBare ? sourceOf(id, importer) : undefined);
}

/** Build output of the repository itself brings its source map, so that findings name the source. */
function withSourceMap(id: string, { workspace }: Project) {
  if (!/\.[mc]?jsx?$/.test(id) || id.includes("node_modules") || !posix(id).startsWith(posix(workspace))) return;
  const code = contentOf(id) ?? "";
  const [, map] = code.match(/\/\/# sourceMappingURL=(\S+)\s*$/) ?? [];
  try {
    const [, inline] = map?.split(";base64,") ?? [];
    const text = inline ? Buffer.from(inline, "base64") : map && readFileSync(path.resolve(path.dirname(id), map));
    return text && { code, map: JSON.parse(String(text)) };
  } catch {
    // Not there, half written, or a pointer to where Git keeps the real one.
  }
}

/** The old version may import a file that is gone by now. An alias has been replaced by its path here. */
function deletedFile(id: string, importer: string, overlay: Overlay): string | undefined {
  const targets =
    id.startsWith(".") || path.isAbsolute(id) ? [path.resolve(path.dirname(importer), id)] : mappedPaths(id, importer);
  const file = targets.flatMap(modulesAt).find((name) => !existsSync(name) && typeof overlay.get(name) === "string");
  return file && posix(file);
}

const versionOf = (name: string, from: string) => readPackage(packageDirectory(name, from) ?? from).version;

/** React for a package that only lists it as a peer: a copy the workspace installed, for react-dom one that fits its React. */
function fromWorkspace(id: string, { root, workspace }: Project): string | null {
  const [name = ""] = id.split("/");
  const copies = globSync(`{,*/*/}node_modules/{,.pnpm/${name}@*/node_modules/}${name}`, { cwd: workspace });
  const from = [...copies.map((copy) => path.join(workspace, copy, "../..")), root];
  const fitting = from.find((copy) => versionOf(name, copy) === versionOf("react", root));
  const directory = packageDirectory(name, fitting ?? from[0] ?? root);
  return directory ? path.join(directory, `${id.slice(name.length + 1) || "index"}.js`) : null;
}

/** A workspace sibling whose declared entry is not built yet: use its sources. */
function sourceOf(id: string, importer: string): string | undefined {
  const packageName = packageNameOf(id);
  const subpath = id.slice(packageName.length + 1);
  const directory = packageDirectory(packageName, path.dirname(importer));
  // The tsconfig.base.json of Nx, for a library without one of its own.
  if (!directory) return firstExisting("", mappedPaths(id, importer).flatMap(modulesAt), isFile);
  const { source, module, main, types } = readPackage(directory);
  // What a build would write, like dist/index.mjs, has its source under src.
  const built = `src/${subpath.replace(/^(dist|build|lib)\//, "").replace(/\.[mc]?js$/, "")}`;
  const stems = subpath
    ? [built, built.replace(/css$/, "scss"), subpath]
    : [source, module, main, types, "src/index"].filter(Boolean).flatMap((entry: string) => {
        const stem = entry.replace(/^\.\//, "").replace(/(\.d)?\.\w+$/, "");
        return [stem, ...["src", "source"].map((folder) => stem.replace(/^[^/]+/, folder))];
      });
  return firstExisting(directory, stems.flatMap(modulesAt), isFile);
}

function entrySource(input: BundleInput, styleCount: number): string {
  const { file, project, exportName, setup, stories, sidecar, libraries, frame } = input;
  const { id, imports, given } = project.framework;
  const providers = allProviders(input);
  // The setup file first: it may define what a module reads as soon as it is loaded.
  const parts = Object.entries({ setup, module: file, stories, sidecar }).filter(([, target]) => target);
  const name = JSON.stringify(exportName);
  const fields = [
    given(project),
    // Without JSX, runtimes need no more than the component, and the bundle leaves out what only other exports use.
    project.framework.h && !isMarkup(file) ? `module: { default: module[${name}] ?? module.default }` : "module",
    ...parts.flatMap(([part]) => (part === "module" ? [] : part)),
    `exportName: ${name}`,
    `libraries: { ${libraries.map((library, index) => `${quotedPath(library)}: library${index}`).join(", ")} }`,
    `providers: [${providers.map(({ wrap }) => wrap).join()}]`,
  ];
  // Packages compiled for old browsers count on it as a global, and Babel adds it to them in the app's build.
  const regenerator = !project.viteConfig && packageDirectory("regenerator-runtime", project.root);
  return [
    regenerator ? `import ${quotedPath(path.join(regenerator, "runtime.js"))};` : "",
    ...Array.from({ length: styleCount }, (_, index) => `import "${STYLE}${index}";`),
    ...parts.map(([part, target]) => `import * as ${part} from ${quotedPath(target ?? "")};`),
    ...providers.map(({ imports }) => imports),
    ...libraries.map((library, index) => `import * as library${index} from ${quotedPath(library)};`),
    imports,
    `import { start } from ${quotedPath(path.join(RUNTIME, `${id}.js`))};`,
    `await start({ ${fields.join(", ")} });`,
    // What a layout imports may be part of this file, so it is not awaited, and what it throws is not the component's fault.
    frame?.without
      ? `import("${frame.id}").catch(() => __fps.notes.push(${JSON.stringify(frame.without)})).then(() => (__fps.ready = true));`
      : `${frame ? `import "${frame.id}";` : ""} __fps.ready = true;`,
  ].join("\n");
}
