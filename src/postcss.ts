import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin } from "vite";
import { importFile, importPackage, nearest, packageDirectory, readPackage, type Project } from "./project.js";
import { UserError } from "./types.js";

const CONFIGS = ["mjs", "js", "cjs", "ts", "mts"].map((ext) => `postcss.config.${ext}`);

/** Next.js accepts plugin names as strings, which Vite's own loader rejects; so the config is read here. */
export async function loadPostcss(project: Project): Promise<{ plugins: any[] } | undefined> {
  const file = nearest(project.root, CONFIGS, project);
  if (!file) return;
  const exported = await importFile(file).catch((error: Error) => {
    throw new UserError(`${path.basename(file)} cannot be loaded: ${error.message}`, { at: { file, line: 1 } });
  });
  const config = typeof exported === "function" ? await exported({ env: "production" }) : exported;
  const entries: unknown[] = Array.isArray(config.plugins)
    ? config.plugins
    : Object.entries(config.plugins ?? {}).filter(([, options]) => options !== false);
  const plugins = await Promise.all(
    entries.filter(Boolean).map(async (entry) => {
      const [name, options] = [entry].flat();
      if (typeof name !== "string") return entry;
      // Or a file inside a package, like `tailwindcss/nesting`.
      const inside = async () => createRequire(file).resolve(name, { paths: [project.root] });
      const plugin =
        (await importPackage(name, path.dirname(file))) ??
        (await importPackage(name, project.root)) ??
        (await inside().then(importFile, () => {}));
      if (!plugin) throw new Error(`postcss plugin "${name}" from ${path.basename(file)} is not installed`);
      return plugin(options === true ? undefined : options);
    }),
  );
  return { plugins };
}

/** Tailwind 4, wherever the project sets it up. As a PostCSS plugin it would come after Vite's import step, which drops every `@import` below other rules. */
export function tailwindPlugin({ root }: Project, notes: string[]): Plugin | undefined {
  const tailwind = packageDirectory("tailwindcss", root);
  if (!tailwind || Number.parseInt(readPackage(tailwind).version) < 4) return;
  return {
    name: "120fps:tailwind",
    enforce: "pre",
    async transform(css, id) {
      if (!/\.css$/.test(id) || !/@import\s+["']tailwindcss|@(tailwind|theme|apply|utility|reference)\b/.test(css))
        return null;
      const host = ["postcss", "vite"].map((name) => packageDirectory(`@tailwindcss/${name}`, root)).find(Boolean);
      const [node, oxide] = await Promise.all(
        ["node", "oxide"].map((name) => importPackage(`@tailwindcss/${name}`, host ?? root)),
      );
      if (!node || !oxide)
        return void notes.push(
          "Measured without Tailwind's utilities: none of its build packages, like @tailwindcss/postcss, is installed.",
        );
      const compiler = await node.compile(css, {
        base: path.dirname(id),
        from: id,
        shouldRewriteUrls: true,
        onDependency() {},
        // It knows no aliases, and what it leaves out it cannot compile either.
        customCssResolver: async (sheet: string, base: string) => {
          // Packages that export nothing but a stylesheet make it throw.
          const found = await this.resolve(sheet, path.join(base, "index.css")).catch(() => null);
          return found && /\.css$/.test(found.id) ? found.id : undefined;
        },
      });
      const found = compiler.root === "none" ? [] : [compiler.root ?? { base: root, pattern: "**/*" }];
      // Tailwind 4.0 calls them globs.
      const sources = [...found, ...(compiler.sources ?? compiler.globs)].map((source) => ({
        negated: false,
        ...source,
      }));
      return { code: compiler.build(new oxide.Scanner({ sources }).scan()), map: null };
    },
  };
}
