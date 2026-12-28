import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Project } from "./types.js";

export const isFile = (name: string) => existsSync(name) && statSync(name).isFile();

export const contentOf = (file: string) => (isFile(file) ? readFileSync(file, "utf8") : undefined);

/** Files only: a folder can be called `pdf.js` too. */
export const filesIn = (directory: string, pattern: string, exclude = (_name: string) => false): string[] =>
  globSync(pattern, { cwd: directory, exclude })
    .map((name) => path.join(directory, name))
    .filter(isFile);

export const sourceFiles = (pattern: string, directory: string): string[] =>
  filesIn(directory, pattern, (inner) => /^(node_modules|dist|build|\..+)$/.test(path.basename(inner)));

export const SCRIPT = ["tsx", "ts", "jsx", "js", "mts", "mjs"];

/** Where the code that runs in the page lies. */
export const RUNTIME = path.join(path.dirname(fileURLToPath(import.meta.url)), "runtime");

export const posix = (file: string) => file.replaceAll("\\", "/");
export const pathIn = (root: string, file: string) => posix(path.relative(root, file));

/** A path as an import of generated code names it. */
export const quotedPath = (file: string) => JSON.stringify(posix(file));

/** Without what a bundler puts behind it. */
export const pathOf = (id: string) => id.replace(/\?.*/s, "");

/** Ids of all but the files of packages. */
export const OWN = /^(?!.*[\\/]node_modules[\\/])/;

/** A hook that the bundler calls only where it has something to do: thousands of calls for nothing are a fifth of the work of a build. */
export const onlyFor = <Handler>(filter: { id?: RegExp | RegExp[]; code?: string }, handler: Handler) => ({
  filter,
  handler,
});

export const packageOf = (id: string) => posix(id).match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];

export const captured = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].flatMap(([, found]) => found ?? []);

export function firstExisting(directory: string, names: string[], test: (file: string) => boolean = existsSync) {
  return names.map((name) => path.join(directory, name)).find((file) => test(file));
}

export function ancestors(directory: string): string[] {
  const parent = path.dirname(directory);
  return parent === directory ? [directory] : [directory, ...ancestors(parent)];
}

export const foldersUpTo = (top: string, from: string) =>
  ancestors(from).filter((directory) => !path.relative(top, directory).startsWith(".."));

/** The first of these names in `from` or above it, up to the workspace root. */
export function nearest(from: string, names: string[], { workspace }: Pick<Project, "workspace">): string | undefined {
  return foldersUpTo(workspace, from)
    .map((directory) => firstExisting(directory, names))
    .find(Boolean);
}

/** The address of a file in Next's `app` or `pages`, and every parameter the project's routes have. */
export function routeOf(file: string, root: string) {
  const [, router, inside = ""] = pathIn(root, file).match(/^(?:src\/)?(app|pages)\/(.*)/) ?? [];
  const folder = inside.replace(router === "app" ? /[^/]*$/ : /(index)?\.\w+$/, "");
  const segments = folder.split("/").filter((segment) => segment && !/^[(@_]/.test(segment));
  const params = globSync("{,src/}{app,pages}/**/[[]*", { cwd: root }).flatMap((route) => {
    const [, rest, name] = path.basename(route).match(/^\[+(\.{3})?([\w-]+)/) ?? [];
    return name ? [[name, rest ? ["1"] : /^(lang|locale)$/.test(name) ? "en" : "1"]] : [];
  });
  const address = segments.join("/").replace(/\[(lang|locale)\]|\[[^/]+/g, (_, language) => (language ? "en" : "1"));
  return { path: `/${address}`, params: Object.fromEntries(params) };
}
