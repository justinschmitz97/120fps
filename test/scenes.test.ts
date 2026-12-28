import path from "node:path";
import { cpSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { react, working } from "./apps.js";
import {
  byName,
  commitAll,
  FIXTURES,
  git,
  installed,
  manifest,
  measure,
  shown,
  tempDir,
  write,
  type Files,
} from "./files.js";

const BUSY = working(10);
/** The component throws unless `check` holds for what it was given. */
const check = (params: string, holds: string, shows = "") =>
  `export default function Card(${params}) {\n  if (!(${holds})) throw new Error(JSON.stringify([${/^\{ (.*) \}/.exec(params)?.[1]?.replace(/ = [^,]+|: \w+/g, "") ?? "props"}]));\n  return <p>Card${shows}</p>;\n}\n`;
const typed = (params: string, type: string, body: string) =>
  `export default function Card(${params}: ${type}) {\n  ${body}\n}\n`;

describe.concurrent("what a component is shown with", { timeout: 600_000 }, () => {
  it("is what the code of untyped JavaScript does with its props", async () => {
    const cases: Files = {
      List: "export default ({ items = [] }) => { if (items.length !== 20) throw new Error(String(items.length)); return <ul>{items.map((item) => <li key={item.id}>{item.name}</li>)}</ul>; };",
      Chat: check(
        "{ messages = [] }",
        'String(messages[0]) === "message 1" && /\\S/.test(messages[0].author.name)',
        "{messages.map((m) => m.author.name)}",
      ),
      User: check("props", "/\\S/.test(String(props.user.name)) && props.user.tags.map(String).length === 20"),
      Entries: check("{ config }", "config.sections.map(({ entries }) => entries.map(String).length).includes(3)"),
      Price: `/** @typedef {{ amount: string; currencyCode: "EUR" | "USD" }} Money */
/** @param {{ price: Money }} props */
${check("{ price, note }", 'price.amount === "3" && price.currencyCode === "EUR" && String(note) === "note 1"')}`,
      Cart: `import { Money } from "@shopify/hydrogen";
${check("{ cart }", 'cart.cost.totalAmount?.amount === "3" && cart.quantity * 2 === 2', "{cart.cards.map((card) => <Money data={card.balance} />)}")}`,
      Bill: check("{ payment }", 'payment.amount.toFixed(2) === "1.00" && payment.price * 2 === 2'),
      Link: check("{ href, month }", 'new URL(href).protocol === "https:" && /^\\d{4}-\\d{2}$/.test(month)'),
      Tree: `const count = (nodes) => nodes.reduce((sum, { items }) => sum + count(items), nodes.length);\n${check("{ routes, checkout }", "routes.map((route) => count(route.items)).join() === Array(20).fill(12).join() && checkout.lines !== undefined")}`,
      Tasks:
        check(
          "{ tasks, view, config }",
          'view === "list" && tasks.filter((task) => task.status === "open" || task.status === "done").length === 20 && tasks[1].status === "done" && Object.keys(config).length === 20',
        ) + 'const show = (view) => { switch (view) { case "list": break; } };\n',
      Admin: check(
        "{ user, columns, search }",
        'user?.roles.includes("admin") && columns.map((column) => column.key)[1] === "id-1" && search.toLowerCase() === ""',
      ),
      Cells: `export default ({ columns, rows }) => { return rows.map((row) => columns.map((one) => <p key={one.key}>{one.render ? one.render(row) : row[one.key]}</p>)); };`,
      Memo: `import { memo } from "react";\nfunction Links({ links, tone = "calm", ...rest }) {\n  if (links.length !== 20 || tone !== "calm" || Object.keys(rest).length) throw new Error(JSON.stringify([links, tone, rest]));\n  return <p>{links.map(String)}</p>;\n}\nexport default memo(Links);\n`,
    };
    const files = Object.fromEntries(Object.entries(cases).map(([name, source]) => [`${name}.jsx`, source]));
    const hydrogen = installed(
      "@shopify/hydrogen",
      `export const Money = ({ data }) => { if (data.amount !== "3" || data.currencyCode !== "USD") throw new Error("no money"); return data.amount; };`,
    );
    const { reports, output } = await measure(tempDir({ ...react(), ...hydrogen, ...files }), ".");
    expect(byName(reports).map(shown), output).toEqual(
      Object.keys(files)
        .sort()
        .map((file) => [`${file} pass`]),
    );
  });

  it("is other values where the usual ones show nothing: the next choice, flags in data on, no default", async () => {
    const root = tempDir({
      ...react(),
      "Other.tsx":
        typed(
          "{ locale, store, rows = noRows() }",
          '{ locale: "en" | "de"; store: { isDemo: boolean; isHidden: boolean }; rows?: string[] }',
          `return locale === "de" && store.isDemo && !store.isHidden && rows.length ? <p>{rows}</p> : null;`,
        ) + "const noRows = (): string[] => [].slice(0);\n",
      // Only its last scene has a prop at all.
      "User.tsx": "export default ({ user = 0 }) => (user ? <p>{user}</p> : null);\n",
      "Ready.jsx": `export default ({ status, rows }) => { if (status !== "ready") return null; return rows.map((row) => <p key={row.id}>{row.name}</p>); };\n`,
    });
    const { reports, output } = await measure(root, "Other.tsx", "User.tsx", "Ready.jsx");
    expect(
      reports.map(({ verdict, scene, props }) => [verdict, scene, props]),
      output,
    ).toEqual(
      ["its types", "its types", "how its code uses them"].map((from) => [
        "pass",
        "other values",
        `made up from ${from}`,
      ]),
    );
    const says = /nothing with the usual made-up values/;
    expect(reports.filter(({ notes }) => says.test(notes.join()))).toHaveLength(3);
  });

  it("is never other values where the usual ones show something, throw, or show data that is made up", async () => {
    const price = (rates: string) =>
      `const RATES = ${rates};\nexport default ({ kind }: { kind: "net" | "gross" }) => <p>{RATES[kind].digits}</p>;\n`;
    const root = tempDir({
      ...react(),
      "Price.tsx": price("{ net: { digits: 2 }, gross: { digits: 3 } }"),
      "orders.ts": `import { createContext } from "react";\nexport const Orders = createContext<{ id: string }[]>([]);\n`,
      "Table.tsx": `import { useContext } from "react";
import { Orders } from "./orders";
export default ({ whenEmpty }: { whenEmpty: "hide" | "message" }) => {
  const orders = useContext(Orders);
  if (!orders.length) return whenEmpty === "message" ? <p>None</p> : null;
  return orders.map(({ id }) => <p key={id}>{id}</p>);
};
`,
      // Its other step is no state to measure.
      "Plan.tsx": typed(
        "{ step }",
        '{ step: "review" | "failed" }',
        `return step === "review" ? null : <p>{step}</p>;`,
      ),
      "Mode.jsx": `export default ({ rows, density }) => <div>{density !== "minimal" && rows.map((row) => <p key={row.id}>{row.name}</p>)}</div>;\n`,
    });
    commitAll(root);
    write(root, { "Price.tsx": price("{ gross: { digits: 3 } }") });
    const crashed = await measure(root, "Price.tsx", "--vs", "HEAD");
    expect([crashed.code, crashed.reports[0]?.verdict], crashed.output).toEqual([2, "error"]);
    const { reports, output } = await measure(root, "Table.tsx", "Mode.jsx", "Plan.tsx");
    expect(
      byName(reports).map(({ file, scene, domNodes }) => [file, scene, domNodes]),
      output,
    ).toEqual([
      ["Mode.jsx", "default", 21],
      ["Plan.tsx", "", 0],
      ["Table.tsx", "default", 20],
    ]);
  });

  it("is one scene for each member of a union and each flag, of which the slowest counts", async () => {
    const root = tempDir({
      ...react(),
      "Size.tsx": typed(
        "{ size }",
        '{ size: "small" | "large" }',
        `if (size === "large") ${BUSY}\n  return <p>{size}</p>;`,
      ),
      "Tone.tsx": typed(
        '{ label, tone = "loud" }',
        '{ label: string; tone?: "calm" | "loud" }',
        `if (tone === "calm") ${BUSY}\n  return <p>{label}</p>;`,
      ),
      "Flag.tsx": typed(
        "{ label, compact }",
        "{ label: string; compact?: boolean }",
        `if (compact) ${BUSY}\n  return <p>{label}</p>;`,
      ),
      "Union.tsx": typed(
        "props",
        '{ status: "loading" } | { status: "ready"; rows: string[] } | { status: "failed"; message: string }',
        `if (props.status === "failed") ${BUSY}\n  return <p>{props.status === "ready" ? props.rows : props.status}</p>;`,
      ),
      "Notice.tsx": typed(
        "{ notice, rows }",
        "{ notice?: string; rows: string[] }",
        "if (notice) return null;\n  return <ul>{rows}</ul>;",
      ),
      "Switches.tsx": typed(
        "{ label, showsFeed, showsTags }",
        "{ label: string; showsFeed?: boolean; showsTags?: boolean }",
        "return showsFeed && showsTags ? <p>{label}</p> : null;",
      ),
      "Open.tsx": typed(
        "{ openPopover, isModalOpen }",
        "{ openPopover: boolean; isModalOpen: boolean }",
        "return openPopover && isModalOpen ? <p>Open</p> : null;",
      ),
      "Errors.tsx": typed(
        "{ errors }",
        "{ errors?: string[] }",
        "return errors?.length ? <ul>{errors.map((one) => <li key={one}>{one}</li>)}</ul> : null;",
      ),
      "Mode.tsx": typed(
        "{ mode }",
        '{ mode: "compact" | "full" }',
        'return mode === "full" ? <ul>{Array.from({ length: 9 }, (_, i) => <li key={i}>{i}</li>)}</ul> : <p>1</p>;',
      ),
      "Month.tsx": `import type { ComponentProps } from "react";
export default ({ children, ...props }: ComponentProps<"section">) => (
  <section {...props}>{children ?? (<ul>{Array.from({ length: 9 }, (_, i) => <li key={i}>{i}</li>)}</ul>)}</section>
);
`,
      "Kept.tsx": typed('{ tags = ["a", "b"] }', "{ tags?: string[] }", "return <p>{tags}</p>;"),
      "Deep.tsx": typed(
        "{ a }",
        "{ a: { b: { c: { d: { e: { price: { amount: string } } } } } } }",
        'if (String(a.b.c.d.e.price.amount) !== "1") throw new Error("deep");\n  return <p>1</p>;',
      ),
    });
    const { reports, output } = await measure(root, ".");
    expect(
      byName(reports).map(({ file, scene, given }) => [file, scene, given]),
      output,
    ).toEqual([
      ["Deep.tsx", "default", expect.anything()],
      ["Errors.tsx", "with an error", { errors: ["Error 0", "… 19 more"] }],
      ["Flag.tsx", "compact=true", { label: "Label", compact: true }],
      ["Kept.tsx", "default", {}],
      ["Mode.tsx", "mode=full", { mode: "full" }],
      ["Month.tsx", "children=none", {}],
      ["Notice.tsx", "required props only", { rows: ["Row 0", "… 19 more"] }],
      ["Open.tsx", "default", { openPopover: true, isModalOpen: true }],
      ["Size.tsx", "size=large", { size: "large" }],
      ["Switches.tsx", "every switch on", { label: "Label", showsFeed: true, showsTags: true }],
      ["Tone.tsx", "tone=calm", { label: "Label", tone: "calm" }],
      ["Union.tsx", "status=failed", { status: "failed", message: "Message" }],
    ]);
  });

  it("is made with the libraries that its types come from, and shown short in the report", async () => {
    const root = tempDir({
      ...react({ dayjs: "*", "@tanstack/react-table": "*" }),
      ...installed("dayjs", 'export default () => "a Dayjs";', {
        type: "module",
        main: "index.js",
        types: "index.d.ts",
      }),
      "node_modules/dayjs/index.d.ts": "export interface Dayjs { minute(): number }",
      ...installed(
        "@tanstack/react-table",
        "export const useTable = (options) => ({ ...options, getRowModel: () => ({ rows: options.data }) });",
        { type: "module", main: "index.js", types: "index.d.ts" },
      ),
      "node_modules/@tanstack/react-table/index.d.ts":
        "export type Table<F, T> = { rows: T[] } & F;\nexport type Row<F, T> = { original: T } & F;",
      "features.ts": "export const features = { sorting: true };",
      "Library.tsx": `import type { Row, Table } from "@tanstack/react-table";
import type { Dayjs } from "dayjs";
import type { features } from "./features";
type Task = { title: string };
type Props = { since: Dayjs; table: Table<typeof features, Task>; task: Row<typeof features, Task> };
export default function Library({ since, table, task }: Props) {
  const { data, columns, features } = table as any;
  const seen = JSON.stringify([since, data.length, columns, features, Object.keys(task)]);
  if (seen !== '["a Dayjs",20,[{"accessorKey":"title","header":"title"}],{"sorting":true},["title"]]') throw new Error(seen);
  return <p>Table</p>;
}
`,
      "Many.tsx": `type Props = { ${Array.from({ length: 60 }, (_, i) => `field${i}: string`).join("; ")} };\nexport default (props: Props) => <p>{props.field1}</p>;\n`,
      "Order.jsx":
        "export default ({ order, onSave }) => <button onClick={() => onSave()}>{order.customer.name}{order.lines.map(({ sku }) => `${sku}`)}</button>;\n",
      "Rows.tsx": `export default ({ rows }: { rows: { id: number; name: string }[] }) => <ul>{rows.map(({ id, name }) => <li key={id}>{name}</li>)}</ul>;\n`,
    });
    const { reports } = await measure(root, ".");
    const [library, many, order, rows] = byName(reports);
    expect(shown(library!)).toEqual(["Library.tsx pass"]);
    expect(JSON.stringify(many!.given).length).toBeLessThan(1024);
    expect(many!.given!["…"]).toMatch(/^\d+ more$/);
    // The fields that were read from an object made up on the way.
    const customer = { name: "name 1" };
    expect(order!.given).toEqual({ onSave: "function", order: { customer, lines: [{ sku: "sku 1" }, "… 19 more"] } });
    expect(rows!.given).toEqual({ rows: [{ id: 1, name: "Name 0" }, "… 19 more"] });
  });

  it("is what Vue declares: its defaults stay, its empty slots get a text", async () => {
    const root = tempDir({
      "package.json": manifest({ vue: "*" }),
      "Slots.vue": `<script setup lang="ts">
import { onMounted, useSlots } from "vue";
const props = withDefaults(defineProps<{ title?: string; tone?: string; rows?: string[]; tags?: string[] }>(), { title: "Known", rows: () => [], tags: () => ["a", "b"] });
onMounted(() => {
  const seen = [props.title, String(props.tags), props.rows.length, typeof props.tone, document.body.textContent].join("|");
  if (seen !== "Known|a,b|20|string|TextText*") throw new Error(seen);
});
</script>
<template><p><slot /><slot name="footer" /><slot name="icon">*</slot></p></template>
`,
      "Named.js": `import { h } from "vue";
const Named = { props: { items: { type: Array, required: true } }, setup: ({ items }) => () => h("p", items.length === 20 ? "Named" : null.x) };
export default Named;
`,
    });
    const { reports, output } = await measure(root, "Slots.vue", "Named.js");
    expect(reports.map(shown), output).toEqual([["Slots.vue pass"], ["Named.js pass"]]);
  });

  it("is how the project puts a set of parts together, unless that needs more than its tags", async () => {
    const root = tempDir({
      ...react(),
      "ui/menu.tsx": `import { cloneElement, createContext, useContext, type ReactNode } from "react";
const Open = createContext(false);
export const Menu = ({ open = false, children }: { open?: boolean; children: ReactNode }) => <Open.Provider value={open}>{children}</Open.Provider>;
export const MenuTrigger = ({ asChild, children }) => cloneElement(children, { title: "Open" });
export const MenuContent = ({ children }) => useContext(Open) && <div>{children}</div>;
export function MenuItem({ value, children }) {
  if (value !== "value") throw new Error("Which item?");
  return <p>{children}</p>;
}
`,
      "ui/chart.tsx": `import type { ReactNode } from "react";
export const Chart = ({ children }: { children: ReactNode }) => <>{children}</>;
export const ChartTitle = ({ of }) => <h2>{of.title}</h2>;
export const ChartContent = ({ children }) => <div>{children}</div>;
export const ChartNote = () => <i>Note</i>;
`,
      ...installed("kit", "", { exports: { "./chart": "./index.js" } }),
      // Of the same name, but from elsewhere.
      "Other.tsx": `import { Chart, ChartContent, ChartNote } from "kit/chart";\nexport default () => <Chart><ChartContent>a</ChartContent><ChartNote /></Chart>;\n`,
      "ui/tip.tsx": `import { useState, type ReactNode } from "react";
export const Tip = ({ children }: { children: ReactNode }) => <>{children}</>;
export const TipTrigger = () => <button>Help</button>;
export const TipContent = ({ children }) => useState(false)[0] && <p>{children}</p>;
`,
      "Help.tsx": `import { Tip, TipContent, TipTrigger } from "./ui/tip";\nexport default () => <Tip><TipTrigger /><TipContent>Long</TipContent></Tip>;\n`,
      // Shorter, but only what a script writes.
      "scripts/Page.tsx": `import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/menu";\nexport default () => <Menu><MenuTrigger asChild><b /></MenuTrigger><MenuContent><MenuItem value="value">a</MenuItem></MenuContent></Menu>;\n`,
      "Small.tsx": `import { Menu, MenuContent } from "./ui/menu";\nexport default () => <Menu><MenuContent /></Menu>;\n`,
      "Page.tsx": `import { Chart, ChartTitle } from "./ui/chart";
import { Menu, MenuContent, MenuItem as Item, MenuTrigger } from "./ui/menu";
import { Icon } from "./icon";
export default ({ isOpen, items, chart }) => (
  <>
    <Menu open={isOpen}>
      <MenuTrigger asChild><Icon name="menu" /></MenuTrigger>
      <MenuContent>
        <h2>All of them</h2>
        {items.length ? items.map((item) => <Item key={item.id} value={item.id}>{item.name.join(", ")}</Item>) : <hr />}
      </MenuContent>
    </Menu>
    <Chart><ChartTitle of={chart} /></Chart>
  </>
);
`,
    });
    const { reports, output } = await measure(root, "ui");
    expect(
      byName(reports).map(({ props, domNodes, error, notes }) => [props, domNodes, error?.message ?? notes.join()]),
      output,
    ).toEqual([
      ["", 0, "Chart alone is an empty frame for its parts ChartTitle, ChartContent, ChartNote."],
      ["made up, put together as in Page.tsx", 4, ""],
      ["made up, put together as in Help.tsx", 1, "Not shown at first, so not part of the mount: TipContent."],
    ]);
  });

  it("is what stands beside it: sidecars and stories with their parameters and loaders", async () => {
    const root = tempDir(react());
    cpSync(path.join(FIXTURES, "cli/app"), root, { recursive: true });
    write(root, {
      "lists/Table.120fps.tsx": 'export default { rows: [1, 2, 3].map((id) => ({ id, name: "Ada" })) };\n',
      "lists/Table.stories.tsx": "export default {}; export const None = { args: { rows: [] } };\n",
      ".storybook/preview.ts": "export default { initialGlobals: { locale: 'de' } };\n",
      "Signed.tsx": check("{ user, theme, layout }", '[user, theme, layout].join() === "Jane,dark,full"'),
      "Signed.stories.tsx": `import Signed from "./Signed";
export default { component: Signed, parameters: { theme: "dark" } };
export const One = {
  parameters: { layout: "full" },
  // The second one waits for an answer that never comes.
  loaders: [async () => ({ user: "Jane" }), () => new Promise(() => {})],
  render: (_, { loaded, parameters }) => <Signed {...loaded} {...parameters} />,
};
`,
      "Factory.tsx": check("{ size, tone }", 'size === 9 && tone === "calm"'),
      "Factory.stories.tsx": `const meta = { input: { args: { tone: "calm", size: 1 } } };\nexport const Large = { _tag: "Story", input: { args: { size: 9 } }, meta };\n`,
    });
    commitAll(root);
    // The quoted glob leaves out the stories and the sidecar beside the components.
    const targets = ["lists/*.tsx", "Pair.tsx#Row", "vue/Hello.vue", "Signed.tsx", "Factory.tsx"];
    const { code, reports, output } = await measure(root, ...targets);
    expect(
      byName(reports).map(({ file, component, verdict, props, domNodes }) => [
        file,
        component,
        verdict,
        props,
        domNodes,
      ]),
      output,
    ).toEqual([
      ["Factory.tsx", "Factory", "pass", "Factory.stories.tsx", 1],
      // A sidecar that renders the scene itself.
      ["lists/Badge.tsx", "Badge", "pass", "Badge.120fps.tsx", 2],
      ["lists/Listing.tsx", "Listing", "pass", "Listing.stories.tsx", 3],
      // Its names come from the fetch that 120fps.setup.tsx stubs.
      ["lists/Table.tsx", "Table", "pass", "Table.120fps.tsx", 4],
      ["lists/Themed.tsx", "Themed", "pass", "none", 3],
      ["Pair.tsx", "Row", "pass", "made up from its types", 1],
      ["Signed.tsx", "Signed", "pass", "Signed.stories.tsx", 1],
      ["vue/Hello.vue", "Hello", "pass", "none", 1],
    ]);
    expect(reports.find(({ file }) => file === "lists/Listing.tsx")!.notes).toContain(
      "The story renders without the decorators, loaders and globals of .storybook/preview.ts.",
    );
    expect(code, output).toBe(0);
    // The plugin of vite.config.ts overwrites tracked.txt and writes generated.d.ts.
    expect(git(root, "status", "--porcelain")).toBe("");
  });
});
