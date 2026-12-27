import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts = require("typescript");
import { isMarkup } from "./component-files.js";
import { filesIn, pathIn, posix } from "./files.js";
import { loaderData } from "./made-up-data.js";
import { packageDirectory } from "./packages.js";
import type { BundleInput, Provider } from "./types.js";

/** One that goes around without a word. */
export function silent(imports: string, wrap: string): Provider {
  return { from: "", imports, wrap };
}

const expoRoutes = (root: string) =>
  filesIn(root, "{,src/}app/**/*.{tsx,jsx,js}")
    .map((file) => `./${pathIn(root, file).replace(/^(src\/)?app\//, "")}`)
    .filter((file) => !/_layout\.|\+(html|api)\b/.test(file));

const TEXT_FILES =
  "{,src/,app/,public/,i18n/,src/i18n/}{locales,messages,lang,translations}/en{,-US}{,/*}.{json,yml,yaml}";

/** The texts of the default language, where apps keep them: one file, or one for each namespace. */
export function defaultTexts(root: string): object | undefined {
  // YAML with the package that the project's build reads it with.
  const yaml = ["yaml", "js-yaml"].map((name) => packageDirectory(name, root)).find(Boolean);
  const read = yaml && createRequire(import.meta.url)(yaml);
  const texts = filesIn(root, TEXT_FILES)
    .sort()
    .flatMap((file) => {
      try {
        const isJson = file.endsWith(".json");
        const { config } = isJson ? ts.readConfigFile(posix(file), ts.sys.readFile) : {};
        const text = config ?? (read?.parse ?? read?.load)(readFileSync(file, "utf8"));
        return [[path.parse(file).name, text] as const];
      } catch {
        // YAML that is broken, or that nothing here can read.
        return [];
      }
    });
  const [[name, first] = []] = texts;
  if (name !== undefined) return /^en(-US)?$/.test(name) ? first : Object.fromEntries(texts);
}

/** In the entry's folder, so that its relative imports resolve; plugins for components only look at names like `.vue`. */
export const shellId = (file: string) =>
  posix(isMarkup(file) ? path.join(path.dirname(file), `120fps-shell${path.extname(file)}`) : `${file}?120fps-shell`);

/** With the app's own ones, the entry's outermost. */
export function allProviders(input: BundleInput): Provider[] {
  const { project, shell, providers, overlay, data = [] } = input;
  const shells = [...(shell?.keys() ?? [])].map((file, index) =>
    isMarkup(file)
      ? silent(`import shell${index} from ${JSON.stringify(shellId(file))};`, `(app, around) => around(shell${index})`)
      : silent(`import { __wrap as shell${index} } from ${JSON.stringify(shellId(file))};`, `shell${index}`),
  );
  // An old version may not have the module of a context yet.
  const known = data.filter(({ exposes }) => !exposes || overlay?.get(path.normalize(exposes.file)) !== null);
  return project.framework.arrange({ shells, providers, data: known }, input);
}

export function addKnownProvider(message: string, { project, file, providers }: BundleInput): Provider[] | undefined {
  const { known: all } = project.framework;
  for (const { when, ...known } of all) {
    const [, from = ""] = known.imports.match(/ from "((?:@[^/]+\/)?[^/"]+)/) ?? [];
    const others = providers.filter((present) => present.from !== from);
    // One of the app's that was added after it may need it, too.
    const isMissing =
      others.length === providers.length || !all.some(({ imports }) => imports === providers[0]?.imports);
    if (!when.test(message) || !isMissing || !packageDirectory(from, path.dirname(file))) continue;
    const texts = known.wrap.includes("TEXTS") ? defaultTexts(project.root) : undefined;
    // TanStack Router: the route that the component names, else the front page.
    const [, route = "/"] = readFileSync(file, "utf8").match(/(?:getRouteApi\(|\bfrom:\s*)["'](\/[^"']*)/) ?? [];
    const values: Record<string, () => string> = {
      TEXTS: () => JSON.stringify(texts ?? {}),
      PATH: () => JSON.stringify(route),
      ROUTES: () => JSON.stringify(["./_layout.tsx", ...expoRoutes(project.root)]),
      LOADED: () => `((any) => (${loaderData(file, project) ?? 'any("loader")'}))(anyData)`,
    };
    // In one go, since a text of the app may hold such a word, too.
    const wrap = known.wrap.replace(/TEXTS|PATH|ROUTES|LOADED/g, (word) => values[word]?.() ?? word);
    const without = /LoaderData/.test(message) ? "your loader's data" : texts ? undefined : known.without;
    return [{ ...known, from, wrap, without }, ...others];
  }
}
