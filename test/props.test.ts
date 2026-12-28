import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type * as Ahead from "../src/props-ahead.js";
import { CLI, installed, manifest, run, tempDir, type Files } from "./files.js";

const component = (props: string, parameter = "props") =>
  `export default function Subject(${parameter}: ${props}) { return null; }`;
const vue = (script: string) => `<script setup lang="ts">\n${script}\n</script>\n<template><p /></template>`;
const text = expect.stringMatching(/\S/);
const amount = expect.stringMatching(/^[1-9]\d*$/);
const date = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/);

/** What `--init` writes for each of these files, by the name of the file. */
async function sidecars(files: Files) {
  const root = tempDir({ "tsconfig.json": "{}", "package.json": manifest({ react: "*" }), ...files });
  const { output } = await run(root, [".", "--init"]);
  const names = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => /\.120fps\./.test(name));
  const texts = names.map((name) => [path.parse(name).name, readFileSync(path.join(root, name), "utf8")]);
  return { output, written: Object.fromEntries(texts) as Files };
}
const propsIn = (code = "") =>
  new Function(`return ${code.replace(/^[^]*?^export default /m, "").replace(/;\s*$/, "")}`)();

describe("--init writes props that make the component show something", () => {
  const rows = { rows: expect.any(Array) };
  const cases: Record<string, [title: string, source: string, props: object]> = {
    Texts: [
      "texts and numbers that fit their names",
      component(
        "{ title: string; email: string; avatarUrl: string; href: string; siteUrl: string; id: string; createdAt: string; itemCount: number; year: number }",
      ),
      {
        title: text,
        email: expect.stringMatching(/^\S+@\S+\.\w+$/),
        avatarUrl: expect.stringMatching(/^data:image\//),
        href: "https://example.com/",
        siteUrl: "https://example.com/",
        id: "id-0",
        createdAt: date,
        itemCount: 20,
        year: 2024,
      },
    ],
    Amounts: [
      "amounts, months and ranges that code can parse",
      component(
        "{ amount: string; price: string; total: string; cost: string; month: string; range: { from: string; to: string }; link: { to: string } }",
      ),
      {
        ...{ amount, price: amount, total: amount, cost: amount },
        month: expect.stringMatching(/^\d{4}-\d{2}$/),
        range: { from: date, to: date },
        link: { to: "#" },
      },
    ],
    // Neither a node of the page nor a class for the styles.
    Pods: [
      "data whose fields are called like those of the page",
      component(
        '{ pod: { nodeName: string; status: "Running" | "Failed"; restarts: number }; class?: { pupils: string[] } }',
      ),
      {
        pod: { nodeName: text, status: "Running", restarts: expect.any(Number) },
        class: { pupils: expect.arrayContaining([text]) },
      },
    ],
    Snakes: [
      "snake_case like camelCase, and nothing that would hide or spoil the content",
      component(
        "{ currency_code: string; balance: string; priceRange: { min: string; max: string }; query: string; emailError?: string }",
      ),
      { currency_code: "USD", balance: "3", priceRange: { min: "3", max: "20" }, query: "" },
    ],
    Formats: [
      "ids, addresses and versions in their usual form",
      component(
        "{ uuid: string; zipCode: string; ipAddress: string; version: string; domain: string; mimeType: string; slug: string; iban: string }",
      ),
      {
        ...{ uuid: "00000000-0000-4000-8000-000000000000", zipCode: "10001", ipAddress: "192.0.2.1", version: "1.2.3" },
        ...{ domain: "example.com", mimeType: "image/png", slug: "slug-0", iban: "DE89370400440532013000" },
      },
    ],
    Unions: [
      "the member of a union that has something to show",
      `enum State { Empty = "e", Ready = "r" }\n${component(
        `{ few: 0 | 1 | 2 | 12; state: "loading" | "error" | "success"; width: "" | "none" | "Pending" | "wide"; mode: "idle" | "hidden"; size: State }`,
      )}`,
      { few: 1, state: "success", width: "wide", mode: "idle", size: "r" },
    ],
    Generic: [
      "a generic component 20 entries with their own ids",
      "export default function Subject<T extends { id: number; name: string }>(props: { rows: T[] }) { return null; }",
      rows,
    ],
    Bracket: [
      "a value to props whose defaults hold brackets",
      component("{ mark?: string; name: string }", '{ mark = "(", name }'),
      { name: text },
    ],
    Element: [
      "the name of an element to what the code makes one with",
      `import { createElement } from "react";
export default function Subject({ tag, badge }: { tag: string; badge: string }) { return createElement(tag, null, badge); }`,
      { tag: "div", badge: text },
    ],
    Badge: [
      "a text to a tag that only shows",
      component("{ tag: string; priceTag: string }", "{ tag, priceTag }"),
      { tag: expect.not.stringMatching(/^div$/), priceTag: expect.not.stringMatching(/^div$/) },
    ],
    Anchor: [
      "something that answers to an element of the page",
      component("{ container: HTMLDivElement; anchor: HTMLButtonElement | null }"),
      { container: expect.anything(), anchor: expect.anything() },
    ],
    Snippets: [
      "an object of the project that only shares the name of Svelte's",
      `interface Snippet { id: string; code: string }\n${component("{ snippet: Snippet }")}`,
      { snippet: { id: "id-0", code: text } },
    ],
    Streams: [
      "an object of the project that only shares the name of a class of RxJS",
      `type Observable = { id: string } & { code: string }\n${component("{ stream: Observable }")}`,
      { stream: { id: "id-0", code: text } },
    ],
    Feeds: [
      "an object in place of a class of RxJS that only another package can load",
      `import type { Feed } from "feeds";\n${component("{ feed: Feed }")}`,
      { feed: { id: "id-0", entries: expect.any(Object) } },
    ],
    Shared: [
      "values to types that a file with markup exports",
      `import type { RowProps } from "./Row.vue";\n${component("RowProps")}`,
      rows,
    ],
    Typed: ["Vue's typed defineProps", vue("defineProps<{ rows: { id: number; name: string }[] }>();"), rows],
    Runtime: [
      "Vue's runtime defineProps",
      vue(
        `import type { PropType } from "vue";\ndefineProps({ rows: { type: Array as PropType<{ id: number; name: string }[]>, required: true } });`,
      ),
      rows,
    ],
    Defaults: [
      "Vue's withDefaults only what its defaults leave empty",
      vue(
        `withDefaults(defineProps<{ rows?: { id: number; name: string }[]; tags?: string[]; title?: string; tone?: string }>(), { rows: () => [], tags: () => ["a"], title: "Known" });`,
      ),
      { ...rows, tone: text },
    ],
    Flags: [
      "what is optional, but no switches and nothing that has a default",
      component(
        `{ label: string; hint?: string; tone?: "calm" | "loud"; tags?: string[]; compact?: boolean; open?: boolean; openPopover: boolean; isModalOpen: boolean }`,
        `{ label, tone = "loud", tags = ["a"] }`,
      ),
      { label: "Label", hint: text, open: true, openPopover: true, isModalOpen: true },
    ],
    Named: [
      "a list only where the one that its default names is empty",
      `import { some, none, frozen } from "./lists";\nconst made = Array.from({ length: 300 }, (_, i) => \`\${i}\`);\n${component(
        "{ some?: string[]; none?: string[]; frozen?: string[]; made?: string[]; given?: string[] }",
      ).replace(
        "return null",
        "const { some: a = some, none: b = none, frozen: d = frozen, made: c = made, given = [] } = props; return null",
      )}`,
      { none: Array(20).fill(text), frozen: Array(20).fill(text), given: Array(20).fill(text) },
    ],
    NamedVue: [
      "Vue the same",
      vue(
        `const made = Array.from({ length: 300 }, (_, i) => String(i));\nwithDefaults(defineProps<{ made?: string[]; none?: string[]; title: string }>(), { made: () => made, none: () => [] });`,
      ),
      { none: Array(20).fill(text), title: "Title" },
    ],
    Member: [
      "the member with the most data of a discriminated union",
      component(
        `{ state: { status: "loading" } | { status: "ready"; rows: string[] } | { status: "failed"; message: string } }`,
      ),
      { state: { status: "ready", rows: Array(20).fill(text) } },
    ],
    Columns: [
      "columns the keys of the rows",
      "export default function Subject<T extends { city: string }>(props: { rows: T[]; columns: { key: keyof T }[] }) { return null; }",
      { ...rows, columns: expect.arrayContaining([expect.objectContaining({ key: "city" })]) },
    ],
    Chart: [
      "a chart that a library types its labels, but no title",
      `import type { Data } from "chart";\n${component("{ data: Data<string> }")}`,
      { data: { labels: [text, text, text], datasets: expect.any(Array) } },
    ],
    Sanity: [
      "a Sanity reference that the image builder can read",
      component("{ asset: { _ref: string } }"),
      { asset: { _ref: expect.stringMatching(/^image-\w+-\d+x\d+-\w+$/) } },
    ],
  };
  const route = (options: string) => `import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/")(${options});
function Home(props: { title: string }) { return null; }`;
  let [output, written] = ["", {} as Files];
  beforeAll(async () => {
    const chart = "export interface Data<Label> { labels?: Label[]; title?: string; datasets: { data: number[] }[] }";
    const files = Object.entries(cases).map(([name, [, source]]) => [
      `${name}.${source.startsWith("<script") ? "vue" : "tsx"}`,
      source,
    ]);
    ({ output, written } = await sidecars({
      ...Object.fromEntries(files),
      ...installed("chart", "", { types: "index.d.ts" }),
      "node_modules/chart/index.d.ts": chart,
      ...installed("feeds", "", { types: "index.d.ts" }),
      "node_modules/feeds/index.d.ts": `import type { Observable } from "rxjs";\nexport interface Feed { id: string; entries: Observable<string> }\n`,
      ...installed("feeds/node_modules/rxjs", "", { types: "index.d.ts" }),
      "node_modules/feeds/node_modules/rxjs/index.d.ts":
        "export declare class Observable<T> { last: T; subscribe(next: (value: T) => void): void }\n",
      "Elements.tsx": `import type { ComponentType, ReactNode } from "react";\n${component(
        "{ trigger: JSX.Element; other: React.ReactElement; children: ReactNode; icon: ComponentType<{ className?: string }> }",
      )}`,
      "lists.ts": `export const some = ["a"];\nexport const none: string[] = [];\nexport const frozen = Object.freeze([] as string[]) as string[];`,
      "Row.vue": `<script lang="ts">\nexport interface RowProps { rows: { id: number; name: string }[] }\n</script>\n<template><p /></template>`,
      "Callbacks.tsx": component(
        "{ onSave: () => void; getLabel: (id: number) => string; isVisible: (row: string) => boolean; load: () => Promise<string[]>; when: Date }",
      ),
      "next/tsconfig.json": `{ "compilerOptions": { "jsx": "preserve" } }`,
      "next/Kept.tsx": component("{ trigger: JSX.Element }"),
      "Home.tsx": route("{ component: Home }"),
      "Loader.tsx": route("{ loader: () => 1 }"),
      "Broken.tsx": "export default function Card() {\n  return <p>{title</p>;\n}\n",
      "Data.tsx": "export default function tableData() { return { columns: [], rows: [] }; }",
      "Saga.tsx": "export default function withSaga(key: string) { return (Wrapped: unknown) => Wrapped; }",
    }));
  });

  it.each(Object.entries(cases).map(([name, [title, , props]]) => [title, name, props] as const))(
    "gives %s",
    (_, name, expected) => {
      const props = propsIn(written[`${name}.120fps`]);
      expect(props).toEqual(expected);
      if (expected !== rows) return;
      expect(new Set(props.rows.map(({ id }: { id: number }) => id)).size).toBe(20);
      expect(props.rows[0].name).toEqual(text);
    },
  );

  it("gives elements, content and icons something that renders", () => {
    const svg = '<svg width="16" height="16"><circle cx="8" cy="8" r="6" /></svg>';
    const element = "trigger: <span>Text</span>,";
    for (const part of [element, "other: <span>Text</span>,", 'children: "', `icon: () => ${svg},`])
      expect(written["Elements.120fps"]).toContain(part);
    expect(written["Kept.120fps"]).toContain(element);
  });

  it("makes callbacks that return what their type promises", async () => {
    const { onSave, getLabel, isVisible, load, when } = propsIn(written["Callbacks.120fps"]);
    expect(onSave()).toBeUndefined();
    expect(getLabel(1)).toEqual(text);
    // A filter that rejects everything would leave the list empty.
    expect(isVisible("row")).toBe(true);
    await expect(load()).resolves.toContainEqual(text);
    expect(when).toBeInstanceOf(Date);
  });

  it("takes the component that a TanStack route names, and says why a file has none", () => {
    expect(propsIn(written["Home.120fps"])).toEqual({ title: "Title" });
    for (const [file, message] of [
      ["Loader", "exports no component"],
      ["Broken", "Syntax error: '}' expected."],
      ["Data", "exports no component"],
      ["Saga", "exports no component"],
    ])
      expect(output).toMatch(new RegExp(`^${file}\\.tsx: .*${message}`, "m"));
  });
});

// The run would only take longer without it, and nothing else would tell.
it("reads the props of the export that was named on a thread, and nothing where that fails", async () => {
  const { readAhead, propsAhead }: typeof Ahead = await import(new URL("props-ahead.js", pathToFileURL(CLI)).href);
  const files = {
    "Card.tsx": `export const Card = () => null;\nexport const Row = (props: { count: number }) => null;`,
  };
  const root = tempDir({ "package.json": manifest({ react: "*" }), ...files });
  const [card, missing] = ["Card.tsx", "Missing.tsx"].map((name) => path.join(root, name)) as [string, string];
  readAhead(card, undefined, "Row");
  readAhead(missing);
  expect(await propsAhead(card, "Row")).toMatchObject({ made: { exportName: "Row", props: [["count", "20"]] } });
  expect(await propsAhead(missing)).toBeUndefined();
});
