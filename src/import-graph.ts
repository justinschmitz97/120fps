import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { isMarkup } from "./component-files.js";
import { captured, isFile } from "./files.js";
import { linesOf } from "./git.js";
import { packageDirectory, readPackage } from "./packages.js";

export const STYLES = /\.(css|s[ac]ss|less)$/;
const SCRIPT = /\.[cm]?[jt]sx?$/;

/** What a file and the imports that mean it have in common: no extension, no `index`, no underscore of Sass. */
export function keyOf(name: string, isSheet = STYLES.test(name)): string {
  const stem = isSheet ? name.replace(STYLES, "").replace(/(?<=[\\/])_(?=[^\\/]+$)/, "") : name.replace(SCRIPT, "");
  return stem.replace(/[\\/]index$/, "") + (isSheet ? ".css" : "");
}

/** The endings of imports that mean this file, and its own path for relative ones. */
function keysOf(file: string): string[] {
  const { dir, name } = path.parse(file);
  const directory = [dir, path.dirname(dir)].find((parent) => existsSync(path.join(parent, "package.json")));
  const manifest = directory ? readPackage(directory) : undefined;
  const isEntry = manifest?.name && (name === "index" || JSON.stringify(manifest).includes(`/${name}.`));
  // Vue files are imported with and without their extension.
  const keys = [file, ...(isMarkup(file) ? [path.join(dir, name)] : [])].map((own) => keyOf(own));
  const published = Object.entries(manifest?.exports ?? {})
    .filter(([, target]) => JSON.stringify(target).includes(`/${name}.`))
    .map(([subpath]) => keyOf(subpath));
  const names = [...keys, ...published].map((key) => `/${path.basename(key)}`);
  return [...keys, ...names, ...(isEntry ? [manifest.name] : [])];
}

/** `folder`: where its config is, for whose files it counts; `target`: the full path that `start`, which ends with a slash, stands for. */
interface Alias {
  folder: string;
  start: string;
  target: string;
}

/** `paths` of a tsconfig, and in other configs what stands behind `alias` and does not look like a word of the config. */
function aliasesIn(file: string, text: string): Alias[] {
  const folder = path.dirname(file);
  if (file.endsWith(".json")) {
    const { config } = ts.parseConfigFileTextToJson(file, text);
    const { paths = {}, baseUrl = "." } = config?.compilerOptions ?? {};
    return Object.entries<string[]>(paths).map(([pattern, [target = ""]]) => {
      const [start, meant] = [pattern, target].map((one) => one.replace(/\/?\*$/, ""));
      return { folder, start: `${start}/`, target: path.resolve(folder, baseUrl, meant ?? "") };
    });
  }
  const [, listed = ""] = text.split(/\balias\b/);
  const named = listed.matchAll(/(?:\bfind:\s*)?["']?([@~$#][\w/-]*)["']?\s*[:,]\s*[^"'`]*["'`]([^"'`]+)["'`]/g);
  // Vite takes `/src` from the root of the project.
  return [...named].map(([, start = "", target = ""]) => ({
    folder,
    start: `${start}/`,
    target: path.join(folder, target),
  }));
}
const CONFIG = /(^|\/)([jt]sconfig[^/]*\.json|(vite|webpack|next|nuxt|svelte|astro)[^/]*\.config\.[cm]?[jt]s)$/;

/** The path that a name like `@hooks/size` or `~lib` means by the closest config, unless it is an installed package. */
function aliased(specifier: string, importer: string, aliases: Alias[]): string[] {
  const name = `${specifier}/`;
  const [closest] = aliases
    .filter(({ folder, start }) => name.startsWith(start) && isBelow(folder, importer))
    .sort((a, b) => b.folder.length - a.folder.length || b.start.length - a.start.length);
  // `"@"` alone is a text.
  if (!closest || !/\w/.test(specifier) || packageDirectory(specifier, path.dirname(importer))) return [];
  return [keyOf(path.resolve(closest.target, name.slice(closest.start.length)))];
}
const isBelow = (folder: string, file: string) => file.startsWith(folder + path.sep);

/** Under which keys to look for what `importer` names with this. */
function keysFor(specifier: string, importer: string, aliases: Alias[]): string[] {
  // An address on the web.
  if (specifier.includes("//")) return [];
  const isSheet = STYLES.test(importer);
  const isPackage = !specifier.includes("/") || /^@[\w-]+\/[^/]+$/.test(specifier);
  const isRelative = specifier.startsWith(".") || ((isSheet || importer.endsWith(".html")) && isPackage);
  const own = isPackage ? [specifier] : [];
  if (isPackage && !isRelative) return [...own, ...aliased(specifier, importer, aliases)];
  const target = isRelative ? path.resolve(path.dirname(importer), specifier) : specifier;
  // Sass leaves out the extension.
  const isShort = (isSheet || isMarkup(importer)) && !path.extname(specifier);
  const keys = [keyOf(target), ...(isShort ? [keyOf(target, true)] : [])];
  return [...own, ...keys.map((name) => (isRelative ? name : `/${path.basename(name)}`))];
}

export function readImports(top: string) {
  const names = linesOf(top, "ls-files", "-co", "--exclude-standard", "--exclude=node_modules/");
  const read = (isWanted: (name: string) => boolean) =>
    names
      .filter((name) => isWanted(name) && !/(^|\/)node_modules\//.test(name))
      .map((name) => path.join(top, name))
      .filter(isFile)
      .map((file): [string, string] => [file, readFileSync(file, "utf8")]);
  const sources = new Map(read((name) => isMarkup(name) || /\.([cm]?[jt]sx?|css|s[ac]ss|less|html)$/.test(name)));
  const aliases = read((name) => CONFIG.test(name)).flatMap(([file, text]) => aliasesIn(file, text));
  const importers = new Map<string, Set<string>>();
  const add = (key: string, importer: string) =>
    importers.get(key)?.add(importer) ?? importers.set(key, new Set([importer]));
  for (const [importer, source] of sources)
    for (const [quoted] of source.matchAll(/(?<=['"])[^'"\n]+(?=['"])/g))
      for (const key of keysFor(quoted.replace(/\?.*/, ""), importer, aliases)) add(key, importer);
  const isAutoImporting = read((name) => /(^|\/)package\.json$/.test(name)).some(([, source]) =>
    /"(nuxt|unplugin-auto-import|unplugin-vue-components)"/.test(source),
  );
  const autoNames = isAutoImporting ? addAutoImports(sources, add) : () => [];
  const known = new Map<string, string[]>();
  const importersOf = (file: string) => {
    const found =
      known.get(file) ?? [...keysOf(file), ...autoNames(file)].flatMap((key) => [...(importers.get(key) ?? [])]);
    known.set(file, found);
    return found;
  };
  return { sources, importersOf };
}

export function exportsOf(file: string, source = readFileSync(file, "utf8")): [local: string, exported: string][] {
  const listed = captured(source, /^export \{([^}]*)\}/gm);
  const names = [
    ...captured(source, /^export (?:async )?(?:const|let|function|class) (\w+)/gm),
    ...captured(`${listed},`, /(\w+)\s*,/g),
    ...captured(source, /^export (default)\b/gm),
  ];
  // Nuxt names a default export after its file.
  const { dir, name } = path.parse(file);
  const own = (name === "index" ? path.basename(dir) : name).replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
  return names.map((exported) => [exported === "default" ? own : exported, exported]);
}

/** Nuxt and the unplugin pair make components and the exports of some folders known without an import. */
function addAutoImports(sources: Map<string, string>, add: (key: string, importer: string) => void) {
  const isShared = (file: string) =>
    SCRIPT.test(file) && /[\\/](composables|hooks|shared|stores|utils)[\\/]/.test(file);
  const namesIn = (file: string) => exportsOf(file, sources.get(file)).map(([local]) => local);
  const names = new Set([...sources.keys()].filter(isShared).flatMap(namesIn));
  const plain = (tag: string) => `<${tag.replaceAll("-", "").toLowerCase()}`;
  for (const [file, source] of sources) {
    if (isMarkup(file)) for (const tag of captured(source, /<([a-z][\w-]*)(?=[\s/>])/gi)) add(plain(tag), file);
    if (!STYLES.test(file)) for (const word of source.match(/\w+/g) ?? []) if (names.has(word)) add(`${word}()`, file);
  }
  return (file: string): string[] => {
    const [, below] =
      /.*[\\/]components[\\/](.*?)([\\/]index)?(\.(client|server|global))?\.(vue|[jt]sx)$/.exec(file) ?? [];
    if (!below) return isShared(file) ? namesIn(file).map((name) => `${name}()`) : [];
    // Its folders may stand in front of the name, and `Lazy` before them.
    const folder = path.dirname(below);
    const parts = ["Lazy", ...(folder === "." ? [] : folder.split(/[\\/]/))];
    const name = path.basename(below);
    return parts.reduceRight((tags, part) => [...tags, ...tags.map((tag) => part + tag)], [name]).map(plain);
  };
}
