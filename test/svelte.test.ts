import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  at,
  byName,
  causes,
  commitAll,
  installed,
  lineOf,
  manifest,
  measure,
  reasons,
  run,
  shown,
  tempDir,
  write,
  type Files,
} from "./files.js";
import type { Report } from "../src/types.js";

const PROJECT = path.join(import.meta.dirname, "frameworks/svelte");
const PACKAGES = path.join(PROJECT, "node_modules");
const isInstalled = existsSync(path.join(PACKAGES, "svelte"));

/** Long enough to be the cause on any machine. */
const WORK = `export function work(n: number) {
  for (let i = 0; i < 1e6; i++) n = (n * 31 + i) % 1000003;
  return n;
}
`;

/** With the packages of the project next to this file; \`left\`: those it does not have. */
function project(files: Files, dependencies: Files = {}, left: string[] = []): string {
  const root = tempDir({ "package.json": manifest({ svelte: "*", ...dependencies }), "work.ts": WORK, ...files });
  const link = (name: string) =>
    symlinkSync(path.join(PACKAGES, name), path.join(root, "node_modules", name), "junction");
  mkdirSync(path.join(root, "node_modules", "@sveltejs"), { recursive: true });
  const names = readdirSync(PACKAGES).filter((name) => !/^(\.|\$app$|@sveltejs$)/.test(name));
  const own = readdirSync(path.join(PACKAGES, "@sveltejs")).map((name) => `@sveltejs/${name}`);
  for (const name of [...names, ...own])
    if (!left.includes(name) && !existsSync(path.join(root, "node_modules", name))) link(name);
  return root;
}

/** With what SvelteKit's own command writes for these routes. */
function kitProject(files: Files): string {
  const copied = ["package.json", "tsconfig.json", "vite.config.ts", "src/app.html"].map((name) => [
    name,
    readFileSync(path.join(PROJECT, name), "utf8"),
  ]);
  const root = project({ "src/lib/work.ts": WORK, ...Object.fromEntries(copied), ...files });
  execFileSync(process.execPath, [path.join(PACKAGES, "@sveltejs/kit/svelte-kit.js"), "sync"], { cwd: root });
  return root;
}

/** Shows its JSON when that is what the test expects, else throws it. */
const sees = (script: string, seen: string, expected: unknown, markup = "", attributes = ' lang="ts"') =>
  `<script${attributes}>
  ${script}
  const seen = JSON.stringify(${seen});
  if (seen !== ${JSON.stringify(JSON.stringify(expected))}) throw new Error(seen);
</script>

<p>{seen}</p>
${markup}
`;

/** Not about speed, whatever else the machine does. */
const PATIENT = ["--budget", "mount=999,update=999,interaction=999"];
const EVERY_CAUSE = ["--budget", "mount=1,update=1,interaction=1"];

async function passAll(root: string, components: Files): Promise<void> {
  write(root, components);
  const { reports } = await measure(root, ...Object.keys(components), ...PATIENT);
  const failed = reports.filter(({ verdict }) => verdict !== "pass");
  expect(failed.map((one) => [one.file, one.error])).toEqual([]);
  expect(reports).toHaveLength(Object.keys(components).length);
}

// CI sets PROJECT in the job that installs the packages.
describe.skipIf(!isInstalled && process.env.PROJECT !== "svelte")("Svelte", () => {
  it("makes up props from runes, from `export let`, and from what the markup does", { timeout: 300_000 }, async () => {
    await passAll(
      project({
        "board.svelte.ts": `export type Mode = "grid" | "list";\nexport const board = $state({ rows: 4 });\n`,
        "rows.svelte.js": `/** @typedef {{ mode: "wide" | "narrow" }} Rows */\nexport const count = () => 4;\n`,
        "Shown.svelte": "<script>\n  let { children } = $props();\n</script>\n\n{@render children()}\n",
        "Types.svelte": `<script module lang="ts">\n  export interface Shared { label: string }\n</script>\n\n<script lang="ts">\n  let { label }: Shared = $props();\n</script>\n\n<p>{label}</p>\n`,
      }),
      {
        "board.svelte": sees(
          `import { board, type Mode } from "./board.svelte.js";\n  let { mode }: { mode: Mode } = $props();`,
          "[board.rows, mode]",
          [4, "grid"],
        ),
        "rows.svelte": sees(
          `import { count } from "./rows.svelte.js";\n  /** @type {import("./rows.svelte.js").Rows} */\n  let { mode } = $props();`,
          "[count(), mode]",
          [4, "wide"],
        ),
        "Runes.svelte": sees(
          `import type { Snippet } from "svelte";
  interface Props { title: string; rows: { id: number; name: string }[]; note?: string; onclose: () => void; children: Snippet }
  let { title, rows, note = "none", onclose, children }: Props = $props();`,
          "[title, rows.length, rows[0]?.name, typeof onclose]",
          ["Title", 20, "Name 0", "function"],
          "{note} {@render children()}",
        ),
        "Shared.svelte": sees(
          `import type { Shared } from "./Types.svelte";\n  let { label }: Shared = $props();`,
          "label",
          "Label",
        ),
        "Reference.svelte": sees(
          `let { ref = $bindable(null) }: { ref?: HTMLInputElement | null } = $props();`,
          "ref",
          null,
          "<input bind:this={ref} />",
        ),
        "Whole.svelte": sees(
          "let props = $props();",
          "[props.people.length, typeof props.people[0].name, typeof props.children, props.missing]",
          [20, "string", "function", undefined],
          "{#each props.people as person}<li>{person.name}</li>{/each}{@render props.children()}",
          "",
        ).replace(", props.missing", ", props['missing']"),
        "Cast.svelte": sees(
          `interface Props { title: string; rows: number[] }\n  let { title, rows } = $props() as Props;`,
          "[title, rows.length]",
          ["Title", 20],
          "<!-- <script> let { wrong } = $props(); </script> -->",
        ),
        "Handed.svelte": `<script>
  let { label, onclick, children } = $props();
</script>

<button {onclick}>{label}</button>
<Shown {children} />
`.replace("  let {", `  import Shown from "./Shown.svelte";\n  let {`),
        "Copied.svelte": sees(
          "let { user, rows } = $props();\n  let form = $state(user);\n  let list = $state(rows);",
          "[typeof form.address.city, list.map((one) => one.name).length > 0]",
          ["string", true],
          "{#each list as one}<li>{one.name}</li>{/each}",
          "",
        ),
        "Tagged.svelte": `<script lang="ts">
  let { headingTag, title }: { headingTag: string; title: string } = $props();
</script>

<svelte:element this={headingTag}>{title}</svelte:element>
`,
        "Made.svelte": `<script>
  let { tag, title } = $props();
</script>

<svelte:element this={tag}>{title}</svelte:element>
`,
        "Untyped.svelte": sees(
          "let { people, notice, footer } = $props();",
          "[people.length, typeof people[0].name, typeof footer]",
          [20, "string", "function"],
          "{#each people as person}<li>{person.name}</li>{/each}{#if notice}<b>{notice}</b>{:else}<i>None</i>{/if}{@render footer()}",
          "",
        ),
        "Legacy.svelte": sees(
          `export let title: string;\n  export let count = 2;\n  export let rows: { name: string }[] = [];`,
          "[title, count, rows.length, !!$$slots.default, !!$$slots.footer]",
          ["Title", 2, 20, true, true],
          `<slot /><slot name="footer" />`,
        ),
        "Documented.svelte": sees(
          `/**
   * @typedef {Object} Props
   * @property {string} heading
   * @property {{ name: string }[]} rows
   */
  /** @type {Props} */
  let { heading, rows } = $props();`,
          "[heading, rows[0].name]",
          ["Heading", "Name 0"],
          "",
          "",
        ),
        "Lines.svelte": sees(
          `/**
   * @type {{
   *   heading: string,
   *   onpick: (id: number) => void
   * }}
   */
  let { heading, onpick } = $props();`,
          "[heading, typeof onpick]",
          ["Heading", "function"],
          "",
          "",
        ),
      },
    );
  });

  it("leaves out an element that the component finds itself", { timeout: 300_000 }, async () => {
    const root = project({
      "Field.svelte": `<script>
  /** @type {null | HTMLInputElement} */
  export let field = null;
  export let label;
</script>

<label>{label} <input {...$$restProps} /></label>
`,
      "Search.svelte": `<script lang="ts">
  interface Props { field: HTMLInputElement | undefined; label: string; [other: string]: unknown }
  let { field = $bindable(), label, ...others }: Props = $props();
  $effect.pre(() => field?.focus());
</script>

<label>{label} <input {...others} bind:this={field} /></label>
`,
    });
    const { reports, output } = await measure(root, "Field.svelte", "Search.svelte");
    expect(
      reports.map(({ given }) => given),
      output,
    ).toEqual([{ label: "label 1" }, { label: "Label" }]);
  });

  it("mounts, changes the data, clicks, types and finds what stays behind", { timeout: 300_000 }, async () => {
    const root = project({
      "Counter.svelte": `<script lang="ts">
  import { work } from "./work";
  let { rows }: { rows: { id: number; name: string }[] } = $props();
  let count = $state(0);
  const total = $derived(work(rows.length));
</script>

<button onclick={() => count++}>Count is {count}</button>
<b>{total}</b>
`,
      "Search.svelte": `<script lang="ts">
  let { value = $bindable("") }: { value?: string } = $props();
</script>

<label>Find <input bind:value /> <b>{value.length}</b></label>
`,
      "Leak.svelte": `<script>
  import { onMount } from "svelte";
  let width = $state(0);
  onMount(() => {
    window.addEventListener("resize", () => (width = innerWidth));
  });
</script>

<p>{width}</p>
`,
    });
    const { reports, output } = await measure(root, "Counter.svelte", "Search.svelte", "Leak.svelte");
    const [counter, leak, search] = byName(reports);
    const namesOf = ({ metrics }: Report) => metrics.map(({ name }) => name).filter((name) => name !== "load");
    expect(namesOf(counter!), output).toEqual(["mount", "update", 'click "Count is 0"']);
    expect(namesOf(search!), output).toEqual(["mount", "update", expect.stringMatching(/^type "Find/)]);
    expect(namesOf(leak!), output).toEqual(["mount"]);
    expect(counter!.update).toBe("changed data");
    // The parent never runs it again, so only new data shows what the derived value takes.
    expect(counter!.metrics.find(({ name }) => name === "update")!.total, reasons(counter!)).toBeGreaterThan(5);
    const line = lineOf(path.join(root, "Leak.svelte"), "addEventListener");
    expect(causes(leak!), output).toEqual([`leak Leak.svelte:${line}`]);
    expect(leak!.findings[0]!.fix).toMatch(/^In the function that the effect or onMount returns, remove/);
  });

  it("names the place of what is slow, and what helps there", { timeout: 600_000 }, async () => {
    const start = `<script lang="ts">\n  import { work } from "./work";\n`;
    const loop = "for (let i = 0; i < 3e7; i++) sum = (sum * 31 + i) % 1000003;";
    const parts: Record<string, [code: string, place: string, title: RegExp, fix: RegExp]> = {
      "Derived.svelte": [
        `${start}  let { rows }: { rows: { id: number }[] } = $props();\n  const total = $derived.by(() => {\n    let sum = rows.length;\n    ${loop}\n    return sum;\n  });\n</script>\n\n<p>{total}</p>\n`,
        "$derived.by",
        /^A \$derived in Derived\.svelte is slow$|^total is slow$/,
        /./,
      ],
      "Effect.svelte": [
        `${start}  let total = $state(0);\n  $effect(() => {\n    let sum = 0;\n    ${loop}\n    total = sum;\n  });\n</script>\n\n<p>{total}</p>\n`,
        "$effect",
        /^An effect in Effect\.svelte is slow$/,
        /right after rendering/,
      ],
      "order-total.svelte": [
        `${start}  let sum = 0;\n  ${loop}\n</script>\n\n<p>{sum}</p>\n`,
        "for (let",
        /^The script of order-total\.svelte is slow$/,
        /<script module>/,
      ],
      "Handler.svelte": [
        `<script lang="ts">\n  let total = $state(0);\n</script>\n\n<button\n  onclick={() => {\n    let sum = total;\n    ${loop}\n    total = sum;\n  }}>Add {total}</button\n>\n`,
        "for (let",
        /^A handler in the markup of Handler\.svelte is slow$/,
        /./,
      ],
      "Spread.svelte": [
        `<script lang="ts">\n  let total = $state(0);\n  const attributes = { class: "wide" };\n</script>\n\n<button {...attributes} onclick={() => {\n    let sum = total;\n    ${loop}\n    total = sum;\n  }}>Add {total}</button>\n`,
        "for (let",
        /^A handler in the markup of Spread\.svelte is slow$/,
        /./,
      ],
      "Sum.svelte": [
        `<script lang="ts">\n  let { rows }: { rows: number[] } = $props();\n  const sum = $derived.by(() => {\n    let sum = rows.length;\n    ${loop}\n    return sum;\n  });\n</script>\n\n<p>{sum}</p>\n`,
        "for (let",
        /^A \$derived in Sum\.svelte is slow$/,
        /^It is in a \$derived already, so make it do less/,
      ],
      "Sorted.svelte": [
        `<script lang="ts">\n  let { rows }: { rows: { name: string }[] } = $props();\n  const all = Array.from({ length: 60000 }, (_, id) => ({ name: \`\${(id * 7919) % 60013}\` }));\n  const first = $derived.by(() => {\n    const names = [...all, ...rows];\n    names.sort((a, b) => a.name.localeCompare(b.name));\n    return names[0].name;\n  });\n</script>\n\n<p>{first}</p>\n`,
        "names.sort",
        /./,
        /^Sort names once: outside of the component, where the data is loaded\.$/,
      ],
      "Statement.svelte": [
        `${start}  export let count = 3;\n  let total = 0;\n  $: {\n    let sum = count;\n    ${loop}\n    total = sum;\n  }\n</script>\n\n<p>{total}</p>\n`,
        "for (let",
        /^A reactive statement in Statement\.svelte is slow$/,
        /./,
      ],
      "Markup.svelte": [
        `<script lang="ts">\n  let { rows }: { rows: { id: number; name: string }[] } = $props();\n  const all = Array.from({ length: 3000 }, (_, id) => id);\n</script>\n\n<ul>\n  {#each rows as row}\n    <li>{all.reduce((sum, id) => sum + all.indexOf(id + row.id), 0)}</li>\n  {/each}\n</ul>\n`,
        "<li>",
        /^The markup of Markup\.svelte is slow$/,
        /^Compute this once in a \$derived/,
      ],
      "Proxy.svelte": [
        `<script lang="ts">\n  const rows = $state(Array.from({ length: 30000 }, (_, id) => ({ id, price: id % 7 })));\n  const total = $derived.by(() => {\n    let sum = 0;\n    for (const row of rows) sum += row.price * row.id;\n    return sum;\n  });\n</script>\n\n<p>{total}</p>\n`,
        "$derived.by",
        /slow, mostly in svelte$/,
        /^Svelte watches every field it reads here: hold large data in \$state\.raw\(\)/,
      ],
      "+page.svelte": [
        `<script lang="ts">\n  import TableRow from "./table-row.svelte";\n  const rows = Array.from({ length: 5000 }, (_, id) => id);\n</script>\n\n<div>\n  {#each rows as id}\n    <TableRow {id} />\n  {/each}\n</div>\n`,
        "<TableRow",
        /1\d,00\d DOM nodes/,
        /^Render only the rows in view/,
      ],
      "List.svelte": [
        `<script lang="ts">\n  const rows = Array.from({ length: 8000 }, (_, id) => ({ id }));\n</script>\n\n<ul>\n  {#each rows as row (row.id)}\n    <li>{row.id}</li>\n  {/each}\n</ul>\n`,
        "<li>",
        /8,00\d DOM nodes/,
        /^Render only the rows in view/,
      ],
    };
    const root = project({
      "table-row.svelte": "<script>\n  let { id } = $props();\n</script>\n\n<div><span>{id}</span></div>\n",
      ...Object.fromEntries(Object.entries(parts).map(([file, [code]]) => [file, code])),
    });
    const { reports, output } = await measure(root, ...Object.keys(parts), ...EVERY_CAUSE);
    expect(reports, output).toHaveLength(Object.keys(parts).length);
    for (const report of reports) {
      const [, place, title, fix] = parts[report.file]!;
      const line = lineOf(path.join(root, report.file), place);
      const found = report.findings.find(({ at }) => at?.file === report.file && Math.abs(at.line - line) <= 2);
      expect.soft(found?.title, reasons(report)).toMatch(title);
      expect.soft(found?.fix, reasons(report)).toMatch(fix);
    }
  });

  it(
    "gives pages of SvelteKit an address, data by the types of their load, and its modules",
    { timeout: 300_000 },
    async () => {
      const root = kitProject({
        ".env": "PUBLIC_NAME=Shop\n",
        "src/lib/server/secret.ts": "export interface Secret { key: string }\n",
        "src/routes/+page.svelte": "<p>Start</p>\n",
        "src/routes/teams/[team]/+page.ts": `export const load = async ({ fetch }) => {
  const people: { name: string; email: string }[] = await (await fetch("/api")).json();
  return { people, isAdmin: true };
};
`,
        "static/logo.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="321" height="9"></svg>`,
        "src/routes/logo/+page.svelte": `<script lang="ts">
  let width = $state(0);
</script>

<img src="/logo.svg" alt="Logo" onload={(event) => (width = (event.currentTarget as HTMLImageElement).naturalWidth)} />
{#if width === 321}<p>Loaded</p>{/if}
`,
        "src/routes/admin/+page.svelte": sees(`import { SECRET } from "$env/static/private";`, "SECRET", ""),
      });
      await passAll(root, {
        "src/routes/teams/[team]/+page.svelte": sees(
          `import { page } from "$app/state";
  import { page as store } from "$app/stores";
  import { browser } from "$app/environment";
  import { goto } from "$app/navigation";
  import { enhance } from "$app/forms";
  import { PUBLIC_NAME, PUBLIC_SHOP_NAME } from "$env/static/public";
  import { work } from "$lib/work";
  import { type Secret } from "$lib/server/secret";
  const none: Secret | undefined = undefined;
  let { data, form } = $props();`,
          "[page.url.pathname, page.params.team, $store.route.id, browser, typeof goto, PUBLIC_NAME, typeof PUBLIC_SHOP_NAME.slice(1), typeof work, data.people.length, /@/.test(data.people[0].email), form]",
          ["/teams/1", "1", "/teams/[team]", true, "function", "Shop", "string", "function", 20, true, undefined],
          `<form method="post" use:enhance><button>Save</button></form>\n<form {@attach enhance()}><button>Send</button></form>`,
        ),
        "src/routes/profile/@[user]/+page.svelte": sees(
          `import { page } from "$app/state";`,
          "[page.url.pathname, page.params.user]",
          ["/profile/@1", "1"],
        ),
        "src/routes/+error.svelte": sees(`import { page } from "$app/state";`, "[page.status, page.error?.message]", [
          404,
          "Not Found",
        ]),
      });
      const { reports, output } = await measure(root, "src/routes/logo/+page.svelte", "src/routes/admin/+page.svelte");
      const [secret, logo] = byName(reports);
      expect(logo!.domNodes, output).toBe(2);
      expect([shown(secret!)]).toEqual([
        [
          "src/routes/admin/+page.svelte skip",
          expect.stringMatching(
            /^src\/routes\/admin\/\+page\.svelte imports \$env\/static\/private, which only runs on the server/,
          ),
        ],
      ]);
    },
  );

  it("knows the aliases of a SvelteKit project in JavaScript", { timeout: 300_000 }, async () => {
    const root = project(
      {
        "jsconfig.json": `{ "compilerOptions": { "paths": { "$parts/*": ["./src/parts/*"] } } }`,
        "src/parts/Part.svelte": "<p>Part</p>\n",
      },
      { "@sveltejs/kit": "*" },
    );
    await passAll(root, {
      "src/Whole.svelte": `<script>\n  import Part from "$parts/Part.svelte";\n</script>\n\n<Part />\n`,
    });
  });

  it("puts around it what the layouts of the app give it", { timeout: 300_000 }, async () => {
    const root = kitProject({
      "src/lib/cart.ts": `import { getContext, setContext } from "svelte";
export const createCart = (name: string) => setContext("cart", { name });
export const useCart = () => getContext<{ name: string }>("cart");
`,
      "src/lib/ThemeProvider.svelte": `<script lang="ts">
  import { setContext } from "svelte";
  let { name, children } = $props();
  setContext("theme", { name });
</script>

{@render children()}
`,
      "src/app.css": ".wide { width: 321px }\n",
      "src/routes/+layout.svelte": `<script lang="ts">
  import "../app.css";
  import ThemeProvider from "$lib/ThemeProvider.svelte";
  let { children } = $props();
</script>

<svelte:head>{@html \`<script type="application/ld+json">\${JSON.stringify({ a: 1 })}</script>\`}</svelte:head>

<ThemeProvider name="dark"><nav>Menu</nav>{@render children()}</ThemeProvider>
`,
      "src/routes/shop/+layout.server.ts": `export const load = () => ({ cart: { name: "" as "Basket" } });\n`,
      "src/routes/shop/+layout.svelte": `<script lang="ts">
  import { createCart } from "$lib/cart";
  const { data, children } = $props();
  createCart(data.cart.name);
</script>


{@render children()}
`,
      "src/routes/shop/+page.svelte": `<script>\n  import Total from "$lib/Total.svelte";\n</script>\n\n<Total />\n`,
      "src/lib/Total.svelte": `<script lang="ts">
  import { getContext, onMount } from "svelte";
  import { useCart } from "./cart";
  const seen = [getContext<{ name: string }>("theme").name, useCart().name];
  let place: HTMLElement;
  let width = $state(0);
  onMount(() => void (width = place.offsetWidth));
</script>

<p class="wide" bind:this={place}>{seen.join()} {width}</p>
{#if width === 321 && seen.join() === "dark,Basket"}<button>Right</button>{/if}
`,
    });
    write(root, { ".gitignore": "node_modules\n.svelte-kit\n" });
    commitAll(root);
    const { reports, output } = await measure(root, "src/lib/Total.svelte", ...PATIENT);
    expect(reports.map(shown), output).toEqual([
      ["src/lib/Total.svelte pass", "Wrapped in providers from src/routes/+layout.svelte."],
    ]);
    // The text and the button, so without the menu of the layout.
    expect(reports[0]!.domNodes, output).toBe(2);
  });

  it(
    "finds what sets a context, makes up what nothing sets, and leaves optional ones alone",
    { timeout: 300_000 },
    async () => {
      const root = project({
        "tabs.ts": `import { getContext, setContext } from "svelte";
const KEY = Symbol("tabs");
export const setTabs = (value: { active: string }) => setContext(KEY, value);
export const useTabs = () => getContext<{ active: string }>(KEY);
`,
        "Tabs.svelte": `<script lang="ts">
  import { setTabs } from "./tabs";
  let { children } = $props();
  setTabs({ active: "first" });
</script>

<div role="tablist">{@render children()}</div>
`,
        "Tab.svelte": `<script lang="ts">
  import { useTabs } from "./tabs";
  const tabs = useTabs();
</script>

<button aria-selected={tabs.active === "first"}>Tab {tabs.active}</button>
`,
        "Field.svelte": `<script lang="ts">
  import { getContext } from "svelte";
  const form = getContext<{ labels: string[]; name: string }>("form-field");
  const scope = getContext<string>("optional-scope");
  if (scope) throw new Error("not optional any more");
</script>

<ul>{#each form.labels as label}<li>{label}</li>{/each}</ul>
`,
        ...at("node_modules/@tanstack/svelte-query", {
          "package.json": `{ "name": "@tanstack/svelte-query", "type": "module", "svelte": "./index.js", "exports": { ".": { "svelte": "./index.js" }, "./package.json": "./package.json" } }`,
          "index.js": `import { getContext } from "svelte";
export { default as QueryClientProvider } from "./Provider.svelte";
export class QueryClient {}
export const createQuery = () => {
  if (!(getContext("client") instanceof QueryClient)) throw new Error("No QueryClient was found in Svelte context. Did you forget to wrap your component with QueryClientProvider?");
  return { data: "Ada" };
};
`,
          "Provider.svelte": `<script>\n  import { setContext } from "svelte";\n  let { client, children } = $props();\n  setContext("client", client);\n</script>\n\n{@render children()}\n`,
        }),
        "Chain.svelte": `<script lang="ts">
  import { getContext } from "svelte";
  const nameOf = (key: string) => getContext<{ name: string }>(key).name.toUpperCase();
  const names = [nameOf("first"), nameOf("second"), nameOf("third")];
</script>

<p>{names.join()}</p>
`,
        "Both.svelte": `<script lang="ts">
  import { getContext } from "svelte";
  const [left, right] = [getContext<{ name: string }>("left"), getContext<{ title: string }>("right")];
</script>

<p>{left.name.toUpperCase()} {right.title.toUpperCase()}</p>
`,
        // Made up, the optional one in the middle would lack its function.
        "Radio.svelte": `<script lang="ts">
  import { getContext } from "svelte";
  const user = getContext<{ name: string }>("user").name.toUpperCase();
  const isValid = getContext<{ check(id: string): boolean } | undefined>("form")?.check("a") ?? true;
  const group = getContext<{ value: string }>("radio-group").value.toUpperCase();
</script>

<p>{user} {isValid} {group}</p>
`,
        "Users.svelte": `<script lang="ts">\n  import { createQuery } from "@tanstack/svelte-query";\n  const users = createQuery();\n</script>\n\n<p>{users.data}</p>\n`,
        "Broken.svelte": `<script lang="ts">
  import { getContext } from "svelte";
  if (!(getContext("form-field") instanceof Map)) throw new Error("needs a form");
</script>

<p>Never</p>
`,
      });
      const { reports, output } = await measure(
        root,
        "Tab.svelte",
        "Field.svelte",
        "Chain.svelte",
        "Both.svelte",
        "Radio.svelte",
        "Users.svelte",
        "Broken.svelte",
        ...PATIENT,
      );
      const said = Object.fromEntries(reports.map((one) => [one.file, shown(one)]));
      expect(said["Tab.svelte"], output).toEqual(["Tab.svelte pass", "Wrapped in providers from Tabs.svelte."]);
      expect(said["Field.svelte"], output).toEqual([
        "Field.svelte pass",
        "What the context has for form-field is made up, since nothing sets it here.",
      ]);
      expect(said["Chain.svelte"], output).toEqual([
        "Chain.svelte pass",
        "What the context has for first, second, third is made up, since nothing sets it here.",
      ]);
      expect(said["Both.svelte"]![0], output).toBe("Both.svelte pass");
      expect(said["Radio.svelte"], output).toEqual([
        "Radio.svelte pass",
        "What the context has for user, radio-group is made up, since nothing sets it here.",
      ]);
      expect(said["Users.svelte"]![0], output).toBe("Users.svelte pass");
      expect(said["Broken.svelte"]!.slice(0, 2), output).toEqual([
        "Broken.svelte error",
        expect.stringMatching(/^"needs a form"/),
      ]);
    },
  );

  it("reports what a <svelte:boundary> catches, and fills the contexts in it", { timeout: 300_000 }, async () => {
    const around = (part: string) => `<script lang="ts">
  import Part from "./${part}.svelte";
  let { title }: { title: string } = $props();
</script>

<svelte:boundary><Part {title} />{#snippet failed()}<p>Something broke</p>{/snippet}</svelte:boundary>
`;
    const root = project({
      "Bad.svelte": `<script lang="ts">\n  let { title }: { title: string } = $props();\n  throw new Error("no " + title.length);\n</script>\n`,
      "Grid.svelte": `<script lang="ts">
  import { getContext } from "svelte";
  const grid = getContext<{ rows: string[] }>("grid-data");
</script>

<ul>{#each grid.rows as row}<li>{row}</li>{/each}</ul>
`,
      "Caught.svelte": around("Bad"),
      "Filled.svelte": around("Grid"),
    });
    const { reports, output } = await measure(root, "Caught.svelte", "Filled.svelte");
    const [caught, filled] = byName(reports);
    expect(caught, output).toMatchObject({ verdict: "error", error: { at: { file: "Bad.svelte", line: 3 } } });
    expect(filled!.domNodes, output).toBeGreaterThan(20);
  });

  it("refuses what it cannot measure and says what to do", { timeout: 300_000 }, async () => {
    const view = { "View.svelte": "<p>View</p>\n" };
    const saidOf = async (root: string) => (await measure(root, "View.svelte")).reports.map(({ error }) => error);
    const old = tempDir({
      "package.json": manifest({ svelte: "^4.0.0" }),
      ...installed("svelte", "", {
        version: "4.2.8",
        type: "module",
        exports: { ".": "./index.js", "./package.json": "./package.json" },
      }),
      ...view,
    });
    const missing = tempDir({ "package.json": manifest({ svelte: "*" }), ...view });
    expect(await saidOf(old)).toMatchObject([{ message: "This project has Svelte 4.2.8. 120fps needs Svelte 5." }]);
    const mail = project({ "Mail.tsx": "export default ({ name }: { name: string }) => <p>{name}</p>;\n" });
    const { reports, output } = await measure(mail, "Mail.tsx");
    expect(reports.map(shown), output).toEqual([
      ["Mail.tsx skip", expect.stringMatching(/^Mail\.tsx is no Svelte component/)],
    ]);
    expect(await saidOf(missing)).toMatchObject([
      { message: expect.stringMatching(/svelte is not installed/), fix: expect.stringMatching(/install/) },
    ]);
  });

  it("goes without the types that SvelteKit has not written yet", { timeout: 300_000 }, async () => {
    for (const written of ["$app/tsconfig", "./.svelte-kit/tsconfig.json"]) {
      const root = project(
        {
          "tsconfig.json": `{ "extends": "${written}" }`,
          "View.svelte": sees(`import { nameOf } from "./name.ts";`, "nameOf(4)", "4"),
          "name.ts": "export const nameOf = (id: number): string => String(id);\n",
        },
        { "@sveltejs/kit": "*" },
      );
      const { reports, output } = await measure(root, "View.svelte");
      expect(reports.map(shown), output).toEqual([
        [
          "View.svelte pass",
          "SvelteKit has not written its types yet, so data is made up by its names. Run: npx svelte-kit sync",
        ],
      ]);
    }
  });

  it("compiles with Svelte itself where the project has no plugin for Vite", { timeout: 300_000 }, async () => {
    const shared = { "shared.svelte.ts": `export const state = $state({ count: 4 });\n` };
    await passAll(project(shared, {}, ["@sveltejs/vite-plugin-svelte"]), {
      "Styled.svelte": `<script lang="ts">
  import { state } from "./shared.svelte.ts";
  let { title }: { title: string } = $props();
  let place: HTMLElement;
  $effect(() => {
    if (place.offsetWidth !== 321 || state.count !== 4) throw new Error(\`\${place.offsetWidth} \${state.count}\`);
  });
</script>

<h2 bind:this={place}>{title}</h2>

<style>
  h2 { width: 321px }
</style>
`,
    });
  });

  it(
    "takes scenes from a sidecar, a story and a setup file, and writes the sidecar",
    { timeout: 300_000 },
    async () => {
      const card = `<script lang="ts">
  import { getContext } from "svelte";
  let { title, children }: { title: string; children?: import("svelte").Snippet } = $props();
  if (!/^(Mine|Told)$/.test(title) || getContext("shop") !== "Corner") throw new Error(title);
</script>

<h2>{title}</h2>
{@render children?.()}
`;
      const root = project({
        "120fps.setup.ts": `export const context = new Map([["shop", "Corner"]]);\n`,
        "Mine.svelte": card,
        "Mine.120fps.ts": `export default { title: "Mine" };\n`,
        "Told.svelte": card,
        "Told.stories.ts": `import Told from "./Told.svelte";\nexport default { component: Told };\nexport const First = { args: { title: "Told" } };\n`,
        "Drawn.svelte": "<p>Drawn</p>\n",
        "Drawn.stories.svelte": `<script module>\n  import { defineMeta } from "@storybook/addon-svelte-csf";\n  const { Story } = defineMeta({});\n</script>\n\n<Story name="First" />\n`,
        "Fresh.svelte": `<script lang="ts">\n  import type { Snippet } from "svelte";\n  let { title, icon }: { title: string; icon: Snippet } = $props();\n</script>\n\n<h2>{title} {@render icon()}</h2>\n`,
      });
      const written = await run(root, ["Fresh.svelte", "--init"]);
      expect(written.code, written.output).toBe(0);
      const { reports, output } = await measure(
        root,
        "Mine.svelte",
        "Told.svelte",
        "Drawn.svelte",
        "Fresh.svelte",
        ...PATIENT,
      );
      const seen = Object.fromEntries(
        reports.map(({ file, verdict, props, scene }) => [file, [verdict, props, scene]]),
      );
      expect(seen, output).toEqual({
        "Mine.svelte": ["pass", "Mine.120fps.ts", "sidecar"],
        "Told.svelte": ["pass", "Told.stories.ts", "First"],
        "Drawn.svelte": ["pass", "none", "default"],
        "Fresh.svelte": ["pass", "Fresh.120fps.ts", "sidecar"],
      });
    },
  );

  it("compares with the last commit", { timeout: 300_000 }, async () => {
    const view = (calls: string) => `<script lang="ts">
  import { work } from "./work";
  let { name }: { name: string } = $props();
  const total = $derived(${calls} + name.length);
</script>

<p>{total}</p>
`;
    const root = project({
      ".gitignore": "node_modules\n",
      "Slower.svelte": view("1"),
      "Same.svelte": view("work(1)"),
    });
    commitAll(root);
    write(root, { "Slower.svelte": view("work(1) + work(2) + work(3) + work(4)"), "Same.svelte": view("work(2)") });
    const { reports, code, output } = await measure(root, "--vs", "HEAD");
    expect(code, output).toBe(1);
    const changes = Object.fromEntries(
      reports.map(({ file, metrics }) => [file, metrics.find(({ name }) => name === "mount")?.change]),
    );
    expect(changes, output).toEqual({ "Slower.svelte": "slower", "Same.svelte": "same" });
    const slower = reports.find(({ file }) => file === "Slower.svelte")!;
    expect(causes(slower).join(), output).toMatch(/hot-function (work\.ts:\d|Slower\.svelte:4)/);
  });
});
