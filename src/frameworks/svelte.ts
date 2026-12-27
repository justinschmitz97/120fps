import path from "node:path";
import type { Plugin } from "vite";
import { onlyFor, posix, RUNTIME } from "../files.js";
import { silent } from "../made-up-data.js";
import { importPackage, installing } from "../packages.js";
import { kitPlugin, layoutsOf } from "../svelte-kit.js";
import { SCRIPT, virtualScript } from "../svelte-props.js";
import { parentOf, svelteWrapper } from "../svelte-shell.js";
import { UserError, type Bundle, type BundleInput } from "../types.js";
import type { OwnConfig } from "../user-config.js";
import { SVELTE } from "./facts.js";
import type { Framework, KnownProvider } from "./index.js";

const COMPILER = "@sveltejs/vite-plugin-svelte";
const FRAME = posix(path.join(RUNTIME, "120fps-frame.svelte"));

/** Compiled by the project's Svelte: `signal` is a field that is read and written like a variable of a parent, announced as new even when it is the same, and the component puts what surrounds the measured one around its place. */
const FRAME_SOURCE = `<svelte:options runes={true} />
<script module>
  import { getAllContexts } from "svelte";
  export const signal = (first) => {
    let box = $state.raw({ value: first });
    return { enumerable: true, get: () => box.value, set: (value) => void (box = { value }) };
  };
</script>
<script>
  import Frame from "./120fps-frame.svelte";
  let { around, place } = $props();
</script>
{#if around.length}
  {@const [Outermost, props] = around[0]}
  <Outermost {...props}><Frame around={around.slice(1)} {place} /></Outermost>
{:else}
  {@render ((anchor) => place(anchor, getAllContexts()))()}
{/if}
`;

const KNOWN: KnownProvider[] = [
  {
    when: /No QueryClient was found in Svelte context/,
    imports: `import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";`,
    wrap: `(context, around) => around(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) })`,
  },
  {
    when: /Cannot format a message without first setting the initial locale/,
    imports: `import { addMessages, init } from "svelte-i18n";`,
    wrap: `() => { addMessages("en", TEXTS); init({ fallbackLocale: "en", initialLocale: "en" }); }`,
  },
];

/** Lets the page make up what the context lacks, see `withContexts`. */
const FILLS = "() => void (window.__fps.fills = true)";

export const svelte: Framework = {
  ...SVELTE,
  id: "svelte",
  name: "Svelte",
  packages: ["svelte"],
  oldest: 5,
  mounts: /\bmount\s*\(|\bnew\s+App\s*\(/,
  layouts: [[/[\\/]\+layout(@\w*)?\.svelte$/, /^routes[\\/]/]],
  plugins: sveltePlugins,
  imports: `import * as svelte from "svelte"; import Frame, { signal } from ${JSON.stringify(FRAME)};`,
  given: () => "svelte, Frame, signal",
  propsOf: (file, source) =>
    file.endsWith(".svelte") ? { code: virtualScript(source, file), exportName: "default" } : undefined,
  h: `import { createRawSnippet } from "svelte";\n\nconst h = (tag, props, text) => createRawSnippet(() => ({ render: () => \`<\${tag}>\${text}</\${tag}>\` }));`,
  known: KNOWN,
  // Not at once: an error may ask for a provider that is known, and a context may be missing on purpose.
  parentOf: (_, input, at) =>
    parentOf(input, at) ?? (input.providers.some(({ wrap }) => wrap === FILLS) ? undefined : silent("", FILLS)),
  layoutsOf,
  shell: ({ file }, project) => (/(\+layout|App)\.svelte$/.test(file) ? svelteWrapper(file, project) : undefined),
  findRow({ files, sourceOf }, tag) {
    const parts = files.filter((file) => file.endsWith(".svelte")).map((file) => ({ file, source: sourceOf(file) }));
    // A row may be a component of its own.
    const rows = parts.filter(({ source }) => /<(\w+)/.exec(markupOf(source))?.[1] === tag);
    const names = [tag, ...rows.map(({ file }) => tagOf(file))].join("|");
    const found = parts.flatMap(({ file, source }) =>
      firstPerLoop(markupOf(source), names).map((index) => ({
        at: { file, line: source.slice(0, index).split("\n").length },
      })),
    );
    // Which of several loops is the long one, the code does not tell.
    return found.length === 1 ? found[0] : undefined;
  },
  // What answers for a field of deep `$state`.
  reads: /[\\/]svelte[\\/]src[\\/]internal[\\/]client[\\/]proxy\.js$/,
  kinds: [
    [/^(derived|by)$/, "$derived"],
    [/^(effect|pre|root|onMount|beforeUpdate|afterUpdate)$/, "effect"],
  ],
  describe(name, at, bundle, place) {
    if (!at.file.endsWith(".svelte")) return;
    const { base } = path.parse(at.file);
    const own = compiledName(at.file);
    const source = bundle.sourceOf(at.file);
    // The compiler makes one function of all that is not in one of the project's own.
    if (name === own && !new RegExp(`\\bfunction ${name}\\b`).test(source))
      return { name: `The script of ${base}`, at, kind: "setup" };
    // What the compiler calls a handler beside `{...attributes}`.
    const isNamed = name && (!/^event_handler(_\d+)?$/.test(name) || source.includes(name));
    if (isNamed) return;
    const built = builtLine(bundle, place);
    if (/\blegacy_pre_effect(\$\d+)?\(/.test(built))
      return { name: `A reactive statement in ${base}`, at, kind: "reactive statement" };
    // Until 5.5x `button.__click = () => …`, with other attributes `event_handler = () => …`, for a component `onclick: () => …`.
    const isHandler = /\b(delegated|event)(\$\d+)?\(["'`]|(\.__\w+|\bevent_handler(_\d+)?) = |\bon\w+: /.test(built);
    const start = source.split("\n", at.line - 1).join("\n").length + 1;
    const isScript = [...source.matchAll(SCRIPT)].some(
      ({ index, 0: text }) => start >= index && start < index + text.length,
    );
    if (isHandler && !isScript) return { name: `A handler in the markup of ${base}`, at, kind: "callback" };
    return isScript ? undefined : { name: `The markup of ${base}`, at };
  },
  advise(_, { name, hook, via }) {
    if (via === "svelte")
      return "Svelte watches every field it reads here: hold large data in $state.raw() and replace it as a whole to change it.";
    if (name.startsWith("The markup"))
      return "Compute this once in a $derived, for all rows of a list: the markup runs it again for every change of what it reads.";
    if (hook === "setup")
      return "It runs at every mount, before anything shows: make it do less, prepare the result where the data is loaded, or keep what is the same for every instance in a <script module>.";
  },
  words: {
    provide: (key, value) => `const context = new Map([[${key}, ${value}]])`,
    update: "changed data",
    memo: "$derived",
    cleanup: "In the function that the effect or onMount returns,",
    lazy: "{#await import(…) then { default: Part }}",
    once: (name) =>
      `Compute what ${name} is for once in a $derived, for all rows of a list: the markup calls it again for every change of what it reads.`,
  },
};

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** As the compiler calls the function of this file. */
function compiledName(file: string): string {
  const { dir, name } = path.parse(file);
  const folder = path.basename(dir);
  return capital(name === "index" && folder !== "src" ? folder : name).replace(/\W/g, "_");
}

/** For a regular expression: `table-row.svelte` is used as `<TableRow>` or `<Table.Row>`. */
const tagOf = (file: string) => path.parse(file).name.split(/\W+/).filter(Boolean).map(capital).join("\\.?");

/** The line of the built code where a function starts; the map only has the line of the element or the statement before it. */
function builtLine({ assets }: Bundle, place: string): string {
  const [, asset = "", line = ""] = /^(.*):(\d+)$/.exec(place) ?? [];
  return assets.get(asset)?.toString().split("\n")[Number(line)] ?? "";
}

/** With scripts and styles as blanks, so that places stay the same. */
const markupOf = (source: string) =>
  source.replace(/<(script|style)\b[^]*?<\/\1>|<!--[^]*?-->/g, (text) => text.replace(/[^\n]/g, " "));

/** Where the first of these tags stands in each `{#each}` that has one directly in it. */
function firstPerLoop(markup: string, names: string): number[] {
  const found = new Map<number, number>();
  const open: number[] = [];
  for (const { 0: text, index } of markup.matchAll(
    new RegExp(`\\{#each\\b|\\{/each\\}|<(?:${names})(?=[\\s/>])`, "g"),
  )) {
    if (text === "{/each}") open.pop();
    else if (text === "{#each") open.push(index);
    else if (open.length && !found.has(open.at(-1)!)) found.set(open.at(-1)!, index);
  }
  return [...found.values()];
}

async function sveltePlugins(input: BundleInput, own: OwnConfig, notes: string[]): Promise<Plugin[]> {
  const { file, project } = input;
  const isThere = own.plugins?.some(({ name }) => name.startsWith("vite-plugin-svelte"));
  const vite = isThere ? undefined : await importPackage(COMPILER, project.root);
  const isKit = "@sveltejs/kit" in project.dependencies;
  const kit = isKit ? [kitPlugin(input, notes)] : [];
  if (isKit) own.publicDir ??= "static";
  if (isThere || vite) return [frame(), ...kit, ...(vite ? [vite.svelte()].flat() : [])];
  const compiler = await importPackage("svelte/compiler", project.root);
  if (!compiler)
    throw new UserError(`svelte is not installed; ${path.basename(file)} needs it.`, installing("svelte", project));
  return [frame(), ...kit, compiling(compiler)];
}

type Compile = (code: string, options: object) => { js: { code: string; map: string } };

/** For a project that builds with something else than Vite. */
const compiling = ({ compile, compileModule }: Record<string, Compile>): Plugin => ({
  name: "120fps:svelte-compiler",
  config: ({ resolve }) => {
    const usual = resolve?.conditions ? [] : ["module", "browser", "development|production"];
    return {
      resolve: {
        conditions: ["svelte", ...usual],
        mainFields: ["svelte", "browser", "module", "jsnext:main", "jsnext"],
      },
    };
  },
  transform: onlyFor({ id: /\.svelte(\.[jt]s)?$/ }, (code: string, filename: string) => {
    const isModule = !filename.endsWith(".svelte");
    return (isModule ? compileModule : compile)!(code, {
      filename,
      generate: "client",
      ...(!isModule && { css: "injected" }),
    }).js;
  }),
});

// Made anew each time, since two versions of Vite refuse to share a hook.
const frame = (): Plugin => ({
  name: "120fps:svelte",
  enforce: "pre",
  resolveId: onlyFor({ id: /120fps-frame\.svelte$/ }, () => FRAME),
  load: onlyFor({ id: /120fps-frame\.svelte$/ }, () => FRAME_SOURCE),
  // What it adds to an element is a function of its own around the one in the markup, which findings are about.
  // A made-up value is a list as well as a text, and `{#each}` would take it for the text; deep `$state` would hide what it answers.
  transform: onlyFor(
    { id: /svelte\/src\/internal\/client\/(dom\/elements\/events|dom\/blocks\/(each|boundary)|context|proxy)\.js/ },
    (code: string) => ({
      code: code
        .replace("function target_handler(", "target_handler.value = handler; $&")
        .replace("array_from(collection)", '("at120fps" in Object(collection) ? collection.map((one) => one) : $&)')
        // What it catches is an error all the same, as if it were not there.
        .replace(/\berror\(error\) \{|\bboundary\.fn = .*=> \{/, "$& throw error;")
        .replace("STATE_SYMBOL in value", '"at120fps" in value || $&')
        .replace(/context_map\.(get|has)\(key\)/g, "(context_map.has(key) || window.__fps.missing?.add(key), $&)"),
      map: null,
    }),
  ),
});
