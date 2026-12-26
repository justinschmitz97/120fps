import { afterEach, describe, expect, it } from "vitest";
import { findProject } from "../src/project.js";
import { synthesizeProps } from "../src/props.js";
import { NothingToMeasure } from "../src/types.js";
import { storyScenes } from "../src/runtime/react.js";
import { excerpt, storiesOf } from "../src/runtime/scenes.js";
import { anyValue } from "../src/runtime/values.js";
import { tempDir, VUE_SCRATCH } from "./files.js";

// Vitest gives up when a file of synchronous tests answers nothing for a minute, as on a slow CI machine.
afterEach(() => new Promise((done) => setImmediate(done)));

const h = (type: unknown, props: unknown) => ({ type, props });

/** Component source in, the scenes the browser would render out; `props` are those of the first one. */
function scenesOf<Props = Record<string, unknown>>(
  source: string,
  name = "Subject.tsx",
  files: Record<string, string> = {},
  lib?: (from: string) => unknown,
) {
  const isVue = name.endsWith(".vue");
  const root = tempDir(
    {
      "package.json": `{ "dependencies": { "${isVue ? "vue" : "react"}": "*" } }`,
      "tsconfig.json": "{}",
      [name]: source,
      ...files,
    },
    isVue ? VUE_SCRATCH : undefined,
  );
  const file = `${root}/${name}`;
  const made = synthesizeProps(file, undefined, findProject(file));
  const scenes: { name: string; props: Props }[] = new Function("h", "any", "lib", "use", `return ${made.source}`)(
    h,
    anyValue,
    lib,
    (hook: () => unknown) => hook(),
  );
  return { scenes, props: scenes[0]!.props, fallbacks: made.fallbacks };
}

const component = (props: string, parameter = "props") =>
  `export default function Subject(${parameter}: ${props}) { return null; }`;
const vue = (script: string) => `<script setup lang="ts">\n${script}\n</script>\n<template><div /></template>`;

type Row = { id: string | number; name: string };
const ids = (rows: Row[]) => new Set(rows.map(({ id }) => id)).size;

describe("props made up from types", () => {
  it("fills strings and numbers with what their names ask for", () => {
    const { props } = scenesOf(
      component(
        "{ title: string; email: string; avatarUrl: string; href: string; siteUrl: string; id: string; createdAt: string; itemCount: number; year: number }",
      ),
    );
    expect(props).toEqual({
      title: expect.stringMatching(/\S/),
      email: expect.stringMatching(/^\S+@\S+\.\w+$/),
      avatarUrl: expect.stringMatching(/^data:image\//),
      href: "https://example.com/",
      siteUrl: "https://example.com/",
      id: "id-0",
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      itemCount: 20,
      year: 2024,
    });
  });

  it("fills amounts, months and date ranges with what code can parse", () => {
    type Given = Record<"range" | "link", Record<string, string>> & Record<string, string>;
    const { props } = scenesOf<Given>(
      component(
        "{ amount: string; price: string; total: string; cost: string; month: string; range: { from: string; to: string }; link: { to: string } }",
      ),
    );
    for (const name of ["amount", "price", "total", "cost"]) expect(Number(props[name])).toBeGreaterThan(0);
    expect(props.month).toMatch(/^\d{4}-\d{2}$/);
    expect(Date.parse(props.range.from!)).not.toBeNaN();
    expect(Date.parse(props.range.to!)).not.toBeNaN();
    expect(props.link.to).toBe("#");
  });

  it("reads snake_case like camelCase and leaves what would hide or spoil the content", () => {
    const { props } = scenesOf<Record<string, string> & { priceRange: object; emailError?: string }>(
      component(
        "{ currency_code: string; balance: string; priceRange: { min: string; max: string }; query: string; emailError?: string }",
      ),
    );
    expect(props).toEqual({ currency_code: "USD", balance: "3", priceRange: { min: "3", max: "3" }, query: "" });
  });

  it.each([
    ["JSX.Element", "preserve"],
    ["React.ReactElement", "preserve"],
    ["JSX.Element", "react-jsx"],
  ])("makes an element for a global %s that no import brings in, with jsx %s", (type, jsx) => {
    const files = { "tsconfig.json": `{ "compilerOptions": { "jsx": "${jsx}" } }` };
    const { props } = scenesOf(component(`{ trigger: ${type} }`), "Subject.tsx", files);
    expect(props.trigger).toEqual(h("span", null));
  });

  it.each([
    ["0 | 1 | 2 | 12", 1],
    [`"loading" | "error" | "success"`, "success"],
    [`"" | "none" | "Pending" | "wide"`, "wide"],
    [`"idle" | "hidden"`, "idle"],
    ["State", "r"],
  ])("shows of %s the member %j, which has something to show", (union, shown) => {
    const source = `enum State { Empty = "e", Ready = "r" }\n${component(`{ mode: ${union} }`)}`;
    expect(scenesOf(source).props.mode).toBe(shown);
  });

  it.each([
    ["a list of objects", component("{ rows: { id: string; name: string }[] }")],
    [
      "a generic component",
      `export default function Subject<T extends { id: number; name: string }>(props: { rows: T[] }) { return null; }`,
    ],
    ["Vue's typed defineProps", vue("defineProps<{ rows: { id: number; name: string }[] }>();"), "Subject.vue"],
    [
      "Vue's runtime defineProps",
      vue(
        `import type { PropType } from "vue";\ndefineProps({ rows: { type: Array as PropType<{ id: number; name: string }[]>, required: true } });`,
      ),
      "Subject.vue",
    ],
    [
      "withDefaults with an empty list",
      vue("withDefaults(defineProps<{ rows?: { id: number; name: string }[] }>(), { rows: () => [] });"),
      "Subject.vue",
    ],
  ])("gives %s 20 entries with their own ids", (_, source, name?: string) => {
    const { props } = scenesOf<{ rows: Row[] }>(source, name);
    expect(props.rows).toHaveLength(20);
    expect(ids(props.rows)).toBe(20);
    expect(props.rows[0]!.name).toEqual(expect.any(String));
  });

  it("renders the first member of a union and each other one as its own scene", () => {
    const { scenes, props } = scenesOf<{ size: string }>(component(`{ size: "small" | "large" }`));
    expect(props.size).toBe("small");
    expect(scenes.map((scene) => scene.props.size)).toContain("large");
  });

  it("leaves defaults and flags alone at first and tries them in other scenes", () => {
    const source = component(
      `{ label: string; hint?: string; tone?: "calm" | "loud"; compact?: boolean; open?: boolean }`,
      `{ label, tone = "loud" }`,
    );
    const { scenes, props } = scenesOf(source);
    expect(Object.keys(props).sort()).toEqual(["hint", "label", "open"]);
    expect(props.open).toBe(true);
    expect(Object.keys(scenes.find(({ name }) => name === "required props only")!.props)).toEqual(["label"]);
    expect(scenes.map((scene) => scene.props)).toEqual(
      expect.arrayContaining([expect.objectContaining({ compact: true }), expect.objectContaining({ tone: "calm" })]),
    );
  });

  it("makes callbacks callable and lets them return what their type promises", async () => {
    type Callbacks = {
      onSave: () => void;
      getLabel: (id: number) => string;
      isVisible: (row: string) => boolean;
      load: () => Promise<string[]>;
    };
    const { props } = scenesOf<Callbacks>(
      component(
        "{ onSave: () => void; getLabel: (id: number) => string; isVisible: (row: string) => boolean; load: () => Promise<string[]> }",
      ),
    );
    expect(props.onSave()).toBeUndefined();
    expect(props.getLabel(1)).toEqual(expect.any(String));
    // A filter that rejects everything would leave the list empty.
    expect(props.isVisible("row")).toBe(true);
    await expect(props.load()).resolves.toContainEqual(expect.any(String));
  });

  it("gives content, components and dates something that renders", () => {
    type Given = { children: unknown; icon: (props: object) => { type: string }; when: Date };
    const source = `import type { ComponentType, ReactNode } from "react";\n${component("{ children: ReactNode; icon: ComponentType<{ className?: string }>; when: Date }")}`;
    const { props } = scenesOf<Given>(source);
    expect(props.children).toEqual(expect.any(String));
    expect(props.icon({}).type).toBe("svg");
    expect(props.when).toBeInstanceOf(Date);
  });

  it.each([
    ["the props", "", (scene: object) => scene],
    ["one of them", "state: ", (scene: object) => (scene as { state: object }).state],
  ])("shows the member with the most data first when %s are a discriminated union", (_, prop, read) => {
    const union = `{ status: "loading" } | { status: "ready"; rows: string[] } | { status: "failed"; message: string }`;
    const { scenes } = scenesOf<object>(component(prop ? `{ ${prop}${union} }` : union));
    expect(read(scenes[0]!.props)).toEqual({ status: "ready", rows: expect.arrayContaining([expect.any(String)]) });
    expect(scenes.map(({ props }) => read(props))).toEqual(
      expect.arrayContaining([{ status: "loading" }, { status: "failed", message: "Message" }]),
    );
    expect(new Set(scenes.map(({ name }) => name)).size).toBe(scenes.length);
  });

  it("also leaves out an optional prop that hides everything else", () => {
    const { scenes } = scenesOf(
      `export default function Subject({ notice, rows }: { notice?: string; rows: string[] }) {
        if (notice) return <p>{notice}</p>;
        return <ul>{rows}</ul>;
      }`,
    );
    expect(scenes.find(({ name }) => name === "notice=none")?.props).toMatchObject({ notice: undefined });
  });

  it("fills rows whose type is left open, and columns with the keys of a known one", () => {
    const table = (row: string) =>
      `export default function Subject<T extends ${row}>(props: { rows: T[]; columns: { key: keyof T }[] }) { return null; }`;
    type Given = { rows: Record<string, unknown>[]; columns: { key: string }[] };
    const open = scenesOf<Given>(table("object")).props;
    expect(String(open.rows[1]![open.columns[0]!.key])).toMatch(/\w/);
    const known = scenesOf<Given>(table("{ city: string }")).props;
    expect(known.columns[0]!.key).toBe("city");
  });

  it("fills Vue's empty slots and keeps the defaults of its props", () => {
    type Given = { "v-slots": Record<string, () => string> };
    const source = `<script setup lang="ts">
      withDefaults(defineProps<{ title?: string; tone?: string; rows?: string[] }>(), { title: "Known", rows: () => [] });
      </script>
      <template><slot /><slot name="footer" /><slot name="icon">*</slot></template>`;
    const { props } = scenesOf<Given>(source, "Subject.vue");
    expect(Object.keys(props).sort()).toEqual(["rows", "tone", "v-slots"]);
    expect(Object.entries(props["v-slots"]).map(([name, slot]) => [name, slot()])).toEqual([
      ["default", "Text"],
      ["footer", "Text"],
    ]);
  });

  it("answers what is read from objects below the depth limit", () => {
    type Given = { a: { b: { c: { d: { e: { price: { amount: string } } } } } } };
    const { props } = scenesOf<Given>(component("{ a: { b: { c: { d: { e: { price: { amount: string } } } } } } }"));
    expect(String(props.a.b.c.d.e.price.amount)).toBe("1");
  });

  it("reads what untyped JavaScript does with its props", () => {
    const list = scenesOf<{ items: unknown[] }>(
      "export default function Subject({ items = [] }) { return <ul>{items.map((item) => <li key={item.id}>{item.name}</li>)}</ul>; }",
      "Subject.jsx",
    );
    expect(list.props.items).toHaveLength(20);
    // A message may be a text or an object.
    const chat = scenesOf<{ messages: { author: { name: string } }[] }>(
      "export default function Subject({ messages = [] }) { return messages.map((m) => <p>{m.author.name}</p>); }",
      "Subject.jsx",
    );
    expect(String(chat.props.messages[0])).toBe("message 1");
    expect(String(chat.props.messages[0]!.author.name)).toMatch(/\S/);
    const card = scenesOf<{ user: { name: string; tags: string[] } }>(
      "export default function Subject(props) { return <p>{props.user.name}{props.user.tags.map(String)}</p>; }",
      "Subject.jsx",
    );
    expect(String(card.props.user.name)).toMatch(/\S/);
    expect(card.props.user.tags.map(String)).toHaveLength(20);
  });

  it("takes a field called entries for a list, not for the method of arrays", () => {
    type Section = { entries: string[] };
    type Given = { config: { sections: { map(read: (section: Section) => number): number[] } } };
    const { props } = scenesOf<Given>(
      "export default function Subject({ config }) { return config.sections.map(({ entries }) => entries.map(String)); }",
      "Subject.jsx",
    );
    expect(props.config.sections.map(({ entries }) => entries.map(String).length)).toContain(3);
  });

  it("gives untyped code a URL and a month it can parse", () => {
    const { props } = scenesOf<{ href: string; month: string }>(
      "export default function Subject({ href, month }) { return <a href={new URL(href)}>{month}</a>; }",
      "Subject.jsx",
    );
    expect(new URL(props.href).protocol).toBe("https:");
    expect(props.month).toMatch(/^\d{4}-\d{2}$/);
  });

  it("lets untyped code walk a tree to its end", () => {
    type Node = { items: Node[] };
    const { props } = scenesOf<{ routes: Node[]; checkout: { lines: unknown } }>(
      "export default function Subject({ routes, checkout }) { return routes.map((route) => route.items) + checkout.lines; }",
      "Subject.jsx",
    );
    const count = (nodes: Node[]): number => nodes.reduce((sum, { items }) => sum + count(items), nodes.length);
    expect(count(props.routes)).toBe(20 * (1 + 3 * (1 + 3)));
    // A cart, not the time of leaving a hotel.
    expect(props.checkout.lines).toBeDefined();
  });

  it.each([
    [
      "Vue's withDefaults",
      vue('withDefaults(defineProps<{ tags?: string[] }>(), { tags: () => ["a", "b"] });'),
      "S.vue",
    ],
    ["destructuring", component("{ tags?: string[] }", `{ tags = ["a", "b"] }`), "S.tsx"],
  ])("leaves a list that %s fills at its default", (_, source, name) => {
    expect(Object.keys(scenesOf(source, name).props)).not.toContain("tags");
  });

  it("turns every switch on as the last attempt to show something", () => {
    const { scenes, fallbacks } = scenesOf(component("{ label: string; showsFeed?: boolean; showsTags?: boolean }"));
    expect(scenes[fallbacks - 1]).toEqual({
      name: "every switch on",
      props: { label: "Label", showsFeed: true, showsTags: true },
    });
  });

  it.each([
    ["React's types", {}],
    ["no types", { "node_modules/react/index.js": "exports.memo = (component) => component;" }],
  ])("reads the code of a component behind memo() with %s", (_, files: Record<string, string>) => {
    const { props } = scenesOf<{ links: unknown[] }>(
      `import { memo } from "react";\nfunction Links({ links, tone = "calm", ...rest }) { return links.map(String); }\nexport default memo(Links);`,
      "Subject.jsx",
      files,
    );
    expect(props.links).toHaveLength(20);
    // What has a default keeps it, and the rest is no value to make up.
    expect(Object.keys(props)).toEqual(["links"]);
  });

  it("gives untyped code the values it looks for", () => {
    const { props } = scenesOf<{ tasks: { status: string }[]; view: string; config: object }>(
      `export default function Subject({ tasks, view, config }) {
        if (view === "loading" || typeof view === "string") {}
        switch (view) { case "list": break; }
        return tasks.filter((task) => task.status === "open" || task.status === "done") + Object.keys(config);
      }`,
      "Subject.jsx",
    );
    expect(props.view).toBe("list");
    expect(props.tasks.map(({ status }) => status).slice(0, 3)).toEqual(["open", "done", "open"]);
    expect(Object.keys(props.config)).toHaveLength(20);
  });

  it("lets untyped code pass a check for a role and read the key of a column", () => {
    const { props } = scenesOf<{ user: { roles: string }; columns: { key: string }[]; search: string }>(
      `export default function Subject({ user, columns, search }) {
        if (!user?.roles.includes("admin")) return null;
        return columns.map((column) => column.key + search.toLowerCase());
      }`,
      "Subject.jsx",
    );
    expect(props.user.roles).toBe("admin");
    expect(props.columns[1]!.key).toBe("id-1");
    expect(String(props.search)).toBe("");
  });

  it("opens what a boolean is named to open, and labels a chart that a library types", () => {
    const files = {
      "node_modules/chart/index.d.ts":
        "export interface Data<Label> { labels?: Label[]; title?: string; datasets: { data: number[] }[] }",
    };
    const source = `import type { Data } from "chart";\n${component("{ data: Data<string>; openPopover: boolean; isModalOpen: boolean }")}`;
    const { props } = scenesOf<{ data: { labels: string[] } }>(source, "Subject.tsx", files);
    expect(props).toMatchObject({ openPopover: true, isModalOpen: true });
    expect(props.data.labels).toHaveLength(3);
    expect(props.data).not.toHaveProperty("title");
  });

  it("writes a Sanity reference that the image builder can read", () => {
    const { props } = scenesOf<{ asset: { _ref: string } }>(component("{ asset: { _ref: string } }"));
    expect(props.asset._ref).toMatch(/^image-\w+-\d+x\d+-\w+$/);
  });

  it("lets a library make its own objects", () => {
    const source = `import type { Row, Table } from "@tanstack/react-table";
      import type { Dayjs } from "dayjs";
      import type { features } from "./features";
      type Task = { title: string };
      ${component("{ since: Dayjs; table: Table<typeof features, Task>; task: Row<typeof features, Task> }")}`;
    type Options = { data: { title: string }[]; columns: object[]; features: string };
    const useTable = (options: Options) => ({ ...options, getRowModel: () => ({ rows: options.data }) });
    const { props } = scenesOf<{ since: string; table: Options; task: object }>(
      source,
      undefined,
      {
        "features.ts": "export const features = { sorting: true };",
        "node_modules/dayjs/package.json": "{}",
        "node_modules/dayjs/index.js": "",
        "node_modules/dayjs/index.d.ts": "export interface Dayjs { minute(): number }",
        "node_modules/@tanstack/react-table/package.json": "{}",
        "node_modules/@tanstack/react-table/index.d.ts": `export type Table<F, T> = { rows: T[] } & F;
          export type Row<F, T> = { original: T } & F;`,
      },
      (from) => ({ default: () => "a Dayjs", useTable, features: "the project's" }),
    );
    expect(props.since).toBe("a Dayjs");
    expect(props.table).toMatchObject({ features: "the project's", columns: [{ accessorKey: "title" }] });
    expect(props.table.data).toHaveLength(20);
    expect(props.task).toEqual({ title: expect.any(String) });
  });
});

describe("the excerpt of the props for the report", () => {
  it("shortens lists and texts", () => {
    const rows = [{ id: 1, when: new Date(0) }, { id: 2 }, { id: 3 }];
    expect(excerpt({ rows, title: "a".repeat(80), onSave: () => {}, any: anyValue("message") })).toEqual({
      rows: [{ id: 1, when: new Date(0) }, "… 2 more"],
      title: `${"a".repeat(59)}…`,
      onSave: "function",
      any: "message 1",
    });
  });

  it("shows the fields that were read from a made-up object, and the text of a rendered one", () => {
    type Order = { customer: { name: string }; lines: { map(read: (line: { sku: unknown }) => string): string[] } };
    const order = anyValue("order") as Order;
    expect(order.customer.name).toBe("name 1");
    order.lines.map(({ sku }) => `${sku}`);
    expect(excerpt({ order })).toEqual({
      order: { customer: { name: "name 1" }, lines: [{ sku: "sku 1" }, "… 19 more"] },
    });
  });

  it("stays below a kilobyte and says what is missing", () => {
    const fields = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`field${i}`, "some text"]));
    const given = excerpt(fields);
    expect(JSON.stringify(given).length).toBeLessThan(1024);
    expect(given["…"]).toBe(`${60 - Object.keys(given).length + 1} more`);
  });
});

describe("what counts as a component", () => {
  it("says where a file has a syntax error", () => {
    const broken = "export default function Card() {\n  return <p>{title</p>;\n}\n";
    expect(() => scenesOf(broken)).toThrow(
      expect.objectContaining({
        message: "Syntax error: '}' expected.",
        details: { kind: "build", at: expect.objectContaining({ line: 2 }) },
      }),
    );
  });

  it("takes the one a TanStack route names", () => {
    const route = (options: string) => `import { createFileRoute } from "@tanstack/react-router";
      export const Route = createFileRoute("/")(${options});
      function Home(props: { title: string }) { return null; }`;
    expect(scenesOf(route("{ component: Home }")).props).toEqual({ title: "Title" });
    expect(() => scenesOf(route("{ loader: () => 1 }"))).toThrow("exports no component");
    const reading = "{ loader: () => 1, component: () => Route.useLoaderData() }";
    expect(() => scenesOf(route(reading))).toThrow("reads what its route loads");
  });

  it.each([
    ["returns data", "export default function tableData() { return { columns: [], rows: [] }; }"],
    ["returns a function", "export default function withSaga(key) { return (Wrapped) => Wrapped; }"],
  ])("passes over a function that %s", (_, source) => {
    expect(() => scenesOf(source, "subject.js")).toThrow(NothingToMeasure);
  });
});

it.each([
  ["objects", { default: { args: { size: 1 } }, Large: { args: { size: 9 } }, helper: {} }],
  [
    "preview.meta().story()",
    { Large: { _tag: "Story", input: { args: { size: 9 } }, meta: { input: { args: { size: 1 } } } } },
  ],
])("reads stories written as %s", (_, module) => {
  expect(storiesOf(module)).toEqual([{ name: "Large", story: { args: { size: 9 } }, meta: { args: { size: 1 } } }]);
});

it("gives a story its parameters and what its loaders load", async () => {
  const story = {
    parameters: { layout: "full" },
    // The second one waits for an answer that never comes.
    loaders: [async () => ({ user: "Jane" }), () => new Promise(() => {})],
    render: (_: object, { loaded, parameters }: { loaded: object; parameters: object }) => ({
      ...loaded,
      ...parameters,
    }),
  };
  const [scene] = await storyScenes(h, { default: { parameters: { theme: "dark" } }, Signed: story }, null, null);
  expect((scene!.view as () => object)()).toEqual({ user: "Jane", theme: "dark", layout: "full" });
});
