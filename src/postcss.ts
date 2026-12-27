import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin, Rollup } from "vite";
import { firstExisting, nearest, posix } from "./files.js";
import { importFile, importPackage, packageDirectory, readPackage } from "./packages.js";
import type { Project } from "./types.js";

const CONFIGS = ["mjs", "js", "cjs", "ts", "mts"].map((ext) => `postcss.config.${ext}`);

/** Next.js accepts plugin names as strings, which Vite's own loader rejects; so the config is read here. */
export async function loadPostcss(project: Project): Promise<{ plugins: any[] } | undefined> {
  const file = nearest(project.root, CONFIGS, project);
  if (!file) return;
  const config = await importFile(file)
    .then((exported) => (typeof exported === "function" ? exported({ env: "production" }) : exported))
    .catch((error) => Promise.reject(new Error(`${path.basename(file)} fails: ${error.message}`)));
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

/** @nuxtjs/tailwindcss gives Tailwind 3 to an app with no PostCSS config, and even with no stylesheet of its own. */
export function nuxtTailwind({ root }: Project, component: string) {
  const host = packageDirectory("@nuxtjs/tailwindcss", root);
  const tailwind = host && packageDirectory("tailwindcss", host);
  if (!tailwind || Number.parseInt(readPackage(tailwind).version) > 3) return;
  const own = firstExisting(root, ["assets/css/tailwind.css", "app/assets/css/tailwind.css"]);
  const postcss = async () => {
    const file = firstExisting(root, ["tailwind.config.ts", "tailwind.config.js"]);
    // Tailwind's own loader reads more TypeScript than Node does.
    const config = file ? (await importFile(path.join(tailwind, "loadConfig.js")))(file) : {};
    const scanned = ["", "app/"].flatMap((folder) =>
      ["{components,layouts,pages,composables,plugins,utils}/**/*", "{app,error}"].map(
        (name) => `${posix(root)}/${folder}${name}.{vue,js,jsx,mjs,ts,tsx}`,
      ),
    );
    const content = [config.content?.files ?? config.content ?? [], scanned, posix(component)].flat();
    return { plugins: [(await importPackage("tailwindcss", host))({ ...config, content })] };
  };
  return { sheet: own ?? path.join(tailwind, "tailwind.css"), postcss };
}

/** By project, file and source: each takes a search through the whole project, and a run builds many times. */
const compiled = new Map<string, Promise<string | undefined>>();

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
      const key = [root, id, css].join("\0");
      const sheet = compiled.get(key) ?? compileSheet(css, id, root, (...asked) => this.resolve(...asked));
      compiled.set(key, sheet);
      const code = await sheet;
      if (code !== undefined) return { code, map: null };
      notes.push(
        "Measured without Tailwind's utilities: none of its build packages, like @tailwindcss/postcss, is installed.",
      );
    },
  };
}

async function compileSheet(css: string, id: string, root: string, resolve: Rollup.PluginContext["resolve"]) {
  const host = ["postcss", "vite"].map((name) => packageDirectory(`@tailwindcss/${name}`, root)).find(Boolean);
  const [node, oxide] = await Promise.all(
    ["node", "oxide"].map((name) => importPackage(`@tailwindcss/${name}`, host ?? root)),
  );
  if (!node || !oxide) return;
  const compiler = await node.compile(css, {
    base: path.dirname(id),
    from: id,
    shouldRewriteUrls: true,
    onDependency() {},
    // It knows no aliases, and what it leaves out it cannot compile either.
    customCssResolver: async (sheet: string, base: string) => {
      // Packages that export nothing but a stylesheet make it throw.
      const found = await resolve(sheet, path.join(base, "index.css")).catch(() => null);
      return found && /\.css$/.test(found.id) ? found.id : undefined;
    },
  });
  const found = compiler.root === "none" ? [] : [compiler.root ?? { base: root, pattern: "**/*" }];
  // Tailwind 4.0 calls them globs.
  const sources = [...found, ...(compiler.sources ?? compiler.globs)].map((source) => ({
    negated: false,
    ...source,
  }));
  return compiler.build(new oxide.Scanner({ sources }).scan()) as string;
}
