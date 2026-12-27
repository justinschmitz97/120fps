import { existsSync, globSync } from "node:fs";
import path from "node:path";
import type { Plugin, PluginOption, UserConfig } from "vite";
import { contentOf, filesIn, firstExisting, posix } from "./files.js";
import { withoutExit } from "./guard.js";
import { exportsOf } from "./import-graph.js";
import { APP, I18N, UI_COLORS } from "./nuxt-stand-ins.js";
import { importPackage, packageDirectory } from "./packages.js";
import { mappedPaths, nuxtConfig } from "./project.js";
import { routeOf } from "./shims.js";
import type { Project, Vite } from "./types.js";

/** What `nuxt.config` hands to Sass and Less, like the variables every component may use. */
export async function nuxtStyleOptions(vite: Vite, { root }: Project, notes: string[]) {
  const file = nuxtConfig(root);
  // Run only for them: the rest of the config needs Nuxt.
  if (!file || !contentOf(file)?.includes("preprocessorOptions")) return;
  try {
    Object.assign(globalThis, { defineNuxtConfig: (config: object) => config });
    const loaded = await withoutExit(() => vite.loadConfigFromFile({} as never, file, root, "silent"));
    const config = loaded?.config as { vite?: UserConfig } | undefined;
    return { preprocessorOptions: config?.vite?.css?.preprocessorOptions };
  } catch (error) {
    notes.push(`Built without the style options of ${path.basename(file)}: ${(error as Error).message}`);
  }
}

export interface Origin {
  from: string;
  name: string;
}

/** Nuxt's auto-imports, taken from the files `nuxi prepare` writes into .nuxt. */
export function nuxtPlugins(project: Project): PluginOption[] {
  const { root, dependencies } = project;
  const inside = globSync("*/.nuxt", { cwd: root });
  const generated = firstExisting(root, [".nuxt", ...inside]) ?? root;
  const imported = path.join(generated, "imports.d.ts");
  const app = mappedPaths("~/", imported)[0] ?? firstExisting(root, ["app", "src", ""]) ?? root;
  const known = { imports: importsIn(generated, app), components: componentsIn(generated) };
  const i18n = packageDirectory("@nuxtjs/i18n", root);
  const hasUno = "@unocss/nuxt" in dependencies;
  const code = [
    `const PARAMS = ${JSON.stringify(routeOf("", root).params)};`,
    existsSync(path.join(generated, "app.config.mjs"))
      ? `import appConfig from "#build/app.config";`
      : "const appConfig = {};",
    APP,
    i18n ? I18N : "",
    "@nuxt/ui" in dependencies ? UI_COLORS : "",
    hasUno ? `import "uno.css";` : "",
  ].join("\n");
  // What the module of UnoCSS adds to Vite; the config file is the project's.
  const unocss = hasUno && importPackage("@unocss/vite", packageDirectory("@unocss/nuxt", root) ?? root);
  return [
    aliasPlugin(root, app),
    modulePlugin(generated, imported, i18n),
    contentPlugin(known, code),
    autoImportPlugin(known),
    unocss && unocss.then((plugin) => plugin?.()),
  ];
}

type Known = Record<"imports" | "components", Map<string, Origin>>;

const locate = (generated: string, from: string) =>
  /^\.(?!.*@nuxtjs\/i18n\/dist)/.test(from) ? posix(path.resolve(generated, from)) : from.replace(/^[#.].*/, "#app");

function importsIn(generated: string, app: string): Known["imports"] {
  const imports: Known["imports"] = new Map();
  const declared = contentOf(path.join(generated, "imports.d.ts")) ?? "";
  for (const [, names = "", from = ""] of declared.matchAll(/^export \{([^}]+)\} from '([^']+)'/gm))
    for (const entry of names.split(",")) {
      const [name = "", local = name] = entry.trim().split(" as ");
      imports.set(local, { from: locate(generated, from), name });
    }
  // What was written since the last `nuxi prepare` is not in imports.d.ts yet.
  for (const from of filesIn(app, "{composables,utils}/{*,*/index}.{ts,js,mjs}").map(posix))
    for (const [local, name] of exportsOf(from)) if (!imports.has(local)) imports.set(local, { from, name });
  return imports;
}

function componentsIn(generated: string): Known["components"] {
  const declared = contentOf(path.join(generated, "components.d.ts")) ?? "";
  const pattern = /^export const (\w+): (?:LazyComponent<)?typeof import\("([^"]+)"\)\['([^']+)'\]/gm;
  return new Map(
    [...declared.matchAll(pattern)].map(([, local = "", from = "", name = ""]) => {
      // The images of @nuxt/image need its plugin and its server; the welcome page of a new project needs nothing.
      const isStandIn =
        /node_modules\/.*(nuxt|@nuxtjs\/i18n)\/dist(?!.*\/welcome)/.test(from) || /^Nuxt(Img|Picture)$/.test(local);
      return [local, isStandIn ? { from: "#app", name: local } : { from: locate(generated, from), name }];
    }),
  );
}

const aliasPlugin = (root: string, app: string): Plugin => ({
  name: "120fps:nuxt-config",
  enforce: "pre",
  config: () => ({
    define: {
      "import.meta.client": "true",
      "import.meta.browser": "true",
      "import.meta.server": "false",
      "process.client": "true",
      "process.server": "false",
    },
    resolve: { alias: { "~~": root, "@@": root, "~": app, "@": app } },
  }),
});

const modulePlugin = (generated: string, imported: string, i18n?: string): Plugin => ({
  name: "120fps:nuxt-modules",
  enforce: "pre",
  async resolveId(id, importer) {
    if (id === "#imports" || id === "#components") return `\0${id}`;
    if (/^#app(\/|$)/.test(id)) return "\0#app";
    // One copy for the app and the module, which pnpm hides from the project.
    if (id === "vue-i18n" && i18n) return this.resolve(id, path.join(i18n, "package.json"));
    if (!id.startsWith("#") && !importer?.startsWith("\0#") && !importer?.startsWith(posix(generated))) return null;
    // Only the tsconfig in .nuxt knows where these are.
    const [mapped] = mappedPaths(id, imported);
    const found = mapped && (await this.resolve(mapped, imported));
    return found || (/^#(build|internal)\//.test(id) ? "\0#app" : null);
  },
});

/** `code` stands in for the parts that need a running Nuxt app; whatever else is asked for does nothing. */
function contentPlugin({ imports, components }: Known, code: string): Plugin {
  const missing = [...imports.values(), ...components.values()].filter(
    ({ from, name }) => from === "#app" && !new RegExp(`(const|function|,) ${name}( = |\\()`).test(code),
  );
  // It may be a component, like NuxtLayout, whose content belongs to the page.
  const others = new Set(
    missing.map(({ name }) => `export const ${name} = (_, context) => context?.slots?.default?.();`),
  );
  const reexport = (known: Map<string, Origin>) =>
    Array.from(known, ([local, { from, name }]) => `export { ${name} as ${local} } from ${JSON.stringify(from)};`);
  const contents: Record<string, string[]> = {
    "\0#app": [code, ...others, "globalThis.$fetch ??= async () => null;"],
    "\0#imports": reexport(imports),
    "\0#components": reexport(components),
  };
  return { name: "120fps:nuxt", enforce: "pre", load: (id) => contents[id]?.join("\n") };
}

/** Runs on compiled .vue files, where a component in the template has become a call. `after`: what follows a name that is used. */
export function autoImportPlugin({ imports, components }: Known, after = "\\("): Plugin {
  const handler = (code: string, id: string) => {
    // Components of a Nuxt module count on the auto-imports as well.
    const isOthers = /^\0|node_modules(?!.*\.vue(\?|$))|type=style/.test(id);
    if (isOthers || !/\.(vue|[jt]sx?)(\?|$)/.test(id)) return null;
    const added = new Set<string>();
    const use = (name: string, origin: Origin | undefined, local = `__nuxt_${name}`) => {
      if (origin) added.add(`import { ${origin.name} as ${local} } from ${JSON.stringify(origin.from)};`);
      return origin && local;
    };
    const resolved = code
      // A component of the file's own name comes with one more argument.
      .replace(/_?resolveComponent\("([\w-]+)"[^)]*\)/g, (call, name: string) => {
        const pascal = name.replace(/(^|-)(\w)/g, (_, _dash, letter: string) => letter.toUpperCase());
        return use(pascal, components.get(pascal)) ?? call;
      })
      .replace(/\b_ctx\.(\w+)/g, (access, name: string) => use(name, imports.get(name)) ?? access);
    for (const [local, origin] of imports) {
      const isDeclared = new RegExp(
        `(function|const|let|var|class|as)\\s+(?:[{[][^=]*)?\\b${local}\\b|import\\s[^;]*?[{,\\s]${local}[\\s,}][^;]*?from`,
      );
      if (new RegExp(`(?<![.\\w$])${local}${after}`).test(code) && !isDeclared.test(code)) use(local, origin, local);
    }
    return added.size ? { code: `${[...added].join(" ")} ${resolved}`, map: null } : null;
  };
  return { name: "120fps:auto-imports", transform: { order: "post", handler }, enforce: "pre" };
}
