import { globSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Plugin, ResolvedConfig, Rollup } from "vite";
import { ancestors, contentOf, filesIn } from "./files.js";
import { hashOf, Kept } from "./kept.js";
import { packageDirectory, readPackage } from "./packages.js";
import { VERSION } from "./report.js";

interface Sheet {
  result: Rollup.TransformResult;
  /** What it was made of, and when each of it last changed. */
  files: Map<string, number | undefined>;
}

interface KeptSheet {
  result: Rollup.TransformResult;
  files: string[];
  state: string;
}
const kept = new Kept<KeptSheet>("sheets", 20 * 2 ** 20);

/** What decides about every sheet of a project besides the sheet; undefined where a function or a plugin may read what nobody knows of. */
function settingOf({ root, css, resolve }: ResolvedConfig): string | undefined {
  const { plugins = [] } = typeof css.postcss === "object" ? css.postcss : {};
  const prefixers = plugins.map((one) => one as { postcssPlugin?: string; options?: object });
  const names = "{package.json,.browserslistrc,.postcssrc*,postcss.config.*}";
  const around = ancestors(root).flatMap((folder) => filesIn(folder, names));
  const texts = around.map((file) => readFileSync(file, "utf8"));
  const isKnown =
    typeof css.postcss === "object"
      ? prefixers.every(({ postcssPlugin }) => postcssPlugin === "autoprefixer")
      : !around.some(
          (file, index) => /postcss(rc|\.config)/.test(file) || /"postcss"\s*:\s*\{/.test(texts[index] ?? ""),
        );
  let hasFunction = false;
  const options = JSON.stringify(css.preprocessorOptions, (_, value: unknown) => {
    hasFunction ||= typeof value === "function";
    return value;
  });
  if (!isKnown || hasFunction) return;
  const aliases = resolve.alias.map(({ find, replacement }) => [String(find), replacement]);
  const tools = ["sass", "sass-embedded", "less", "autoprefixer", "browserslist", "caniuse-lite"].map((name) => {
    const directory = packageDirectory(name, root);
    return directory && readPackage(directory).version;
  });
  const { BROWSERSLIST } = process.env;
  const given = [options, aliases, css.transformer, prefixers.map((one) => one.options), BROWSERSLIST];
  return JSON.stringify([VERSION, tools, root, given, texts]);
}

/** Also of the folders around them and those that are searched, where a new file may come to stand in front of one of these. */
function stateOf(files: string[], { root, css }: ResolvedConfig): string {
  type Searching = { loadPaths?: string[]; includePaths?: string[]; paths?: string[] };
  const options = Object.values(css.preprocessorOptions ?? {}) as Searching[];
  const searched = options.flatMap((one) =>
    [one.loadPaths, one.includePaths, one.paths].flatMap((given) => given ?? []),
  );
  const folders = new Set([
    ...files.map((file) => path.dirname(file)),
    ...searched.map((one) => path.resolve(root, one)),
  ]);
  return hashOf([...files.map(contentOf), ...[...folders].flatMap((cwd) => globSync("*", { cwd }).sort())].join("\0"));
}

const timeOf = (file: string) => statSync(file, { throwIfNoEntry: false })?.mtimeMs;
const sheets = new Map<string, Sheet>();
/** With the names of partials, which are no modules, for whoever asks what is on the page. */
const withParts = (result: Rollup.TransformResult, { files }: Pick<Sheet, "files">) =>
  result && typeof result === "object" ? { ...result, meta: { parts: [...files.keys()] } } : result;

/** For a process that stays open: a sheet with the classes that Tailwind found in the project lacks those of a file that is new. */
export function forgetSearched(): void {
  for (const [key, { files }] of sheets)
    if ([...files.keys()].some((file) => !/\.(css|s[ac]ss|less)$/.test(file))) sheets.delete(key);
}

/** Sass needs seconds for the stylesheets of a design system, which are the same for each component of an app. */
export const sheetsOnce: Plugin = {
  name: "120fps:sheets",
  configResolved(config) {
    const { plugins, root, css } = config;
    const transform = plugins.find(({ name }) => name === "vite:css")?.transform;
    if (typeof transform !== "object") return;
    const { handler } = transform;
    let setting: string | undefined | false = false;
    transform.handler = async function (code, id, ...rest) {
      const files: Sheet["files"] = new Map();
      // Tailwind searches the project for classes, and the names of a CSS module are kept elsewhere.
      const isKept = /(?<!\.module)\.(s[ac]ss|less)$/.test(id) && !/@(tailwind|apply|theme)\b/.test(code);
      const context = new Proxy(this, {
        get(target, name) {
          if (name === "addWatchFile") return (file: string) => files.set(file, isKept ? timeOf(file) : undefined);
          const value: unknown = Reflect.get(target, name, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      if (!isKept) return withParts(await handler.call(context, code, id, ...rest), { files });
      const key = JSON.stringify([root, id, code, css.preprocessorOptions]);
      const known = sheets.get(key);
      if (known && [...known.files].every(([file, time]) => timeOf(file) === time))
        return withParts(known.result, known);
      if (setting === false) setting = settingOf(config);
      const place = setting && hashOf([setting, this.meta.viteVersion, id, code].join("\0"));
      const before = place && !known ? kept.get(place) : undefined;
      if (before && stateOf(before.files, config) === before.state) {
        const sheet = { result: before.result, files: new Map(before.files.map((file) => [file, timeOf(file)])) };
        sheets.set(key, sheet);
        return withParts(sheet.result, sheet);
      }
      const start = Date.now();
      const result = await handler.call(context, code, id, ...rest);
      // Edited since then, and nobody knows whether before or after it was read.
      const isEdited = [...files.values()].some((time = 0) => time >= start);
      // The files that it links to belong to this one build.
      if (typeof result === "object" && !isEdited && !/__VITE_/.test(String(result?.code))) {
        sheets.set(key, { result, files });
        const names = [...files.keys()];
        const isPlain = names.every((file) => /\.(css|s[ac]ss|less)$/.test(file));
        if (place && isPlain) kept.set(place, { result, files: names, state: stateOf(names, config) });
      }
      return withParts(result, { files });
    };
  },
};
