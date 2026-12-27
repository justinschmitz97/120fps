import path from "node:path";
import type { Plugin } from "vite";
import { onlyFor, posix, RUNTIME } from "../files.js";
import { importPackage, installing } from "../packages.js";
import { virtualScript } from "../svelte-props.js";
import { UserError, type BundleInput } from "../types.js";
import type { OwnConfig } from "../user-config.js";
import { SVELTE } from "./facts.js";
import type { Framework, KnownProvider } from "./index.js";

const COMPILER = "@sveltejs/vite-plugin-svelte";
const FRAME = posix(path.join(RUNTIME, "120fps-frame.svelte"));

/** Compiled by the project's Svelte: `signal` is a field that is read and written like a variable of a parent, and the component puts what surrounds the measured one around its place. */
const FRAME_SOURCE = `<svelte:options runes={true} />
<script module>
  import { getAllContexts } from "svelte";
  export const signal = (first) => {
    let value = $state.raw(first);
    return { enumerable: true, get: () => value, set: (next) => void (value = next) };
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

const KNOWN: KnownProvider[] = [];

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
    file.endsWith(".svelte") ? { code: virtualScript(source), exportName: "default" } : undefined,
  h: `import { createRawSnippet } from "svelte";\n\nconst h = (tag, props, text) => createRawSnippet(() => ({ render: () => \`<\${tag}>\${text}</\${tag}>\` }));`,
  known: KNOWN,
  arrange({ shells, providers, data }) {
    return [...shells, ...providers, ...data];
  },
  kinds: [
    [/^derived$|^by$/, "computed"],
    [/^(effect|pre|root|onMount|beforeUpdate|afterUpdate)$/, "effect"],
  ],
  words: {
    provide: (key, value) => `const context = new Map([[${key}, ${value}]])`,
    memo: "$derived",
    cleanup: "In the function that the effect or onMount returns,",
    lazy: "{#await import(…) then { default: Part }}",
    once: (name) => `The markup calls ${name} on every change of what it reads: keep the result in a $derived.`,
  },
};

async function sveltePlugins({ file, project }: BundleInput, { plugins: own }: OwnConfig): Promise<Plugin[]> {
  const isThere = own?.some(({ name }) => name.startsWith("vite-plugin-svelte"));
  const compiler = isThere ? undefined : await importPackage(COMPILER, project.root);
  if (!isThere && !compiler) {
    const message = `${COMPILER} is not installed; 120fps compiles ${path.basename(file)} with it.`;
    throw new UserError(message, installing(COMPILER, project));
  }
  return [frame, ...(compiler ? [compiler.svelte()].flat() : [])];
}

const frame: Plugin = {
  name: "120fps:svelte",
  enforce: "pre",
  resolveId: onlyFor({ id: /120fps-frame\.svelte$/ }, () => FRAME),
  load: onlyFor({ id: /120fps-frame\.svelte$/ }, () => FRAME_SOURCE),
  // What it adds to an element is a function of its own around the one in the markup, which findings are about.
  transform: onlyFor({ id: /svelte\/src\/internal\/client\/dom\/elements\/events\.js/ }, (code: string) => ({
    code: code.replace("function target_handler(", "target_handler.value = handler; $&"),
    map: null,
  })),
};
