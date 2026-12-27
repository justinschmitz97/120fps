import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { PLAIN, react, VUE } from "./apps.js";
import {
  at,
  byName,
  causes,
  CLI,
  commitAll,
  git,
  installed,
  manifest,
  measure,
  OUTSIDE,
  preload,
  reportsOf,
  run,
  TAILWINDS,
  tempDir,
  write,
  type Files,
  shown,
  onEveryMachine,
} from "./files.js";
import type { Report } from "../src/types.js";

/** What is said about both versions of these files, by the name of the component. */
async function compare(before: Files, after: Files, ...args: string[]) {
  const root = tempDir({ ...react(), ...before });
  commitAll(root);
  write(root, after);
  const files = Object.keys(before).filter((file) => /\b[A-Z]\w+\.tsx$/.test(file) && !file.includes("Part"));
  const { code, reports, output } = await measure(root, ...files, "--vs", "HEAD", ...args);
  const statuses = (file: string) =>
    reports.find((one) => one.file === file)!.findings.map(({ status, title }) => `${status}: ${title}`);
  return { code, output, statuses, of: (file: string) => reports.find((one) => one.file === file)! };
}

describe.concurrent("next to the old version", { timeout: 600_000 }, () => {
  it("fails for a slow function that was added, and names the edit that makes other code cost more", async () => {
    const card = (call: string) =>
      `${call ? "function shout(text) {\n  const end = performance.now() + 40;\n  while (performance.now() < end);\n  return text;\n}\n" : ""}export default ({ title }: { title: string }) => <h2>{${call || "title"}}</h2>;\n`;
    const list = (steps: number) =>
      `import { Part } from "./Part";\n\nexport default function List() {\n  return <Part steps={${steps}} />;\n}\n`;
    const props = (names: string, text: string, rest = "") =>
      `export default function Props({ ${names} }: { ${text}: string${rest && "; tags?: string[]"} }) {\n${rest}  return <h2>{${text}}</h2>;\n}\n`;
    const slow = "  if (tags) for (const end = performance.now() + 15; performance.now() < end; );\n";
    const { code, output, of } = await compare(
      {
        "Card.tsx": card(""),
        "List.tsx": list(1),
        "Part.tsx": `export function Part({ steps }: { steps: number }) {\n  let sum = 0;\n  for (let step = 0; step < steps; step++) sum += Math.sqrt(step);\n  return <p>{String(sum > 0)}</p>;\n}\n`,
        "Props.tsx": props("title", "title"),
      },
      { "Card.tsx": card("shout(title)"), "List.tsx": list(1e7), "Props.tsx": props("heading, tags", "heading", slow) },
    );
    expect(of("Card.tsx").verdict, output).toBe("fail");
    expect(of("Card.tsx").metrics[0]).toMatchObject({ name: "mount", change: "slower" });
    expect(of("Card.tsx").findings[0]).toMatchObject({
      id: "hot-function",
      status: "new",
      at: { file: "Card.tsx", line: 3 },
    });
    expect(of("List.tsx").findings[0], output).toMatchObject({
      status: "worse",
      edited: [{ file: "List.tsx", line: 4 }],
      at: { file: "Part.tsx" },
    });
    // Both versions get the props of the old one, apart from what the new one cannot do without.
    expect(Object.keys(of("Props.tsx").given!), output).toEqual(["heading"]);
    expect(of("Props.tsx").metrics.map(({ change }) => change)).toEqual(["same", "same"]);
    expect(onEveryMachine(of("Props.tsx").notes)).toEqual(["Not given, since the old version has no such prop: tags."]);
    expect(code, output).toBe(1);
  });

  it("names the stylesheet that changed when only style and layout take longer", async () => {
    const wall = (rows: number, sheet: string) =>
      `import "./${sheet}.css";\nexport default () => <div>{Array.from({ length: ${rows} }, (_, row) => <div className="row" key={row}><b>{row}</b><i>a</i><i>b</i></div>)}</div>;\n`;
    const plain = "\n.row { margin: 0 }\n";
    const text = 'content: "x x"; display: inline-grid';
    const grid = `${plain}.row { display: grid; grid-template-columns: repeat(40, minmax(min-content, 1fr)) }\n.row > *::before { ${text} }\n.row > *::after { ${text} }\n`;
    const { output, of } = await compare(
      {
        "Wall.tsx": wall(600, "wall"),
        "wall.css": `@import "./rows.css";\n`,
        "rows.css": plain,
        "Tile.tsx": wall(90, "tile"),
        "tile.css": plain,
        "other.css": plain,
        "index.html": `<script type="module" src="./main.tsx"></script>`,
        "main.tsx": `import "./app.css";\n`,
        "app.css": plain.replace(".row", ".cell"),
        "Page.tsx": wall(200, "wall")
          .replace('row"', 'cell"')
          .replace(/import.*/, ""),
      },
      { "app.css": grid.replaceAll(".row", ".cell"), "rows.css": grid, "tile.css": grid, "other.css": grid },
    );
    expect(of("Wall.tsx").findings[0], output).toMatchObject({
      id: "large-dom",
      status: "worse",
      edited: [{ file: "rows.css", line: 3 }],
      fix: expect.stringMatching(/^Check that change first/),
    });
    expect(of("Page.tsx").findings[0], output).toMatchObject({
      status: "worse",
      edited: [{ file: "app.css", line: 3 }],
    });
    expect(of("Tile.tsx").findings, output).toEqual([]);
    expect(of("Tile.tsx").notes.join("\n"), output).toMatch(
      /^mount(, .*)? got slower in style, layout and painting, not in JavaScript\. Changed: tile\.css:3\.$/m,
    );
  });

  it("blames no stylesheet for what the component or a selector does", async () => {
    const sheets = ["index", "print", "theme"];
    const list = (title: string, style = "") =>
      `export default () => <div><h2>${title}</h2>{Array.from({ length: 1600 }, (_, row) => <div className="row" key={row}${style}><b>{row}</b><i>a</i><i>b</i></div>)}</div>;\n`;
    const slow = ` style={{ display: "inline-grid", gridTemplateColumns: "repeat(auto-fit, minmax(20px, 1fr))", width: "fit-content" }}`;
    const sheet = (more: string) => `${more}.row { margin: 0 }\n`;
    const app = {
      "index.html": `<script type="module" src="./main.tsx"></script>`,
      "main.tsx": sheets.map((name) => `import "./${name}.css";\n`).join(""),
    };
    const apart = (folder: string) =>
      at(folder, {
        ...react(),
        ...app,
        ...Object.fromEntries(sheets.map((name) => [`${name}.css`, sheet("")])),
        "List.tsx": list("Rows"),
      });
    const { output, of } = await compare(
      { ...apart("own"), ...apart("selector"), ...apart("vars") },
      {
        ...at("own", {
          "List.tsx": list("Rows", slow),
          "index.css": sheet("/* new */\n"),
          "print.css": sheet(".nowhere { color: red }\n"),
          "theme.css": sheet("@media print { .row { color: red } }\n").replace("margin: 0", "margin:0;"),
        }),
        ...at("selector", {
          "List.tsx": list("All rows"),
          "index.css": `${sheet("")}.row:has(~ .row .none) { color: red }\n`,
        }),
        // It may be the reason, and it may not.
        ...at("vars", { "List.tsx": list("Rows", slow), "index.css": "@layer base, app;\n.row { margin: 0 }\n" }),
      },
    );
    expect(of("own/List.tsx").findings[0], output).toMatchObject({
      status: "worse",
      edited: [{ file: "own/List.tsx", line: 1 }],
    });
    expect(of("selector/List.tsx").findings[0], output).toMatchObject({
      title: ".row:has(~ .row .none) is slow to match",
      status: "new",
      edited: [],
      at: { file: "selector/index.css", line: 2 },
    });
    expect(of("vars/List.tsx").findings[0], output).toMatchObject({ id: "large-dom", status: "remaining", edited: [] });
  });

  it("knows a control again that was reworded, and holds one in the place of another only against the budget", async () => {
    const list = (count: number, ms: number, name: string) => `import { useState } from "react";
export default function List() {
  const [sum, setSum] = useState(0);
  const wait = (ms: number) => () => {
    const end = performance.now() + ms;
    while (performance.now() < end);
    setSum(sum + 1);
  };
  return <p><button onClick={wait(${ms})}>Sort ${count} rows</button><button onClick={wait(${ms + 1})}>${name}</button>{sum}</p>;
}
`;
    const pager = (size: number, name: string) => `import { useState } from "react";
export default function Pager() {
  const [size, setSize] = useState(10);
  return <div><button onClick={() => setSize(${size})}>${name}</button><ol>{Array.from({ length: size }, (_, row) => <li key={row}>{row}</li>)}</ol></div>;
}
`;
    const LOOP = "for (const end = performance.now() + 20; performance.now() < end; ); ";
    const form = (name: string, work: string) => `import { useState } from "react";
export default function Form() {
  const [sum, setSum] = useState(0);
  return <p><button onClick={() => { ${work}setSum(sum + 1); }}>${name}</button>{sum}</p>;
}
`;
    const part = (name: string, tag: string) =>
      `const ${name} = ({ row }: { row: number }) => { let x = 0; for (let k = 0; k < 30000; k++) x += Math.sqrt(k); return <${tag}>{row} {x > 0}</${tag}>; };\n`;
    const cells = (row: string, cell: string) =>
      `import { memo } from "react";\nconst rows = Array.from({ length: 300 }, (_, row) => row);\n${part("Row", "p")}${part("Cell", "b")}const First = ${row};\nconst Second = ${cell};\nexport default () => <div>{rows.map((row) => <First key={row} row={row} />)}{rows.map((row) => <Second key={row} row={row} />)}</div>;\n`;
    const keys = (key: string) =>
      `export default () => <ul>{Array.from({ length: 12 }, (_, i) => <li${key}>{i}</li>)}</ul>;\n`;
    const { output, of } = await compare(
      {
        "List.tsx": list(400, 40, "Recalculate"),
        "Pager.tsx": pager(0, "Hide"),
        "Form.tsx": form("Send", ""),
        "Swap.tsx": form("Refresh", "").replace("sum + 1);", "sum + 2);"),
        "More.tsx": form("Save", ""),
        "Cells.tsx": cells("Row", "memo(Cell)"),
        "server/package.json": manifest({ next: "15", react: "19" }),
        "server/node_modules/next/package.json": '{ "name": "next", "version": "15.0.0" }',
        "server/app/Menu.tsx": keys(" key={i}"),
      },
      {
        "List.tsx": list(200, 16, "Compute"),
        "Pager.tsx": pager(200, "Show all"),
        "Swap.tsx": form("Export", LOOP),
        "More.tsx": form("Save all", LOOP).replace("{sum}</p>", "{sum}<i>Hint</i></p>"),
        "Form.tsx": form("Submit", LOOP),
        "Cells.tsx": cells("memo(Row)", "Cell"),
        "server/app/Menu.tsx": keys(""),
      },
    );
    expect(of("List.tsx").metrics.slice(2), output).toMatchObject([
      { name: 'click "Sort 200 rows"', change: "faster" },
      { name: 'click "Compute"', change: "faster" },
    ]);
    const { verdict, metrics } = of("Pager.tsx");
    expect([verdict, metrics.at(-1)], output).toMatchObject(["pass", { name: 'click "Show all"', before: null }]);
    // Slower, but far from the budget.
    const { metrics: clicks, notes } = of("Form.tsx");
    expect(clicks.at(-1), output).toMatchObject({ name: 'click "Submit"', change: "slower", fails: true });
    expect(onEveryMachine(notes), output).toEqual([
      'click "Submit" is compared with click "Send", which was in its place.',
    ]);
    // Neither its text nor what it does has anything in common with the old one.
    expect(of("Swap.tsx").verdict, output).toBe("pass");
    expect(of("Swap.tsx").metrics.at(-1)).toMatchObject({ name: 'click "Export"', before: null });
    expect(of("Swap.tsx").notes[0]).toMatch(
      /^New, so not compared: click "Export" \(\d+ ms\)\. Gone: click "Refresh"\.$/,
    );
    // Another element more on the page has nothing to do with the click.
    expect(of("More.tsx").metrics.at(-1), output).toMatchObject({ name: 'click "Save all"', change: "slower" });
    // Another component re-renders now, although the update takes as long as before.
    const { metrics: times, findings } = of("Cells.tsx");
    expect(
      times.find(({ name }) => name === "update"),
      output,
    ).toMatchObject({ change: "same" });
    const wasted = findings.filter(({ id }) => id === "wasted-renders");
    expect(wasted.map(({ status, title }) => `${status} ${title.split(" ")[0]}`)).toEqual(["new Cell"]);
    // Nothing of a server component renders again, so its list needs no keys.
    expect(of("server/app/Menu.tsx").findings, output).toEqual([]);
  });

  it("compares a control that is repaired by now only where the old one did the same", async () => {
    const form = (field: string, inside: string, dead: string, count: string) => `import { useState } from "react";
const busy = (ms: number) => { for (const end = performance.now() + ms; performance.now() < end; ); };
interface Props { text: string; onText(text: string): void }
${field}
export default function Form() {
  const [text, setText] = useState("");
  const [count, setCount] = useState(0);
  if (text.length > 2) busy(40);
  ${inside}
  return (
    <div>
      <City text={text} onText={setText} />
      <button onClick={() => { ${dead} }}>Open</button>
      <button onClick={() => { ${count} }}>Count</button>
      <p>{count}</p>
    </div>
  );
}
`;
    const city = `const City = ({ text, onText }: Props) =>
  <input aria-label="City" value={text} onChange={(event) => onText(event.target.value)} />;`;
    const { output, of } = await compare(
      // Made anew by each render, the field loses the focus after the first letter.
      { "Form.tsx": form("", city, "if (count < 0) setCount(1);", "setCount(count + 1);") },
      { "Form.tsx": form(city, "", "busy(12); setCount(9);", "busy(12); setCount(count + 1);") },
    );
    const { metrics, notes } = of("Form.tsx");
    expect(metrics.slice(2), output).toMatchObject([
      { name: 'type "City"', before: expect.any(Number), change: "same" },
      { name: 'click "Open"', before: null, fails: false },
      { name: 'click "Count"', change: "slower", fails: true },
    ]);
    expect(onEveryMachine(notes), output).toEqual([
      'Not compared, since it did nothing in the old version: click "Open".',
    ]);
  });

  it("asks the old version again before it calls a cause new", async () => {
    // The old one grows in a line on the first look at its page, and faster than that from then on.
    // It loops more, since Chrome runs a loop faster that was skipped at first.
    const grows = (isSlow: string, steps: number) => `let wasLong = false, isAgain = false;
export default function List({ items }: { items: string[] }) {
  wasLong ||= items.length === 800;
  isAgain ||= wasLong && items.length < 50;
  let sum = 0;
  if (${isSlow}) for (let i = 0; i < items.length * items.length * ${steps}; i++) sum += Math.sqrt(i);
  return <ul title={String(sum > 0)}>{items.map((item, at) => <li key={at}>{item}</li>)}</ul>;
}
`;
    const { code, output, statuses } = await compare(
      { "List.tsx": grows("isAgain", 15) },
      { "List.tsx": grows("true", 10) },
    );
    expect(statuses("List.tsx"), output).toEqual([expect.stringMatching(/^remaining: Cost grows faster than `items`/)]);
    expect(code, output).toBe(0);
  });

  it("tells what is new from what was there on the same line, in the same step or under another name", async () => {
    // Work of its own: waiting for a time would be spent in the clock, which is slow in some virtual machines.
    const code = (sort: string, steps: number, folder: string, onClick: string) =>
      [
        `import { useState } from "react";`,
        `import { useSize } from "./${folder}/useSize";`,
        `function ${sort}(text: string) { let sum = 0; for (let step = 0; step < ${steps}; step++) sum += Math.sqrt(step); return sum && text; }`,
        `const fail = (text: string) => { throw new Error(text); };`,
        "export default function Card() {",
        "  const [count, setCount] = useState(0);",
        "  useSize();",
        `  return <button onMouseDown={() => fail("known")} onClick={() => { setCount(count + 1); ${onClick} }}>{${sort}("Go")}{count}</button>;`,
        "}\n",
      ].join("\n");
    const size = `import { useEffect } from "react";\nexport const useSize = () => useEffect(() => addEventListener("resize", () => {}), []);\n`;
    const root = tempDir({
      ...react(),
      "Card.tsx": code("sortAll", 1.6e7, "hooks", ""),
      "hooks/useSize.ts": size,
      // Only a search for all components that a change affects would stumble over it.
      "other/package.json": "{",
      "other/label.ts": "export const label = 1;\n",
    });
    commitAll(root);
    rmSync(path.join(root, "hooks"), { recursive: true });
    write(root, {
      "Card.tsx": code("sortFast", 8e6, "lib", `fail("added");`),
      "lib/useSize.ts": size,
      "other/label.ts": "export const label = 2;\n",
    });
    git(root, "add", "-A");

    const { reports } = await measure(root, "Card.tsx", "--vs", "HEAD");
    expect(reports[0]!.findings.map(({ status, title }) => `${status}: ${title}`).sort()).toEqual([
      "fixed: sortAll is slow",
      'new: click "Go0" throws: "added"',
      "new: sortFast is slow",
      'remaining: Every mount leaves a "resize" listener behind',
    ]);
  });

  it.each(["3", "4"])("styles the old version with the classes it had, with Tailwind %s", async (version) => {
    const card = (own: string, other: string) => `import { useEffect } from "react";
const isStyled = (name: string) => getComputedStyle(document.body).getPropertyValue("--on-" + name) !== "";
export default function Card() {
  useEffect(() => {
    if (!isStyled("${own}")) throw new Error("no style");
    if (isStyled("${other}")) throw new Error("a style of the other version");
  }, []);
  return <p className="on-${own}">Card</p>;
}
`;
    // Tailwind 3 takes more to search, but cannot leave a file out.
    const before = card("old", version === "3" ? "none" : "new");
    const { of } = await compare({ ...TAILWINDS[version], "Card.tsx": before }, { "Card.tsx": card("new", "old") });
    const { verdict, notes, metrics } = of("Card.tsx");
    expect([verdict, notes, metrics.map(({ change }) => change)]).toEqual(["pass", [], ["same", "same"]]);
  });

  const vuePart = (own: string) => ({
    "Part.vue": `<script setup>
import { onMounted, ref } from "vue";
const text = ref();
onMounted(() => {
  if (getComputedStyle(text.value).getPropertyValue("--of") !== "${own}") throw new Error("not its own style");
});
</script>
<template><p ref="text">Card</p></template>
<style scoped>p { --of: ${own}; }</style>
`,
  });
  const part = (own: string) => ({
    "name.ts": `export const name = globalThis.missing ?? "${own}";\n`,
    "Part.tsx": `import { name } from "./name";
export function Part() {
  if (name !== "${own}") throw new Error("a file of the other version");
  return <p>Card</p>;
}
`,
  });
  it.each([
    [
      "Vue's own plugin",
      "Card.vue",
      { ...VUE, "Card.vue": `<script setup>import Part from "./Part.vue";</script>\n<template><Part /></template>\n` },
      vuePart,
    ],
    [
      "a plugin of the project",
      "Card.tsx",
      {
        "vite.config.js": `const codes = (globalThis.codes ??= new Map());
const transform = async (code, id) => {
  if (!id.endsWith("name.ts")) return;
  codes.set(id, code);
  await new Promise((done) => setTimeout(done, 200));
  return codes.get(id);
};
export default { plugins: [{ name: "by-name", transform }] };`,
        "Card.tsx": `import { Part } from "./Part";\nexport default () => <Part />;\n`,
      },
      part,
    ],
  ])("mixes nothing of both versions where %s keeps files by name", async (_, card, files, changed) => {
    const root = commitAll(tempDir({ ...react(), ...files, ...changed("old") }));
    write(root, changed("new"));
    const { reports, output } = await measure(root, card, "--vs", "HEAD");
    const [{ verdict, notes, metrics }] = reports as [Report];
    expect([verdict, notes, metrics.map(({ change }) => change)], output).toEqual(["pass", [], ["same", "same"]]);
  });

  it.each([
    ["Vue's own plugin", {}],
    [
      "the plugin of the project",
      { "vite.config.js": `import vue from "@vitejs/plugin-vue";\nexport default { plugins: [vue()] };\n` },
    ],
  ])("builds the old version with the props its types had, with %s", async (_, config) => {
    const root = tempDir({
      ...VUE,
      ...config,
      "types.ts": `export * from "./props";\n`,
      "props.ts": "export interface Props {\n  label?: string;\n}\n",
      "Part.vue": `<script setup lang="ts">
import type { Props } from "./types";
const props = defineProps<Props>();
const end = performance.now() + ("sorted" in props ? 40 : 0);
while (performance.now() < end);
</script>
<template><p>{{ label }}</p></template>
`,
      "Card.vue": `<script setup>import Part from "./Part.vue";</script>\n<template><Part label="Save" sorted="yes" /></template>\n`,
    });
    commitAll(root);
    write(root, { "props.ts": "export interface Props {\n  label?: string;\n  sorted?: string;\n}\n" });
    const { reports, output } = await measure(root, "Card.vue", "--vs", "HEAD");
    expect(reports[0]!.verdict, output).toBe("fail");
    expect(reports[0]!.metrics[0], output).toMatchObject({ name: "mount", change: "slower" });
  });

  it("sees an edit between two measurements of the same process", async () => {
    const card = (name: string) => `import { useEffect } from "react";
export default function Card() {
  useEffect(() => {
    if (!getComputedStyle(document.body).getPropertyValue("--on-" + "${name}")) throw new Error("no style for ${name}");
  }, []);
  return <p className="on-${name}">Card</p>;
}
`;
    const root = commitAll(tempDir({ ...react(), ...TAILWINDS[4], "Card.tsx": card("base") }));
    write(root, { "Card.tsx": card("first") });
    const code = `import { writeFileSync } from "node:fs";
const load = (name) => import(new URL(name, ${JSON.stringify(pathToFileURL(CLI))}));
const { Device } = await load("browser.js"); const { measure } = await load("measure.js"); const { selectTargets } = await load("targets.js");
const device = Device.start(); const said = [];
for (const text of ${JSON.stringify(["", card("second")])}) {
  if (text) writeFileSync("Card.tsx", text);
  const { overlay } = selectTargets(["Card.tsx"], "HEAD");
  const { verdict, error, notes } = await measure("Card.tsx", { device, budgets: {}, before: overlay });
  said.push([verdict, error?.message, notes]);
}
console.log(JSON.stringify(said)); await (await device).browser.close(); process.exit();`;
    const said = execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, encoding: "utf8" });
    const measured = JSON.parse(said) as [string, string | null, string[]][];
    expect(measured.map(([verdict, error, notes]) => [verdict, error, onEveryMachine(notes)])).toEqual(
      Array(2).fill(["pass", null, []]),
    );
  });

  it("builds the old version again only when something that went into it has changed", async () => {
    const card = (text: string) =>
      `import "./card.css";\nexport default function Card({ size }: { size: number }) {\n  return <p title={String(size)}>${text}</p>;\n}\n`;
    const temp = tempDir({ "shared.json": "{}" }, OUTSIDE);
    const root = commitAll(
      tempDir({
        ...react(),
        ...installed("tool", "export const tool = 1;"),
        ".gitignore": "made.css\nnode_modules\n.env.local\n.next\n.nuxt\ndist\ngen\nflags.json\n",
        "package-lock.json": "{}",
        "made.css": "p { margin: 1px }",
        "card.css": `@import "./made.css";`,
        "vite.config.js": `import { appendFileSync, readFileSync } from "node:fs"; const builds = ${JSON.stringify(path.join(temp, "builds"))};
const buildStart = () => {
  appendFileSync(builds, "+");
  globalThis.shared ??= readFileSync(${JSON.stringify(path.join(temp, "shared.json"))});
};
export default { plugins: [{ name: "count", buildStart }] };`,
        "Card.tsx": card("Card").replace("import", `import "tool";\nimport`),
        "Other.tsx": PLAIN,
      }),
    );
    const buildsAfter = async (files: Files) => {
      write(root, files);
      writeFileSync(path.join(temp, "builds"), "");
      const env = { TEMP: temp, TMP: temp, TMPDIR: temp };
      const { output, reports } = reportsOf(await run(root, ["Card.tsx", "--vs", "HEAD", "--json"], env));
      expect(reports.find(({ file }) => file === "Card.tsx")?.metrics[0]?.change, output).toBeDefined();
      return readFileSync(path.join(temp, "builds"), "utf8").length;
    };
    const kept = path.join(temp, "120fps-kept/old-builds");
    const many = Array.from({ length: 2000 });
    const cutOff = () => readdirSync(kept).forEach((name) => truncateSync(path.join(kept, name), 1000));
    const changes: [what: string, change: () => Files][] = [
      ["another file", () => ({ "Other.tsx": "export default () => <p>Other</p>;\n" })],
      ["a new file", () => ({ "New.tsx": PLAIN })],
      ["a sheet that Git ignores", () => ({ "made.css": "p { margin: 2px }" })],
      ["what Nuxt generates", () => ({ ".nuxt/components.d.ts": "export {};" })],
      ["what only the config reads", () => ({ "flags.json": "{}" })],
      [
        "a file elsewhere that a plugin has read for the new version and kept",
        () => ({ [path.relative(root, path.join(temp, "shared.json"))]: "{ }" }),
      ],
      ["what a package of the workspace builds", () => ({ "packages/ui/dist/index.js": "export {};" })],
      ["a package", () => ({ "node_modules/tool/index.js": "export const tool = 2;" })],
      ["the lockfile", () => ({ "package-lock.json": "{ }" })],
      ["what is installed", () => ({ "node_modules/.package-lock.json": "{}" })],
      ["a variable", () => ({ ".env.local": "VITE_NAME=1" })],
      ["the scenes", () => ({ "Card.120fps.tsx": "export default [{ size: 2 }];\n" })],
      ["the config", () => ({ "vite.config.js": `${readFileSync(path.join(root, "vite.config.js"), "utf8")}// new` })],
      ["the commit", () => (git(root, "commit", "-qam", "next"), {})],
      ["the kept build itself", () => (cutOff(), {})],
      [
        "too many files that Git ignores",
        () => Object.fromEntries(many.map((_, index) => [`gen/${index}.json`, "{}"])),
      ],
      ["nothing, with that many", () => ({})],
    ];
    const builds: Record<string, number> = { first: await buildsAfter({ "Card.tsx": card("one") }) };
    builds.edit = await buildsAfter({ "Card.tsx": card("two"), ".next/trace": "1" });
    for (const [what, change] of changes) builds[what] = await buildsAfter({ "Card.tsx": card(what), ...change() });
    expect(builds).toEqual({ first: 2, edit: 1, ...Object.fromEntries(changes.map(([what]) => [what, 2])) });
  });

  it("keeps the newest results for the next run, up to a limit", () => {
    const temp = tempDir({}, OUTSIDE);
    const code = `const { Kept } = await import(new URL("kept.js", ${JSON.stringify(pathToFileURL(CLI))}));
for (const name of ["first", "second", "third"]) {
  new Kept("numbers", 250).set(name, new Uint8Array(100));
  await new Promise((done) => setTimeout(done, 50));
}
const kept = new Kept("numbers", 250);
console.log(["first", "second", "third"].filter((name) => kept.get(name)?.length === 100).join());`;
    const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp };
    const kept = execFileSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8" });
    expect(kept.trim()).toBe("second,third");
  });

  it("finds a component under its old name, and says when much of the content is gone", async () => {
    // Git tells by what stayed the same that a file was moved.
    const same = Array.from({ length: 20 }, (_, i) => `export const width${i} = ${i};\n`).join("");
    const list = (count: number, wait = 0) =>
      `() {\n  for (const end = performance.now() + ${wait}; performance.now() < end; );\n  return <ul>{Array.from({ length: ${count} }, (_, i) => <li key={i}>{i}</li>)}</ul>;\n}\n`;
    const menu = (count: number) => `import { useState } from "react";
export default function Menu() {
  const [isOpen, open] = useState(false);
  return <div><button onClick={() => open(true)}>Open</button>{isOpen && Array.from({ length: ${count} }, (_, i) => <p key={i}>{i}</p>)}</div>;
}
`;
    const root = commitAll(
      tempDir({
        ...react(),
        "Card.tsx": `export const CARD_WIDTH = 4;\nfunction Card() {\n  return <p>{CARD_WIDTH}</p>;\n}\nexport { Card };\n`,
        "Old.tsx": `${same}export function Old${list(40)}`,
        "Menu.tsx": menu(40),
      }),
    );
    git(root, "mv", "Old.tsx", "Fresh.tsx");
    write(root, { "Fresh.tsx": `${same}export function Fresh${list(25, 20)}`, "Menu.tsx": menu(8) });
    write(root, { "Card.tsx": "export function Card() {\n  return <p>{4}</p>;\n}\n" });
    const { reports, output } = await measure(root, "Fresh.tsx", "Menu.tsx", "Card.tsx", "--vs", "HEAD");
    expect(
      reports.map((report) => [report.verdict, report.metrics[0]!.change, ...shown(report).slice(1)]),
      output,
    ).toEqual([
      ["fail", "slower", "After mount, 26 DOM nodes in place of 41. If that was not the aim, something is missing."],
      [
        "pass",
        "same",
        'After click "Open", 10 DOM nodes in place of 42. If that was not the aim, something is missing.',
      ],
      // It had this name all along, next to a constant.
      ["pass", "same"],
    ]);
  });

  it("measures only one of two versions that build to the same code", async () => {
    const card = (comment: string, type: string) => `import { useEffect, useState } from "react";
${comment}export default function Card({ size }: { size?: ${type} }) {
  const [isOver, enter] = useState(false);
  useEffect(() => addEventListener("resize", () => {}), []);
  return <div><p onClick={() => { throw new Error("known"); }}>{String(!size)}</p><b onMouseEnter={() => enter(!isOver)}>{String(isOver)}</b></div>;
}
`;
    const part = (comment: string) =>
      `<script setup>\n${comment}const text = "Card";\n</script>\n<template><p>{{ text }}</p></template>\n<style scoped>p { color: red }</style>\n`;
    const { of, output } = await compare(
      { "Card.tsx": card("", "number"), "Text.tsx": "export default () => <p>a</p>;\n" },
      { "Card.tsx": card("/**\n * Shows a size.\n */\n", "string"), "Text.tsx": "export default () => <p>b</p>;\n" },
    );
    const root = commitAll(tempDir({ ...VUE, "Part.vue": part("") }));
    write(root, { "Part.vue": part("// Said twice.\n") });
    const { reports } = await measure(root, "Part.vue", "--vs", "HEAD");
    const SAME = "Both versions build to the same code, so only one was measured.";
    for (const { verdict, notes, metrics } of [of("Card.tsx"), reports[0]!]) {
      expect([verdict, onEveryMachine(notes)], output).toEqual(["pass", [SAME]]);
      expect(metrics.map(({ change, before }) => [change, before])).toEqual(
        metrics.map(({ total }) => ["same", total]),
      );
    }
    // What throws or leaks did so before, too.
    expect(of("Card.tsx").findings.map(({ id, status }) => `${status} ${id}`)).toEqual(["remaining leak"]);
    expect(of("Text.tsx").notes, output).not.toContain(SAME);
  });

  it("measures what a branch changed with --vs main, with only the budgets that are set", async () => {
    const slow =
      "export default function Slow() {\n  const end = performance.now() + 40;\n  while (performance.now() < end);\n  return <p>slow</p>;\n}\n";
    const start = `import { useState } from "react";\nexport default function Start() {\n  const [label] = useState(() => {\n    const end = performance.now() + 70;\n    while (performance.now() < end);\n    return "started";\n  });\n  return <p>{label}</p>;\n}\n`;
    const root = commitAll(
      tempDir({ ...react(), "Slow.tsx": slow, "Start.tsx": start, "theme.css": "p { color: red }" }),
    );
    git(root, "checkout", "-qb", "feature");
    write(root, { "Slow.tsx": `// Still the same.\n${slow}`, "Start.tsx": `// Still the same.\n${start}` });
    git(root, "commit", "-qam", "comments");
    rmSync(path.join(root, "theme.css"));
    const { code, reports, output } = await measure(root, "--vs", "main", "--budget", "update=5");
    const failing = reports.map(({ file, verdict, metrics }) => [
      file,
      verdict,
      ...metrics.flatMap(({ fails, name }) => (fails ? name : [])),
    ]);
    // Both mounts are far over the default budget, which does not count next to --vs.
    expect(failing, output).toEqual([
      ["Slow.tsx", "fail", "update"],
      ["Start.tsx", "pass"],
    ]);
    // Its cause is named, so nobody is sent to measure again.
    expect(reports[1]!.notes).toContain("Not slower, but still over budget.");
    expect(reports[1]!.findings.map(({ status }) => status)).toContain("remaining");
    expect(code, output).toBe(1);
  });

  it("measures the 5 nearest users of changed code, and fails for what the change breaks, not for what was broken", async () => {
    const user = `import { label } from "./label";\nexport default () => <p>{label()}</p>;\n`;
    const blob = "x".repeat(310_000);
    const root = commitAll(
      tempDir({
        ...react({ heavy: "*" }),
        ...installed(
          "heavy",
          `export const blob = ["${blob}"];\nconst end = performance.now() + 60;\nwhile (performance.now() < end);\n`,
        ),
        "label.ts": `export const label = (): string => "a";\n`,
        ...Object.fromEntries([1, 2, 3, 4].map((number) => [`User${number}.tsx`, user])),
        "Broken.tsx": user.replace("<p>{label()}</p>", '{ throw new Error("no function" + label.name); }'),
        "far/Last.tsx": `import User from "../User1";\nexport default () => <User />;\n`,
        "Card.tsx": "export default function Card() {\n  return <h2>Card</h2>;\n}\n",
      }),
    );
    write(root, { "label.ts": `export const label = (): string => (document.title === "x" ? "b" : "a");\n` });
    // However slow the machine is: after a minute no further user would be started.
    const slowClock = preload("const now = performance.now.bind(performance); performance.now = () => now() / 20;");
    const { code, stdout, output } = await run(root, [], slowClock);
    expect(stdout, output).toContain("note: Measured because it uses code that changed.");
    expect(stdout, output).toContain("4 components compared with the last commit: 0 fail, 0 error, 4 pass; 2 skipped");
    expect(stdout, output).toMatch(/SKIP {2}far\/Last\.tsx {2}Uses code that changed\. Only the 5 nearest/);
    expect(stdout, output).toMatch(/SKIP {2}Broken\.tsx {2}Fails without the change too: "no functionlabel"/);
    // None of the changed files is a component.
    expect(code, output).toBe(0);
    git(root, "commit", "-qam", "label");

    write(root, {
      "Card.tsx": `import { blob } from "heavy";\n\nexport default function Card() {\n  return <h2 title={blob[0]!.slice(0, 1)}>Card</h2>;\n}\n`,
      "User1.tsx": user.replace("{label()}", '{((): string => { throw new Error("no label"); })()}'),
    });
    const changed = reportsOf(await run(root, ["--json"], slowClock));
    const said = byName(changed.reports).map(({ file, verdict, error }) => [file, verdict, error?.message]);
    expect(said, changed.output).toEqual([
      ["Card.tsx", "fail", undefined],
      ["far/Last.tsx", "error", '"no label"'],
      ["User1.tsx", "error", '"no label"'],
    ]);
    // Nothing got slower: what the change added fails on its own.
    const card = changed.reports.find(({ file }) => file === "Card.tsx")!;
    expect(card.metrics.filter(({ fails }) => fails)).toEqual([]);
    expect(causes(card)).toEqual(["heavy-import Card.tsx:1"]);
    expect(changed.code).toBe(1);
  });
});
