import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import type { Plugin } from "vite";
import { declarationsFor, type AppFile } from "../app-shell.js";
import { findEntry, localImports } from "../entry.js";
import { captured, contentOf, nearest, posix, routeOf, sourceFiles } from "../files.js";
import { importPackage, installing, packageDirectory, packageEntry } from "../packages.js";
import { REACTIVITY } from "../profile.js";
import { nuxtConfig } from "../project.js";
import { silent } from "../made-up-data.js";
import { UserError, type BundleInput, type Project, type Provider } from "../types.js";
import type { OwnConfig } from "../user-config.js";
import { compilerSfc, virtualScript, vueWrapper } from "../vue-sfc.js";
import { VUE } from "./facts.js";
import type { Framework, KnownProvider } from "./index.js";

const KNOWN: KnownProvider[] = [
  {
    when: /Need to install with `app\.use`|\$t is not a function/,
    imports: `import { createI18n as __i18n } from "vue-i18n";`,
    wrap: `(app) => app.use(__i18n({ legacy: false, locale: "en", messages: { en: TEXTS }, missingWarn: false, fallbackWarn: false }))`,
    without: "your texts",
  },
  {
    when: /useHead\(\) was called without provide context/,
    imports: `import { createHead as __head } from "@unhead/vue/client";`,
    wrap: `(app) => app.use(__head())`,
  },
];

const NUXT = silent(
  `import * as __nuxt from "#app"; await __nuxt.addColors?.();`,
  `(app) => Object.assign(app.config.globalProperties, { $route: __nuxt.useRoute(), $router: __nuxt.useRouter(), $config: __nuxt.useRuntimeConfig(), $localePath: __nuxt.useLocalePath?.(), $colorMode: __nuxt.useState("color-mode").value })`,
);

/** Quasar's CLI writes the entry file that does this, and a build step that finds the components. */
const QUASAR = silent(
  `import * as __quasar from "quasar"; import "quasar/dist/quasar.css"; const { Quasar: __Quasar, ...__parts } = __quasar;`,
  `(app) => app.use(__Quasar, { components: __parts, directives: __parts, plugins: __parts })`,
);

/** What a file exports as a component without `defineComponent()`, perhaps by a name. */
const OPTIONS =
  /\bexport\s+default\s*\{|\bconst\s+(\w+)\s*=\s*\{[^]*\b(?:setup|render|template)\b[^]*\bexport\s+default\s+\1\b/;

/** Around the pages of the app, so that what awaits in them shows. */
function hasSuspense(project: Project): boolean {
  const entry = findEntry(project);
  const files = entry ? [entry, ...localImports(entry, project)] : [];
  return files.some((file) => /<suspense\b/i.test(contentOf(file) ?? ""));
}

export const vue: Framework = {
  ...VUE,
  id: "vue",
  name: "Vue",
  packages: ["vue", "nuxt"],
  oldest: 3,
  mounts: /\bcreate(SSR)?App\s*\(/,
  layouts: [[/[\\/]app\.vue$/, /^(routes|pages)[\\/]/]],
  plugins: vuePlugins,
  imports: `import * as vue from "vue";`,
  given: (project) => `vue, isSuspended: ${"nuxt" in project.dependencies || hasSuspense(project)}`,
  propsOf(file, source, { root }, requested) {
    const isOptions = !requested && OPTIONS.test(source);
    if (!file.endsWith(".vue") && !isOptions) return;
    return { code: virtualScript(file, source, root), exportName: "default" };
  },
  h: `import { h } from "vue";`,
  known: KNOWN,
  arrange({ shells, providers, data }, { file, project, setup }) {
    const { dependencies, root } = project;
    // Last of the app's own, so that the setup file wins over the app.
    const own = setup ? [...shells, silent("", "(app) => setup.install?.(app)")] : shells;
    const given = [...own, ...providers, ...data];
    // Vue does without these when they are missing, so no error asks for them.
    if ("nuxt" in dependencies) return [...given, NUXT];
    return [
      ...given,
      ...(nearest(root, ["node_modules/vue-router"], project) ? [vueRouter(project, file)] : []),
      ...("@quasar/app-vite" in dependencies ? [QUASAR] : []),
    ];
  },
  parentOf,
  shell,
  styles({ root }) {
    const importer = nuxtConfig(root) ?? "";
    const [, css = ""] = contentOf(importer)?.match(/\bcss:\s*\[([^\]]*)\]/) ?? [];
    return captured(css, /["']([^"'\s,]+)["']/g).map((specifier) => ({ specifier, importer }));
  },
  // What holds others comes first: a computed may be called `created`.
  reads: /[\\/]@vue[\\/]reactivity[\\/]/,
  kinds: [
    [/^computed\w*$/, "computed"],
    [/^watch/, "watcher"],
    [/^(setup|data|(onB|b)efore(Create|Mount)|created)$/, "setup"],
    [/^(onM|m)ounted$|^(onU|u)pdated$/, "effect"],
  ],
  describe(name, at, { sourceOf }) {
    const base = path.basename(at.file);
    if (at.file.endsWith(".vue")) {
      const lines = sourceOf(at.file).split("\n");
      const text = lines[at.line - 1] ?? "";
      if (name === "setup" && !/\bsetup\b\s*[(:]/.test(text))
        return { name: `The setup of ${base}`, at, kind: "setup" };
      const line = lines.findIndex((text) => text.startsWith("<template")) + 1;
      if (!name && /^\s*</.test(text)) return { name: `The template of ${base}`, at: { ...at, line } };
    }
    if (name.includes("._cache.")) return { name: `A handler in the template of ${base}`, at, kind: "callback" };
  },
  advise(_, { name, hook, via }) {
    if (via === REACTIVITY && hook !== "deep watcher")
      return "Vue watches every field it reads here: hold large data in a shallowRef() and replace it as a whole to change it.";
    if (name.startsWith("The template"))
      return "Compute this once in a computed, for all rows of a list: the template runs again on every update.";
  },
  words: {
    provide: (key, value) => `const install = (app) => app.provide(${key}, ${value})`,
    install: "const install = (app) => { … }",
    register: (tag) => `const install = (app) => app.component("${tag}", …);`,
    memo: "computed",
    cleanup: "In onUnmounted,",
    lazy: "defineAsyncComponent(() => import(…)), which shows nothing until it has loaded",
    once: (name) =>
      `The template calls ${name} on every render: use a computed in its place, for a list one for all rows.`,
  },
};

/** A guard or an unknown route name must not fail a click that works in the app, so nobody goes anywhere. */
const vueRouter = ({ root }: Project, file: string) => {
  // Without the parameters that the app's routes have and the component reads, reading one of them fails.
  const names = sourceFiles("**/{*rout*/**/*,*rout*}.{ts,js}", root).flatMap((routes) =>
    captured(readFileSync(routes, "utf8"), /(?<=\bpath:\s*["'`][^"'`]*):(\w+)/g),
  );
  names.push(...captured(contentOf(file) ?? "", /\b(?:route|useRoute\(\))\.params\??\.(\w+)/g));
  const params = { ...routeOf(file, root).params, ...Object.fromEntries(names.map((name) => [name, "1"])) };
  // A link to a route that only the app has points to "/" and renders all the same.
  return silent(
    `import { createRouter as __router, createMemoryHistory as __history } from "vue-router";`,
    `(app) => { const own = app.config.globalProperties.$router; const router = own ?? __router({ history: __history(), routes: [{ path: "/:all(.*)*", component: { render: () => null } }] }); own ?? app.use(router);
const { resolve } = router; const stay = async () => {}; Object.assign(router, { push: stay, replace: stay, resolve(...to) { try { return resolve(...to); } catch { return resolve("/"); } } });
const { currentRoute } = router; router.isReady().then(() => (currentRoute.value = { ...currentRoute.value, params: { ...${JSON.stringify(params)}, ...currentRoute.value.params } }), () => {}); }`,
  );
};

/** "Component must be used within `TabsRoot`": a component of the project, else one of the library that says so. */
function parentOf(message: string, { file, project, providers }: BundleInput): Provider | undefined {
  const [, name] = message.match(/within (?:an? |one of the following components: )?`?([A-Z]\w+)/) ?? [];
  if (!name || providers.some((present) => present.from === name)) return;
  // shadcn-vue: a part asks for `Sidebar`, and SidebarProvider.vue is what provides it.
  const [own] = [`${name}Provider`, name].flatMap((parent) => sourceFiles(`**/${parent}.vue`, project.root));
  const [library] = ["reka-ui", "radix-vue"].flatMap((id) => packageDirectory(id, path.dirname(file)) ?? []);
  const from = own ?? (library && packageEntry(library));
  if (!from) return;
  return {
    from: name,
    imports: `import { ${own ? "default" : name} as __${name} } from ${JSON.stringify(posix(from))};`,
    // Open, or a dialog's content would have nothing to show.
    wrap: `(app, surround) => surround(__${name}, { defaultOpen: true })`,
  };
}

/** `app.use(router)`, `app.provide(…)`, `registerPlugins(app)` and the like, or what app.vue has around its pages. */
function shell({ file, tree, checker }: AppFile, { root }: Project): string | undefined {
  if (!tree) return /\bapp\.vue$/i.test(file) ? vueWrapper(readFileSync(file, "utf8"), root) : undefined;
  const scope = [...tree.statements];
  const calls: string[] = [];
  const used: ts.Node[] = [];
  const add = (node: ts.Node, call: string, needs: ts.Node[]) => {
    // What the app sets up only on a condition, like analytics in production, stays on it.
    const branch = ts.findAncestor(node, ts.isIfStatement);
    const isGuarded = !!branch && node.pos >= branch.thenStatement.pos && node.end <= branch.thenStatement.end;
    const all = isGuarded ? [branch.expression, ...needs] : needs;
    if (!declarationsFor(all, scope, checker)) return;
    // One that fails must not take the others with it.
    const failed = `${path.basename(tree.fileName)}: ${call.replace(/\s+/g, " ").slice(0, 60)} failed, so what it adds is missing.`;
    const attempt = `try { ${call} } catch (error) { __fps.notes.push(${JSON.stringify(failed)} + " " + error.message); }`;
    calls.push(isGuarded ? `if (${branch.expression.getText()}) ${attempt}` : attempt);
    used.push(...all);
  };
  const visit = (node: ts.Node) => {
    node.forEachChild(visit);
    if (ts.isBinaryExpression(node) && /^app\.config\.globalProperties\b/.test(node.left.getText()))
      add(node, `${node.getText()};`, [node.right]);
    if (!ts.isCallExpression(node)) return;
    const { expression } = node;
    const given = [...node.arguments];
    if (
      ts.isPropertyAccessExpression(expression) &&
      /^(use|provide|component|directive)$/.test(expression.name.text) &&
      /^(app|createApp\()/.test(expression.getText())
    )
      add(node, `app.${expression.name.text}(${given.map((argument) => argument.getText()).join(", ")});`, given);
    if (ts.isIdentifier(expression) && given.some((argument) => argument.getText() === "app"))
      add(node, `${node.getText()};`, [expression, ...given.filter((argument) => argument.getText() !== "app")]);
  };
  visit(tree);
  if (!calls.length) return;
  const top = (declarationsFor(used, scope, checker) ?? []).map((statement) => statement.getText());
  return `${top.join("\n")}\nexport const __wrap = (app) => {\n${calls.join("\n")}\n};`;
}

/** All files that a build of this process took types from. */
const typeFiles = new Set<string>();

/** Vue's compiler takes the types of `defineProps<Props>()` from the disk and keeps them by name: here each build reads those of its own version. */
function typesOfVersion({ project, overlay }: BundleInput): Plugin {
  const fs = {
    ...ts.sys,
    fileExists(file: string) {
      const old = overlay?.get(file);
      return old === undefined ? ts.sys.fileExists(file) : old !== null;
    },
    readFile(file: string) {
      typeFiles.add(file);
      return overlay?.get(file) ?? ts.sys.readFile(file);
    },
  };
  return {
    name: "120fps:vue-types",
    configResolved({ plugins }) {
      const api = plugins.find(({ name }) => name === "vite:vue")?.api;
      if (api?.options) api.options = { ...api.options, script: { ...api.options.script, fs } };
    },
    buildStart() {
      const { parseCache, invalidateTypeCache } = compilerSfc(project.root);
      // It keeps what it made of a script, too, with the props in it.
      parseCache?.clear();
      for (const file of typeFiles) invalidateTypeCache?.(file);
    },
  };
}

async function vuePlugins(input: BundleInput, { plugins: own }: OwnConfig): Promise<Plugin[]> {
  const { file, project } = input;
  // Projects on webpack, Rspack or the Vue CLI do not have it, and Nuxt has it several packages deep.
  const vue = own ? undefined : (await import(new URL("../vendor/plugin-vue.js", import.meta.url).href)).default;
  // Left to itself it looks the compiler up from the root, where a Nuxt project has no Vue.
  const plugins = [typesOfVersion(input), ...(vue ? [vue({ compiler: compilerSfc(project.root) })] : [])];
  if (!/\.[jt]sx$/.test(file) || own?.some(({ name }) => name === "vite:vue-jsx")) return plugins;
  const name = "@vitejs/plugin-vue-jsx";
  const vueJsx = await importPackage(name, project.root);
  if (vueJsx) return [...plugins, vueJsx()];
  const message = `${name} is not installed; Vue needs it to compile ${path.basename(file)}.`;
  throw new UserError(message, installing(name, project));
}
