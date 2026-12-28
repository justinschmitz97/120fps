import { statSync } from "node:fs";
import type { Plugin, Rollup } from "vite";

interface Sheet {
  result: Rollup.TransformResult;
  /** What it was made of, and when each of it last changed. */
  files: Map<string, number | undefined>;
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
  configResolved({ plugins, root, css }) {
    const transform = plugins.find(({ name }) => name === "vite:css")?.transform;
    if (typeof transform !== "object") return;
    const { handler } = transform;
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
      const start = Date.now();
      const result = await handler.call(context, code, id, ...rest);
      // Edited since then, and nobody knows whether before or after it was read.
      const isEdited = [...files.values()].some((time = 0) => time >= start);
      // The files that it links to belong to this one build.
      if (typeof result === "object" && !isEdited && !/__VITE_/.test(String(result?.code)))
        sheets.set(key, { result, files });
      return withParts(result, { files });
    };
  },
};
