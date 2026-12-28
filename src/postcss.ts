import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin, Rollup } from "vite";
import { firstExisting, nearest, posix } from "./files.js";
import { importFile, importPackage, packageDirectory, readPackage } from "./packages.js";
import { whileLoading } from "./stale.js";
import { UserError, type BundleInput, type Overlay, type Project } from "./types.js";

const CONFIGS = ["mjs", "js", "cjs", "ts", "mts"].map((ext) => `postcss.config.${ext}`);

export function brokenConfig(file: string, reason: string): UserError {
  const name = path.basename(file);
  return new UserError(`${name} fails: ${reason}`, { kind: "build", fix: `Correct ${name}, then measure again.` });
}

/** Next.js accepts plugin names as strings, which Vite's own loader rejects; so the config is read here. */
export async function loadPostcss({ project, overlay }: BundleInput): Promise<{ plugins: any[] } | undefined> {
  const file = nearest(project.root, CONFIGS, project);
  if (!file) return;
  const config = await importFile(file)
    .then((exported) => (typeof exported === "function" ? exported({ env: "production" }) : exported))
    .catch((error) => Promise.reject(brokenConfig(file, error.message)));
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
      if (name === "tailwindcss" && overlay && !Object.keys(options ?? {}).length)
        return plugin(await tailwind3Config(project, [], overlay));
      return plugin(options === true ? undefined : options);
    }),
  );
  return { plugins };
}

/** @nuxtjs/tailwindcss gives Tailwind 3 to an app with no PostCSS config, and even with no stylesheet of its own. */
export function nuxtTailwind({ file: component, project, overlay }: BundleInput) {
  const { root } = project;
  const host = packageDirectory("@nuxtjs/tailwindcss", root);
  const tailwind = host && packageDirectory("tailwindcss", host);
  if (!tailwind || Number.parseInt(readPackage(tailwind).version) > 3) return;
  const own = firstExisting(root, ["assets/css/tailwind.css", "app/assets/css/tailwind.css"]);
  const postcss = async () => {
    const scanned = ["", "app/"].flatMap((folder) =>
      ["{components,layouts,pages,composables,plugins,utils}/**/*", "{app,error}"].map(
        (name) => `${posix(root)}/${folder}${name}.{vue,js,jsx,mjs,ts,tsx}`,
      ),
    );
    const config = await tailwind3Config(project, [...scanned, posix(component)], overlay, tailwind);
    return { plugins: [(await importPackage("tailwindcss", host))(config)] };
  };
  return { sheet: own ?? path.join(tailwind, "tailwind.css"), postcss };
}

/** The project's own, with more to search for classes: the old version may have some that are gone from the files. */
async function tailwind3Config(
  { root }: Project,
  scanned: string[],
  overlay: Overlay | undefined,
  tailwind = packageDirectory("tailwindcss", root) ?? "",
) {
  const names = ["ts", "js", "cjs", "mjs"].map((extension) => `tailwind.config.${extension}`);
  const file = firstExisting(root, names);
  // Tailwind's own loader reads more TypeScript than Node does.
  const load = file && (await importFile(path.join(tailwind, "loadConfig.js")));
  const config = load ? whileLoading(() => load(file)) : {};
  const { content = [] } = config;
  const old = overlay?.scripts().map(({ content, extension }) => ({ raw: content, extension })) ?? [];
  const files = [content.files ?? content, scanned, old].flat();
  return { ...config, content: { ...(Array.isArray(content) ? {} : content), files } };
}

const SHEET = /\.css(\?(?!.*\b(raw|url)\b).*)?$/;
const TAILWIND = /@import\s+["']tailwindcss|@(tailwind|theme|apply|utility|reference)\b/;
/** Each takes a search through the whole project. By the object of the project, which every measurement has of its own. */
const compiled = new WeakMap<Project, Map<string, ReturnType<typeof compileSheet>>>();

/** Tailwind 4, wherever the project sets it up. As a PostCSS plugin it would come after Vite's import step, which drops every `@import` below other rules. */
export function tailwindPlugin({ project, overlay }: BundleInput, notes: string[]): Plugin | undefined {
  const { root } = project;
  const sheets = compiled.get(project) ?? new Map<string, ReturnType<typeof compileSheet>>();
  compiled.set(project, sheets);
  const tailwind = packageDirectory("tailwindcss", root);
  if (!tailwind || Number.parseInt(readPackage(tailwind).version) < 4) return;
  const hosts = ["postcss", "vite", "turbopack", "webpack"].map((name) =>
    packageDirectory(`@tailwindcss/${name}`, root),
  );
  const host = hosts.find(Boolean) ?? root;
  return {
    name: "120fps:tailwind",
    enforce: "pre",
    async transform(css, id) {
      if (!SHEET.test(id) || !TAILWIND.test(css)) return null;
      const key = [!!overlay, id, css].join("\0");
      const sheet = sheets.get(key) ?? compileSheet(css, id, root, host, overlay, (...asked) => this.resolve(...asked));
      sheets.set(key, sheet);
      const compiled = await sheet;
      if (compiled) return { ...compiled, map: null };
      notes.push(
        "Measured without Tailwind's utilities: none of its build packages, like @tailwindcss/postcss, is installed.",
      );
    },
  };
}

async function compileSheet(
  css: string,
  id: string,
  root: string,
  host: string,
  overlay: Overlay | undefined,
  resolve: Rollup.PluginContext["resolve"],
) {
  const [node, oxide] = await Promise.all(["node", "oxide"].map((name) => importPackage(`@tailwindcss/${name}`, host)));
  if (!node || !oxide) return;
  const imported: string[] = [];
  const compiler = await node.compile(css, {
    base: path.dirname(id),
    from: id,
    shouldRewriteUrls: true,
    onDependency: (file: string) => imported.push(file),
    // It knows no aliases, and what it leaves out it cannot compile either.
    customCssResolver: async (sheet: string, base: string) => {
      // Packages that export nothing but a stylesheet make it throw.
      const found = await resolve(sheet, path.join(base, "index.css")).catch(() => null);
      return found && /\.css$/.test(found.id) ? found.id : undefined;
    },
  });
  const found = compiler.root === "none" ? [] : [compiler.root ?? { base: root, pattern: "**/*" }];
  // Tailwind 4.0 calls them globs.
  const changed = (overlay?.changed ?? []).map((file) => ({
    base: path.dirname(file),
    pattern: path.basename(file).replace(/[[\]{}()*?!]/g, "\\$&"),
    negated: true,
  }));
  const sources = [...found, ...(compiler.sources ?? compiler.globs), ...changed].map((source) => ({
    negated: false,
    ...source,
  }));
  const scanner = new oxide.Scanner({ sources });
  // The old version has the classes of its own files, not those of today's.
  const classes = [...scanner.scan(), ...(overlay ? scanner.scanFiles(overlay.scripts()) : [])];
  return { code: compiler.build(classes) as string, meta: { imported } };
}
