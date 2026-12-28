import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { AngularApp } from "./angular-app.js";
import { posix } from "./files.js";
import { packageDirectory, packageNameOf } from "./packages.js";

/** Finds what Sass imports by a name in these folders, for the old version: given only the folders, Sass reads the disk. */
export function sheetsIn(folders: string[], read: (file: string) => string | undefined) {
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

export const loadPathsOf = (app?: AngularApp): string[] =>
  (app?.options.stylePreprocessorOptions?.includePaths ?? []).map((one: string) => path.join(app?.base ?? "", one));

/** Of a tsconfig.app.json, which nothing else reads. */
export const aliasesOf = (paths: Record<string, string[]> = {}, base = "") =>
  Object.entries(paths).flatMap(([name, targets]) => {
    const target = targets.map((one) => path.resolve(base, one)).find((one) => existsSync(one.split("*")[0] ?? ""));
    const [start = "", end] = name.split("*").map((part) => part.replace(/\W/g, "\\$&"));
    if (!target || !start) return [];
    const find = new RegExp(end === undefined ? `^${start}$` : `^${start}(.*)${end}$`);
    return [{ find, replacement: posix(target).replace("*", "$1") }];
  });

/** Angular takes a stylesheet from a package that does not export it, too. */
export const inPackage =
  (root: string) =>
  (url: string, { containingUrl }: { containingUrl: URL | null }) => {
    const address = url.replace(/^~/, "");
    const from = containingUrl?.protocol === "file:" ? path.dirname(fileURLToPath(containingUrl)) : root;
    const folder = /^[@\w]/.test(address) && packageDirectory(packageNameOf(address), from);
    return folder ? pathToFileURL(path.join(folder, address.slice(packageNameOf(address).length))) : null;
  };
