import { existsSync, symlinkSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  causes,
  commitAll,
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

const PROJECT = path.join(import.meta.dirname, "frameworks/solid");
/** Where the packages of each version are, and what is not the same in it. */
const VERSIONS = {
  1: {
    packages: "version-1/node_modules",
    jsx: "solid-js",
    plugin: "vite-plugin-solid",
    onMount: "onMount",
    boundary: "Suspense",
    effect: (read: string, run: string) => `createEffect(() => { const value = ${read}; ${run} });`,
    provider: (name: string) => `${name}.Provider`,
  },
  2: {
    packages: "node_modules",
    jsx: "@solidjs/web",
    plugin: "@solidjs/vite-plugin",
    onMount: "onSettled",
    boundary: "Loading",
    effect: (read: string, run: string) => `createEffect(() => ${read}, (value) => { ${run} });`,
    provider: (name: string) => name,
  },
};

const isInstalled = existsSync(path.join(PROJECT, "node_modules/solid-js"));

/** Long enough to be the cause on any machine: \`work(n)\`. */
const WORK = `export function work(n: number) {
  for (let i = 0; i < 1e6; i++) n = (n * 31 + i) % 1000003;
  return n;
}
`;
/** Shows its JSON when that is what the test expects, else throws it. */
const sees = (seen: string, expected: unknown) => `  const seen = JSON.stringify(${seen});
  if (seen !== ${JSON.stringify(JSON.stringify(expected))}) throw new Error(seen);
  return <p>{seen}</p>;`;

// CI sets PROJECT in the job that installs the packages.
describe.skipIf(!isInstalled && process.env.PROJECT !== "solid").each([1, 2] as const)("Solid %i", (version) => {
  const { packages, jsx, onMount, boundary, effect, provider, plugin } = VERSIONS[version];
  const project = (files: Files, dependencies: Files = {}) => {
    const root = tempDir({
      "package.json": manifest({ "solid-js": "*", ...dependencies }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          jsx: "preserve",
          jsxImportSource: jsx,
          moduleResolution: "bundler",
          module: "esnext",
          target: "esnext",
        },
      }),
      ...files,
    });
    symlinkSync(path.join(PROJECT, packages), path.join(root, "node_modules"), "junction");
    return root;
  };
  const names = async (root: string, ...targets: string[]) => {
    // Not about speed, whatever else the machine does.
    const { reports, output } = await measure(root, ...targets, "--budget", "mount=999,update=999,interaction=999");
    return { reports, output, said: Object.fromEntries(reports.map((one) => [one.file, shown(one)])) };
  };

  it("mounts, changes props, clicks and types", { timeout: 300_000 }, async () => {
    const root = project({
      "work.ts": WORK,
      "Counter.tsx": `import { createSignal } from "solid-js";
export default function Counter() {
  const [count, setCount] = createSignal(0);
  return <section><h2>Counter</h2><button onClick={() => setCount((n) => n + 1)}>Count is {count()}</button></section>;
}
`,
      "Search.tsx": `import { work } from "./work";
export default function Search(props: { value: string; onInput: (event: InputEvent & { currentTarget: HTMLInputElement }) => void }) {
  return <label>Find <input value={props.value} onInput={props.onInput} /> <b>{work(props.value.length)}</b></label>;
}
`,
      // Whatever fails with the optional prop must not stop what comes after it.
      "Picky.tsx": `import { createSignal } from "solid-js";
export default function Picky(props: { extra?: { id: number } }) {
  if (props.extra) throw new Error("extra");
  const [on, setOn] = createSignal(false);
  return <button onClick={() => setOn(true)}>{on() ? "On" : "Off"}</button>;
}
`,
      // Solid 2 listens on the page's body for what a portal shows.
      "Portaled.tsx": `import { createSignal } from "solid-js";
import { Portal } from "${version === 1 ? "solid-js/web" : jsx}";
export default function Portaled() {
  const [on, setOn] = createSignal(false);
  return <><button>Nothing</button><button onClick={() => setOn(true)}>{on() ? "On" : "Off"}</button><Portal><p>Above</p></Portal></>;
}
`,
      "Rows.tsx": `import { createMemo, For } from "solid-js";
import { work } from "./work";
export default function Rows(props: { rows: { id: number; name: string }[] }) {
  const total = createMemo(() => work(props.rows.length));
  return <ul><For each={props.rows}>{(row) => <li>{row.name}</li>}</For><li>{total()}</li></ul>;
}
`,
    });
    const { reports, output } = await measure(
      root,
      "Counter.tsx",
      "Search.tsx",
      "Picky.tsx",
      "Portaled.tsx",
      "Rows.tsx",
    );
    const metrics = Object.fromEntries(
      reports.map(({ file, metrics }) => [file, metrics.map(({ name }) => name).filter((name) => name !== "load")]),
    );
    expect(metrics, output).toEqual({
      "Counter.tsx": ["mount", 'click "Count is 0"'],
      "Search.tsx": ["mount", "update", expect.stringMatching(/^type "Find/)],
      "Picky.tsx": ["mount", 'click "Off"'],
      "Portaled.tsx": ["mount", 'click "Off"'],
      "Rows.tsx": ["mount", "update"],
    });
    const [search, rows] = ["Search.tsx", "Rows.tsx"].map((name) => reports.find(({ file }) => file === name)!) as [
      Report,
      Report,
    ];
    // What is typed comes back as the prop.
    expect(search.metrics.at(-1)!.total, reasons(search)).toBeGreaterThan(3);
    expect(rows.update).toBe("changed data");
    // The parent never calls it again, so only new data shows what the memo takes.
    expect(rows.metrics.find(({ name }) => name === "update")!.total, reasons(rows)).toBeGreaterThan(5);
  });

  it("makes a component only once, whatever its outermost part shows later", { timeout: 300_000 }, async () => {
    const root = project({
      "theme.tsx": `import { createContext, useContext, type ParentProps } from "solid-js";
const ThemeContext = createContext<{ name: string }>();
export const ThemeProvider = (props: ParentProps) => <${provider("ThemeContext")} value={{ name: "dark" }}>{props.children}</${provider("ThemeContext")}>;
export function useTheme() {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error("useTheme must be used within ThemeProvider");
  return theme;
}
`,
      ...Object.fromEntries(
        ["Plain", "Themed"].map((name) => [
          `${name}.tsx`,
          `import { createSignal, Show } from "solid-js";
import { useTheme } from "./theme";
export default function ${name}() {
  const theme = ${name === "Themed" ? "useTheme().name" : '"no"'};
  const [open, setOpen] = createSignal(false);
  return (
    <Show when={open()} fallback={<button onClick={() => setOpen(true)}>Open {theme}</button>}>
      <button onClick={() => setOpen(false)}>Close {theme}</button>
    </Show>
  );
}
`,
        ]),
      ),
      "Users.tsx": `import { ${version === 1 ? "createResource" : "createMemo"}, For, ${boundary} } from "solid-js";
interface User { id: number; name: string; email: string }
const load = async (team: string): Promise<User[]> => (await fetch(\`/api/teams/\${team}/users\`)).json();
export default function Users(props: { team: string }) {
  const ${version === 1 ? "[users] = createResource(() => props.team, load)" : "users = createMemo(() => load(props.team))"};
  return <${boundary} fallback={<p>Loading…</p>}><ul><For each={users()}>{(user) => <li>{user.email.toLowerCase()}</li>}</For></ul></${boundary}>;
}
`,
      // Neither its types nor its name say that this is a list, and a store marks what it holds.
      "People.tsx": `import { createStore } from "${version === 1 ? "solid-js/store" : "solid-js"}";
import { For, ${onMount}, Show } from "solid-js";
export default function People() {
  const [state, setState] = createStore<{ people: any }>({ people: undefined });
  ${onMount}(() => void fetch("/api/people").then((answer) => answer.json()).then((people) => ${version === 1 ? 'setState("people", people)' : "setState((draft) => { draft.people = people; })"}));
  return <Show when={state.people} fallback={<p>Loading…</p>}><ul><For each={state.people}>{(person: any) => <li>{person.address.city}</li>}</For></ul></Show>;
}
`,
    });
    const { reports, output } = await names(root, "Plain.tsx", "Themed.tsx", "Users.tsx", "People.tsx");
    const seen = Object.fromEntries(
      reports.map(({ file, metrics, domNodes }) => [file, [domNodes, ...metrics.map(({ name }) => name)]]),
    );
    expect(seen, output).toEqual({
      "Plain.tsx": [1, "mount", 'click "Open no"', 'click "Open no" → click "Close no"'],
      "Themed.tsx": [1, "mount", 'click "Open dark"', 'click "Open dark" → click "Close dark"'],
      "Users.tsx": [21, "mount", "update"],
      "People.tsx": [9, "mount"],
    });
  });

  it("changes all data at once in an update, and no text that stays the same", { timeout: 300_000 }, async () => {
    const root = project({
      "Both.tsx": `import { createMemo } from "solid-js";
export default function Both(props: { rows: string[]; filter: { min: number } }) {
  let [alone, together] = [0, 0];
  const one = createMemo(() => props.rows.length + ++alone);
  const two = createMemo(() => {
    const sum = one() + props.filter.min + props.rows.length;
    if (++together > alone) throw new Error("ran once for each prop");
    return sum;
  });
  return <p>{two()}</p>;
}
`,
      "Same.tsx": `import { createMemo } from "solid-js";
export default function Same(props: { query: string; page: number; rows: string[] }) {
  let count = 0;
  const found = createMemo(() => {
    if (++count > 1) throw new Error("ran for nothing");
    return props.query + props.page;
  });
  return <p>{found()} {props.rows.length}</p>;
}
`,
    });
    const { reports, said } = await names(root, "Both.tsx", "Same.tsx");
    expect(said).toEqual({ "Both.tsx": ["Both.tsx pass"], "Same.tsx": ["Same.tsx pass"] });
    expect(reports.map(({ metrics }) => metrics.map(({ name }) => name))).toEqual(
      reports.map(() => ["mount", "update"]),
    );
  });

  it("says to use a memo in an update only where the result is needed twice", { timeout: 300_000 }, async () => {
    const late = (body: string) => `import { For } from "solid-js";
import { work } from "./work";
export default function Late(props: { rows: string[] }) {
  let isLate = false;
  const total = (rows: string[]) => (isLate ? work(rows.length) : rows.length);
  setTimeout(() => (isLate = true));
  return ${body};
}
`;
    const root = project({
      "work.ts": WORK.replace("1e6", "3e6"),
      "Once.tsx": late("<p>{total(props.rows)}</p>"),
      "Twice.tsx": late("<p><b>{total(props.rows)}</b> <i>{total(props.rows)}</i></p>"),
      "PerRow.tsx": `import { For } from "solid-js";
import { work } from "./work";
let isLate = false;
const total = (size: number) => (isLate ? work(size) : size);
function Row(props: { row: string; all: string[] }) {
  return <li>{props.row} {total(props.all.length)}</li>;
}
export default function PerRow(props: { rows: string[] }) {
  isLate = false;
  setTimeout(() => (isLate = true));
  return <ul><For each={props.rows}>{(row) => <Row row={row} all={props.rows} />}</For></ul>;
}
`,
      // Without data there is no update.
      "AtFirst.tsx": `import { For } from "solid-js";
import { work } from "./work";
const Row = (props: { row: string }) => <li>{props.row} {work(9)}</li>;
export default () => <ul><For each={["a", "b", "c", "d", "e", "f", "g", "h"]}>{(row) => <Row row={row} />}</For></ul>;
`,
    });
    const files = ["Once.tsx", "Twice.tsx", "PerRow.tsx", "AtFirst.tsx"];
    const { reports, output } = await measure(root, ...files, "--budget", "update=1,mount=1");
    const fixes = Object.fromEntries(reports.map(({ file, findings }) => [file, findings[0]?.fix]));
    expect(fixes, output).toEqual({
      "Once.tsx": expect.stringMatching(/^Do less here, or give it less to work on/),
      "Twice.tsx": expect.stringMatching(/^Call \w+ in a createMemo/),
      "PerRow.tsx": expect.stringMatching(/^Call \w+ in a createMemo/),
      "AtFirst.tsx": expect.stringMatching(/^It runs for several places or rows/),
    });
  });

  it("counts reading a store for the function that reads it", { timeout: 300_000 }, async (test) => {
    test.skip(version === 1, "Solid 1 reads and draws in the same file");
    const root = project({
      "Total.tsx": `import { createStore } from "solid-js";
const [state] = createStore({ rows: Array.from({ length: 2000 }, (_, id) => ({ price: id % 7 })) });
function total() {
  let sum = 0;
  for (let round = 0; round < 60; round++) for (let index = 0; index < 2000; index++) sum += state.rows[index]!.price;
  return sum;
}
export default function Total(props: { rows: string[] }) {
  return <p>{total() + props.rows.length}</p>;
}
`,
    });
    const { reports, output } = await measure(root, "Total.tsx");
    const [{ metrics, findings } = { metrics: [], findings: [] }] = reports;
    const slowest = Math.max(...metrics.map(({ total }) => total));
    expect(findings[0]?.title, output).toMatch(/^total is slow/);
    expect(findings[0]!.ms / slowest, output).toBeGreaterThan(0.75);
  });

  it("puts the providers of the app's entry around it", { timeout: 300_000 }, async () => {
    const root = project({
      "index.html": '<div id="root"></div><script type="module" src="/src/main.tsx"></script>',
      "src/cart.tsx": `import { createContext, createSignal, useContext, type ParentProps } from "solid-js";
export const CartContext = createContext<{ items: string[] }>();
export const Words = createContext<{ hello: string }>();
const Theme = createContext<() => string>();
export function ThemeProvider(props: ParentProps) { const [color] = createSignal("red"); return <${provider("Theme")} value={color}>{props.children}</${provider("Theme")}>; }
export const useTheme = () => useContext(Theme)!;
`,
      "src/App.tsx": "export default () => <p>App</p>;\n",
      "src/main.tsx": `import { render } from "${version === 1 ? "solid-js/web" : jsx}";
import App from "./App";
import { CartContext, ThemeProvider, Words } from "./cart";
const cart = { items: ["Pen", "Cup"] };
render(() => <ThemeProvider><${provider("CartContext")} value={cart}><${provider("Words")} value={{ hello: "Hello" }}><App /></${provider("Words")}></${provider("CartContext")}></ThemeProvider>, document.getElementById("root")!);
`,
      "src/List.tsx": `import { createSignal, For, useContext } from "solid-js";
import { CartContext, useTheme, Words } from "./cart";
export default function List(props: { title: string }) {
  const [on, setOn] = createSignal(false);
  const [cart, color] = [useContext(CartContext)!, useTheme()];
  return <section style={{ color: color() }}><h2>{useContext(Words)!.hello} {props.title}</h2><ul><For each={cart.items}>{(item) => <li>{item}</li>}</For></ul><button onClick={() => setOn(!on())}>{on() ? "On" : "Off"}</button></section>;
}
`,
    });
    const { reports, said } = await names(root, "src/List.tsx");
    expect(said).toEqual({ "src/List.tsx": ["src/List.tsx pass", "Wrapped in providers from src/main.tsx."] });
    expect(reports.map(({ domNodes, metrics }) => [domNodes, ...metrics.map(({ name }) => name)])).toEqual([
      [6, "mount", "update", 'click "Off"', 'click "Off" → click "On"'],
    ]);
  });

  it("makes up the props that Solid's types ask for", { timeout: 300_000 }, async () => {
    const root = project({
      "Card.tsx": `import type { Component, Accessor, ParentProps } from "solid-js";
import type { JSX } from "${jsx}";
type Props = ParentProps<{ title: string; icon: Component<{ size: number }>; footer: JSX.Element; count: Accessor<number>; row: (name: string) => JSX.Element; class?: string }>;
export default function Card(props: Props) {
  const element = (one: unknown): boolean =>
    typeof one === "function" ? element((one as () => unknown)()) : typeof one === "string" || one instanceof Element;
${sees("[props.title, typeof props.icon, element(props.children), element(props.footer), props.count(), element(props.row('a')), props.class]", ["Title", "function", true, true, 3, true, undefined])}
}
`,
      "AnyTag.tsx": `import { omit, type ComponentProps, type ValidComponent } from "solid-js";
type Props<T extends ValidComponent> = { as?: T; tone?: "quiet" | "loud" } & Omit<ComponentProps<T>, "as">;
export function AnyTag<T extends ValidComponent = "p">(props: Props<T>) {
${sees("[!!(props as { children?: unknown }).children, props.tone]", [true, undefined])}
}
`.replace("omit, ", ""),
    });
    const { said } = await names(root, "Card.tsx", "AnyTag.tsx");
    expect(said).toEqual({ "Card.tsx": ["Card.tsx pass"], "AnyTag.tsx": ["AnyTag.tsx pass"] });
  });

  it("puts the providers around it that it asks for", { timeout: 300_000 }, async () => {
    const context = (
      name: string,
      rest: string,
    ) => `import { createContext, useContext, type ParentProps } from "solid-js";
export const ${name}Context = createContext<{ name: string }>();
export function use${name}() {
  const context = useContext(${name}Context);
  if (!context) throw new Error("${name} is missing");
  return context;
}
${rest}`;
    const giver = (name: string, component: string, value = `{ name: "${name}" }`) =>
      `export function ${component}(props: ParentProps<{ open?: boolean }>) {
  return <${provider(`${name}Context`)} value={${value}}>{props.children}</${provider(`${name}Context`)}>;
}
`;
    const root = project({
      "theme.tsx": context("Theme", giver("Theme", "ThemeProvider")),
      // It needs the first one itself, so it cannot stay around that.
      "cart.tsx": `import { useTheme } from "./theme";
${context("Cart", giver("Cart", "CartProvider", "{ name: `${useTheme().name} cart` }"))}`,
      "Themed.tsx": `import { useCart } from "./cart";
import { useTheme } from "./theme";
export const Themed = () => <p>{useTheme().name} {useCart().name}</p>;
`,
      // Its name says nothing about the context, and with an id it would only be there for parts with the same one.
      "menu.tsx": context("Menu", ""),
      "Root.tsx": `import type { Component } from "solid-js";
import type { JSX } from "${jsx}";
import { MenuContext } from "./menu";
const Root: Component<{ menuId?: string; children?: JSX.Element }> = (props) =>
  props.menuId ? <>{props.children}</> : (
    <${provider("MenuContext")} value={{ name: "Menu" }}>{props.children}</${provider("MenuContext")}>
  );
export default Root;
`,
      "Item.tsx": `import { useContext as getContext } from "solid-js";
import { MenuContext } from "./menu";
export const Item = () => {
  const menu = getContext(MenuContext);
  if (!menu) throw new Error("Outside");
  return <p>{menu.name}</p>;
};
`,
      // Nor does this one, which is also written without JSX.
      "tabs.tsx": `import { createComponent, createContext, useContext, type ParentProps } from "solid-js";
const TabsContext = createContext<{ name: string }>();
export function Tabs(props: ParentProps) {
  return createComponent(${provider("TabsContext")}, { value: { name: "Tabs" }, get children() { return props.children; } });
}
export function Tab() {
  const tabs = useContext(TabsContext);
  if (!tabs) throw new Error("Outside");
  return <p>{tabs.name}</p>;
}
`,
      "Lost.tsx": `import { createContext, useContext } from "solid-js";
export const LostContext = createContext<{ name: string }>();
export function Lost() {
  const lost = useContext(LostContext) as { name: string };
  return <p>{lost.name}</p>;
}
`,
    });
    const { said } = await names(root, "Themed.tsx", "Item.tsx", "tabs.tsx#Tab", "Lost.tsx");
    expect(said).toEqual({
      "Themed.tsx": [
        "Themed.tsx pass",
        "Wrapped in providers from ThemeProvider.",
        "Wrapped in providers from CartProvider.",
      ],
      "Item.tsx": ["Item.tsx pass", "Wrapped in providers from Root."],
      "tabs.tsx": ["tabs.tsx pass", "Wrapped in providers from Tabs."],
      "Lost.tsx": [
        "Lost.tsx error",
        expect.stringMatching(
          new RegExp(
            `^".*" at Lost\\.tsx:[45] → Nothing here provides LostContext of Lost\\.tsx\\. Create 120fps\\.setup\\.tsx [^]*` +
              `import { LostContext } from "\\./Lost";\\s+export default \\(props\\) => <${provider("LostContext").replace(".", "\\.")} value=\\{`,
          ),
        ),
      ],
    });
  });

  it("measures parts of a router", { timeout: 300_000 }, async () => {
    const root = project(
      {
        "Links.tsx": `import { createMemo } from "solid-js";
import { useLocation, useNavigate, useParams } from "@solidjs/router";
export default function Links() {
  const path = createMemo(() => useLocation().pathname);
  const [params, navigate] = [useParams(), useNavigate()];
  return <nav><a href="/shop">Shop</a> <button onClick={() => navigate("/shop")}>{path()} {Object.keys(params).length}</button></nav>;
}
`,
      },
      { "@solidjs/router": "*" },
    );
    const { reports, said } = await names(root, "Links.tsx");
    expect(said).toEqual({ "Links.tsx": ["Links.tsx pass", "Wrapped in providers from @solidjs/router."] });
    expect(reports[0]!.metrics.map(({ name }) => name)).toContain('click "/ 0"');
  });

  it("names the line of each cause", { timeout: 600_000 }, async () => {
    const slow = (name: string, body: string, imports = "") => ({
      [`${name}.tsx`]: `import { createEffect, createMemo, createSignal, For, ${onMount} } from "solid-js";
import { work } from "./work";
${imports}export default function ${name}(props: { rows: { id: number; name: string }[] }) {
${body}
}
`,
    });
    const root = project({
      "work.ts": WORK.replace("1e6", "3e6"),
      ...slow(
        "Body",
        `  let n = 0;\n  for (let i = 0; i < 12; i++) n += work(i);\n  return <p>{n} {props.rows.length}</p>;`,
      ),
      ...slow("Memo", `  const total = createMemo(() => work(props.rows.length)); // here\n  return <p>{total()}</p>;`),
      ...slow(
        "Direct",
        `  const total = createMemo(() => {
    let n = props.rows.length;
    for (let i = 0; i < 6e6; i++) n = (n * 31 + i) % 1000003;
    return n;
  });
  return <p>{total()}</p>;`,
      ),
      ...slow(
        "Row",
        `  return (
    <ul>
      <For each={props.rows}>
        {(row) => {
          let n = row.id; // the row
          for (let i = 0; i < 3e5; i++) n = (n * 31 + i) % 1000003;
          return <li>{row.name} {n}</li>;
        }}
      </For>
    </ul>
  );`,
      ),
      ...slow(
        "Jsx",
        `  return (
    <div>
      <p>Total</p>
      <p>
        {Array.from({ length: 6e5 }, (_, i) => (i * 31 + props.rows.length) % 1000003).reduce((a, b) => (a + b) % 97, 0)}
      </p>
    </div>
  );`,
      ),
      ...slow(
        "Handler",
        `  const [size, setSize] = createSignal(props.rows.length);
  return (
    <button
      onClick={() => {
        let n = size();
        for (let i = 0; i < 6e6; i++) n = (n * 31 + i) % 1000003;
        setSize(n);
      }}
    >
      Size
    </button>
  );`,
      ),
      ...slow(
        "Effect",
        `  const [size, setSize] = createSignal(0);
  ${effect("props.rows.length", "setSize(work(value));")} // here
  return <p>{size()}</p>;`,
      ),
      ...slow(
        "Leak",
        `  const [width, setWidth] = createSignal(0);
  addEventListener("resize", () => setWidth(innerWidth)); // here
  return <p>{width()} {props.rows.length}</p>;`,
      ),
      "ListRow.tsx": `export function ListRow(props: { text: string }) {\n  return <li>{props.text}</li>;\n}\n`,
      ...slow(
        "Long",
        `  const rows = Array.from({ length: 3000 }, (_, index) => \`Row \${index}\`);
  return (
    <div>
      <ul><li>{props.rows.length}</li></ul>
      <ul>
        <For each={rows}>
          {(row) => (
            <ListRow text={row} />
          )}
        </For>
      </ul>
    </div>
  );`,
        `import { ListRow } from "./ListRow";\n`,
      ),
    });
    const files = ["Body", "Memo", "Direct", "Row", "Jsx", "Handler", "Effect", "Leak", "Long"].map(
      (name) => `${name}.tsx`,
    );
    const { reports } = await measure(root, ...files);
    const found = Object.fromEntries(reports.map((one) => [one.file, [one.findings[0]?.title, causes(one)[0]]]));
    const at = (file: string, text: string) => `${file}:${lineOf(path.join(root, file), text)}`;
    const said = JSON.stringify(reports.map(({ file, findings }) => [file, findings]));
    expect(found, said).toEqual({
      "Body.tsx": [expect.stringMatching(/^work is slow/), expect.stringContaining(at("work.ts", "for (let"))],
      "Memo.tsx": [expect.stringMatching(/^work is slow/), expect.stringContaining(at("work.ts", "for (let"))],
      "Direct.tsx": ["A memo in Direct.tsx is slow", expect.stringContaining(at("Direct.tsx", "for (let"))],
      "Effect.tsx": [expect.stringMatching(/^work is slow/), expect.stringContaining(at("work.ts", "for (let"))],
      "Row.tsx": [
        expect.stringMatching(/^A row in Row\.tsx is slow/),
        expect.stringContaining(at("Row.tsx", "for (let")),
      ],
      "Jsx.tsx": [
        expect.stringMatching(/^The JSX of Jsx\.tsx is slow/),
        expect.stringContaining(at("Jsx.tsx", "Array.from")),
      ],
      "Handler.tsx": [
        expect.stringMatching(/^A handler in the JSX of Handler\.tsx/),
        expect.stringContaining(at("Handler.tsx", "for (let")),
      ],
      "Leak.tsx": [
        expect.stringContaining('leaves a "resize" listener'),
        expect.stringContaining(at("Leak.tsx", "// here")),
      ],
      "Long.tsx": [expect.stringContaining("renders 3,000 <li>"), expect.stringContaining(at("Long.tsx", "<ListRow"))],
    });
    const adviceFor = (file: string) => reports.find((one) => one.file === file)!.findings[0]!.fix;
    expect(["Memo.tsx", "Direct.tsx"].map(adviceFor).join("\n")).not.toMatch(
      /in a createMemo[.:,]? *(for|instead)|Call \w+ in|Compute this/,
    );
    // No component runs a second time, so nothing may ask to avoid that.
    expect(said).not.toMatch(/useMemo|useCallback|React\.memo|computed|re-?render/i);
  });

  it("takes props from a sidecar and providers from a setup file", { timeout: 300_000 }, async () => {
    const root = project({
      "tone.ts": `import { createContext } from "solid-js";\nexport const Tone = createContext("none");\n`,
      "Label.tsx": `import { useContext } from "solid-js";
import { useRegisterSW } from "virtual:pwa-register/solid";
import { title } from "./config";
import { Tone } from "./tone";
// A helper that says nothing about what it returns.
const named = (component: Function): Function => component;
function Label(props: { text: string }) {
${sees("[props.text, useContext(Tone), title, useRegisterSW().needRefresh[0]()]", ["from the sidecar", "from the setup file", "configured", false])}
}
export default named(Label);
`,
      // Read while it loads, so the setup file has to come first.
      "config.ts": `export const title = (globalThis as { CONFIG?: { title: string } }).CONFIG!.title;\n`,
      "Label.120fps.tsx": `export default { text: "from the sidecar" };\n`,
      "120fps.setup.tsx": `import { Tone } from "./tone";
globalThis.CONFIG = { title: "configured" };
export default (props) => <${provider("Tone")} value="from the setup file">{props.children}</${provider("Tone")}>;
`,
    });
    const { said } = await names(root, "Label.tsx");
    expect(said).toEqual({ "Label.tsx": ["Label.tsx pass", "Wrapped in providers from 120fps.setup.tsx."] });
  });

  it("takes props from stories, and from the sidecar that --init writes", { timeout: 300_000 }, async () => {
    const root = project({
      "Tag.tsx": `export function Tag(props: { text: string; size: "small" | "large" }) {
${sees("[props.text, props.size, !!document.querySelector('.around')]", ["from the story", "large", true])}
}
`,
      "Tag.stories.tsx": `import { Tag } from "./Tag";
export default {
  component: Tag,
  args: { text: "from the story" },
  decorators: [(Story) => { const around = <div class="around" />; document.querySelector("#root").before(around); return <Story />; }],
};
export const Large = { args: { size: "large" } };
export const Drawn = { render: (args) => <Tag {...args} size="large" /> };
`,
      "Panel.tsx": `import type { JSX } from "${jsx}";
export default function Panel(props: { title: string; footer: JSX.Element }) {
  return <section><h2>{props.title}</h2>{props.footer}</section>;
}
`,
    });
    const written = await run(root, ["Panel.tsx", "--init"]);
    expect(written.stdout, written.output).toContain("Wrote Panel.120fps.tsx.");
    const { reports, said } = await names(root, "Tag.tsx", "Panel.tsx");
    expect(said).toEqual({ "Tag.tsx": ["Tag.tsx pass"], "Panel.tsx": ["Panel.tsx pass"] });
    expect(reports.map(({ props }) => props).toSorted()).toEqual([
      expect.stringContaining("Panel.120fps.tsx"),
      expect.stringContaining("Tag.stories.tsx"),
    ]);
  });

  it("keeps React components apart from Solid's in one project", { timeout: 300_000 }, async () => {
    const compilerOptions = {
      jsx: "preserve",
      jsxImportSource: jsx,
      moduleResolution: "bundler",
      module: "esnext",
      target: "esnext",
    };
    const typed = (shown: string, imports = "") => `import type { ReactNode } from "react";
${imports}export default (props: { title: string; extra?: ReactNode }) => <p class="typed">{${shown}}</p>;
`;
    const root = project(
      {
        "Plain.tsx": `export default () => <p class="plain">Plain</p>;\n`,
        "Typed.tsx": typed("props.title"),
        // As Vite's templates have it.
        "tsconfig.json": JSON.stringify({ files: [], references: [{ path: "./tsconfig.app.json" }] }),
        "tsconfig.app.json": JSON.stringify({ compilerOptions }),
      },
      { react: "*" },
    );
    write(root, {
      "react/tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx" } }),
      "react/Hooked.tsx": `import { useState } from "react";\nexport default () => <p>{useState(1)[0]}</p>;\n`,
      "react/Bridge.tsx": `import { createSignal } from "solid-js";
import { useState } from "react";
export default () => <p>{useState(1)[0]} {typeof createSignal}</p>;
`,
      "react/Mixed.tsx": typed("createSignal(props.title)[0]()", `import { createSignal } from "solid-js";\n`),
      // A project in JavaScript has no tsconfig.
      "react/old/jsconfig.json": JSON.stringify({ compilerOptions }),
      "react/old/Card.jsx": `export default () => <p class="card">Card</p>;\n`,
    });
    const inReact = ["Hooked.tsx", "Bridge.tsx", "Mixed.tsx", "old/Card.jsx"].map((name) => `react/${name}`);
    const files = ["Plain.tsx", "Typed.tsx", ...inReact];
    const { reports, output } = await measure(root, ...files);
    const said = Object.fromEntries(reports.map(({ file, verdict, update }) => [file, `${verdict}, ${update}`]));
    expect(said, output).toEqual({
      "Plain.tsx": "pass, changed data",
      "Typed.tsx": "pass, changed data",
      "react/Hooked.tsx": "pass, null",
      "react/Bridge.tsx": "pass, null",
      "react/Mixed.tsx": "pass, changed data",
      "react/old/Card.jsx": "pass, changed data",
    });
  });

  it("finds what became slower since a commit, and only that", { timeout: 300_000 }, async () => {
    const list = (each: string) => `import { For } from "solid-js";
import { work } from "./work";
export default (props: { rows: { id: number; name: string }[] }) => <ul><For each={props.rows}>{(row) => <li>{row.name} ${each}</li>}</For></ul>;
`;
    const root = project({
      "work.ts": WORK.replace("1e6", "1e5"),
      "Slower.tsx": list("{row.id}"),
      "Same.tsx": list("{row.id}"),
    });
    write(root, { ".gitignore": "node_modules\n" });
    commitAll(root);
    write(root, { "Slower.tsx": list("{work(row.id)}") });
    const { reports, output } = await measure(root, "Slower.tsx", "Same.tsx", "--vs", "HEAD");
    const changes = Object.fromEntries(
      reports.map(({ file, metrics }) => [file, metrics.find(({ kind }) => kind === "mount")?.change]),
    );
    expect(changes, output).toEqual({ "Slower.tsx": "slower", "Same.tsx": "same" });
  });

  it("says how to install the compiler when it is missing", { timeout: 60_000 }, async () => {
    const root = tempDir({
      "package.json": manifest({ "solid-js": "*" }),
      "node_modules/solid-js/package.json": JSON.stringify({
        name: "solid-js",
        version: version === 1 ? "1.9.0" : "2.0.0",
      }),
      "Card.tsx": "export default () => <p>Card</p>;\n",
    });
    const { said } = await names(root, "Card.tsx");
    expect(said).toEqual({
      "Card.tsx": [
        "Card.tsx error",
        `${plugin} is not installed; it compiles the JSX of Solid. → Run: npm add ${plugin}`,
      ],
    });
  });
});
