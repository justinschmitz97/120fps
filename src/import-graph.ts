import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { linesOf } from "./changes.js";
import { captured, isFile } from "./files.js";
import { readPackage } from "./packages.js";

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
  const keys = [file, ...(file.endsWith(".vue") ? [file.slice(0, -4)] : [])].map((own) => keyOf(own));
  const published = Object.entries(manifest?.exports ?? {})
    .filter(([, target]) => JSON.stringify(target).includes(`/${name}.`))
    .map(([subpath]) => keyOf(subpath));
  const names = [...keys, ...published].map((key) => `/${path.basename(key)}`);
  return [...keys, ...names, ...(isEntry ? [manifest.name] : [])];
}

/** Reads every source file once, whatever the number of changes. */
export function readImports(top: string) {
  const names = linesOf(top, "ls-files", "-co", "--exclude-standard", "--exclude=node_modules/");
  const read = (pattern: RegExp) =>
    names
      .filter((name) => pattern.test(name) && !/(^|\/)node_modules\//.test(name))
      .map((name) => path.join(top, name))
      .filter(isFile)
      .map((file): [string, string] => [file, readFileSync(file, "utf8")]);
  const sources = new Map(read(/\.([cm]?[jt]sx?|vue|css|s[ac]ss|less|html)$/));
  const importers = new Map<string, Set<string>>();
  const add = (key: string, importer: string) =>
    importers.get(key)?.add(importer) ?? importers.set(key, new Set([importer]));
  for (const [importer, source] of sources) {
    const isSheet = STYLES.test(importer);
    const directory = path.dirname(importer);
    for (const [quoted] of source.matchAll(/(?<=['"])[^'"\n]+(?=['"])/g)) {
      const specifier = quoted.replace(/\?.*/, "");
      // An address on the web.
      if (specifier.includes("//")) continue;
      const isPackage = !specifier.includes("/") || /^@[\w-]+\/[^/]+$/.test(specifier);
      const isRelative = specifier.startsWith(".") || ((isSheet || importer.endsWith(".html")) && isPackage);
      const target = isRelative ? path.resolve(directory, specifier) : specifier;
      const key = (name: string) => (isRelative ? name : `/${path.basename(name)}`);
      if (isPackage) add(specifier, importer);
      if (isPackage && !isRelative) continue;
      add(key(keyOf(target)), importer);
      // Sass leaves out the extension.
      if ((isSheet || importer.endsWith(".vue")) && !path.extname(specifier)) add(key(keyOf(target, true)), importer);
    }
  }
  const isAutoImporting = read(/(^|\/)package\.json$/).some(([, source]) =>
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

/** What a file exports: the name an auto-import gives it and the one it has there. */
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
    if (file.endsWith(".vue")) for (const tag of captured(source, /<([a-z][\w-]*)(?=[\s/>])/gi)) add(plain(tag), file);
    if (!STYLES.test(file)) for (const word of source.match(/\w+/g) ?? []) if (names.has(word)) add(`${word}()`, file);
  }
  return (file: string): string[] => {
    const [, below] =
      /.*[\\/]components[\\/](.*?)([\\/]index)?(\.(client|server|global))?\.(vue|[jt]sx)$/.exec(file) ?? [];
    if (!below) return isShared(file) ? namesIn(file).map((name) => `${name}()`) : [];
    // Its folders may stand in front of the name, and `Lazy` before them.
    const parts = ["Lazy", ...below.split(/[\\/]/)];
    const name = parts.pop()!;
    return parts.reduceRight((tags, part) => [...tags, ...tags.map((tag) => part + tag)], [name]).map(plain);
  };
}
