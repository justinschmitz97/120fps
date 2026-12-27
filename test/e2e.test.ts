import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Report } from "../src/types.js";
import { causes, lineOf, measure, reasons, tempDir, VUE_SCRATCH, write } from "./files.js";
import { commitAll, git } from "./git.js";

const REACT = path.join(import.meta.dirname, "fixtures/react");
const VUE = path.join(import.meta.dirname, "fixtures/vue");
const effect = (work: string) => `import { useEffect } from "react";
export default function Example() {
  useEffect(() => void setTimeout(() => { ${work} }), []);
  return <p>Example</p>;
}
`;

describe.concurrent("the command line", { timeout: 600_000 }, () => {
  it.each([
    // The worst first, whatever the order of the files.
    ["a file without a component that was named", ["Greeting.tsx", "format.tsx"], ["skip", "pass"]],
    ["a named folder in which everything is skipped", ["../../git.ts"], ["skip"]],
  ])("does not pass %s", async (_, files, verdicts) => {
    const { code, reports, output } = await measure(REACT, ...files);
    expect(
      reports.map(({ verdict }) => verdict),
      output,
    ).toEqual(verdicts);
    expect(code, output).toBe(2);
  });

  it.each([
    ["a misspelled file", ["src/Greting.tsx"], "src/Greting.tsx", "Did you mean Greeting.tsx?"],
    ["a misspelled option", ["Greeting.tsx", "--bugdet", "mount=9"], "", "Did you mean --budget?"],
  ])("corrects %s", async (_, args, file, fix) => {
    const { code, reports, output } = await measure(REACT, ...args);
    expect(reports, output).toMatchObject([{ verdict: "error", file, metrics: [], error: { kind: "usage", fix } }]);
    expect(code, output).toBe(2);
  });

  it.each([
    ["a slow function called while rendering", REACT, "Invoice.tsx", "hot-function", "while ("],
    ["unmemoized rows", REACT, "Rows.tsx", "wasted-renders", "function Row("],
    ["an effect without cleanup", REACT, "Resize.tsx", "leak", "addEventListener("],
    ["a slow search that starts after typing", REACT, "Search.tsx", "hot-function", "Math.sqrt"],
    ["an endless loop in a click handler", REACT, "Freeze.tsx", "hang", "for (;;)"],
    ["an update that never ends", REACT, "Retry.tsx", "hang", "for (;;)"],
    ["work that goes on while nobody touches it", REACT, "Ticker.tsx", "idle-work", "setInterval("],
    ["an exception in one of several controls", REACT, "Toolbar.tsx", "error", "throw new"],
    ["a slow computed in Vue", VUE, "Total.vue", "hot-function", "while ("],
    ["a slow <script setup> in Vue", VUE, "Setup.vue", "hot-function", "while ("],
    ["a slow click on a plain element in Vue", VUE, "Picker.vue", "hot-function", "while ("],
    ["a slow drop after dragging", REACT, "Board.tsx", "hot-function", "Math.sqrt"],
    ["more than 50,000 DOM nodes", REACT, "Huge.tsx", "large-dom", ""],
  ])("fails %s and points at its line", async (_, cwd, file, id, text) => {
    const { code, reports, output } = await measure(cwd, file);
    expect(reports[0]!.verdict, output).toBe("fail");
    expect(causes(reports[0]!), output).toContain(`${id} ${file}:${lineOf(path.join(cwd, file), text)}`);
    expect(code, output).toBe(1);
  });

  it("does not blame the project's <Teleport> for what some other one shows", async () => {
    const tables = `import { Teleport, h } from "vue";
export const Table = () => h(Teleport, { to: "body" }, Array.from({ length: 700 }, (_, i) => h("p", { key: i }, Array.from({ length: 9 }, () => h("b", i)))));
`;
    const root = tempDir(
      {
        "package.json": manifest({ vue: "*", tables: "*" }),
        ...installed("tables", tables),
        "Page.vue": `<script setup>
import * as tables from "tables";
</script>
<template>
  <Teleport to="body"><p>Menu</p></Teleport>
  <component :is="tables.Table" />
</template>
`,
      },
      VUE_SCRATCH,
    );
    const { reports, output } = await measure(root, "Page.vue");
    expect(causes(reports[0]!), output).toEqual(["large-dom null"]);
  });

  it("does not ask for a cleanup that only a package could do", async () => {
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "node_modules/bus/package.json": '{ "name": "bus", "type": "module", "exports": "./index.js" }',
      "node_modules/bus/index.js": 'export const join = () => window.addEventListener("resize", () => {});\n',
      "Chat.tsx":
        'import { useEffect } from "react";\nimport { join } from "bus";\nexport default function Chat() {\n  useEffect(() => join(), []);\n  return <p>Chat</p>;\n}\n',
    });
    const { reports } = await measure(root, "Chat.tsx");
    expect(reports[0]!.findings).toMatchObject([
      { id: "leak", at: { file: "Chat.tsx", line: 4 }, fix: expect.stringContaining("update that package") },
    ]);
  });

  describe("the one of several that costs the time", () => {
    const BURN = "let sum = 0;\n  for (let i = 0; i < 400_000; i++) sum += Math.sqrt((i * sum) % 7);\n";
    const packages = {
      "package.json":
        '{ "dependencies": { "react": "*", "loop": "*", "tick": "*", "chart": "*", "map": "*", "starved": "*" } }',
      "node_modules/loop/package.json": '{ "name": "loop", "type": "module", "exports": "./index.js" }',
      "node_modules/loop/index.js": `export function start(box) {
  let id;
  const next = () => {
  ${BURN}  box.title = sum;
    id = requestAnimationFrame(next);
  };
  next();
  return () => cancelAnimationFrame(id);
}
`,
      /** About three frames per second. */
      "node_modules/starved/index.js":
        "const { requestAnimationFrame: draw, setTimeout: wait } = window;\nwindow.requestAnimationFrame = (callback) => draw(() => wait(() => draw(callback), 300));\n",
      "node_modules/tick/package.json": '{ "name": "tick", "type": "module", "exports": "./index.js" }',
      "node_modules/tick/index.js":
        "export const tasks = new Set();\nconst next = () => {\n  for (const task of tasks) task();\n  requestAnimationFrame(next);\n};\nnext();\n",
      ...Object.fromEntries(
        ["chart", "map"].flatMap((name) => [
          [`node_modules/${name}/package.json`, `{ "name": "${name}", "type": "module", "exports": "./index.js" }`],
          [
            `node_modules/${name}/index.js`,
            `import { createElement } from "react";\nexport function ${name === "map" ? "Atlas" : "Chart"}() {\n  ${BURN}  return createElement("i", null, sum);\n}\n`,
          ],
        ]),
      ),
    };
    const list = (tag: string) => `Array.from({ length: 1500 }, (_, i) => <${tag} key={i} n={i} />)`;

    it.each([
      [
        "a loop of a package next to a clock",
        `import { useEffect, useRef, useState } from "react";
import { start } from "loop";
export default function Example() {
  const box = useRef(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);
  useEffect(() => start(box.current), []);
  return <p ref={box}>{now}</p>;
}
`,
        ["idle-work start(box"],
        ["idle-work setNow(", "wasted-renders function Example"],
      ],
      [
        "a loop on a machine that draws few frames",
        `import "starved";
import { useEffect, useState } from "react";
export default function Example() {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const next = () => {
      setNow(Date.now());
      requestAnimationFrame(next);
    };
    next();
  }, []);
  return <p>{now}</p>;
}
`,
        ["idle-work requestAnimationFrame(next)"],
        [],
      ],
      [
        "no clock on a machine that draws few frames",
        `import "starved";
import { useEffect, useState } from "react";
export default function Example() {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);
  return <p>{now}</p>;
}
`,
        [],
        ["idle-work setInterval("],
      ],
      [
        "a function that the only loop of a package calls",
        `import { useEffect, useRef } from "react";
import { tasks } from "tick";
export default function Example() {
  const box = useRef(null);
  useEffect(() => {
    const turn = () => {
  ${BURN}      box.current.title = sum;
    };
    tasks.add(turn);
    return () => void tasks.delete(turn);
  }, []);
  return <p ref={box}>Turn</p>;
}
`,
        ["idle-work const turn"],
        ["leak tasks.add"],
      ],
      [
        "a request that starts itself again next to a number that counts up",
        `import { useEffect, useState } from "react";
export default function Example() {
  const [shown, show] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const count = (now) => {
      show(Math.min(1, (now - start) / 3000));
      if (now - start < 3000) requestAnimationFrame(count);
    };
    requestAnimationFrame(count);
  }, []);
  useEffect(() => {
    const ask = () => void setTimeout(ask, 200);
    ask();
  }, []);
  return <p>{shown}</p>;
}
`,
        ["leak const ask"],
        ["leak     requestAnimationFrame(count", "idle-work     requestAnimationFrame(count"],
      ],
      [
        "a loop next to many timers that ran once",
        `import { useEffect, useRef, useState } from "react";
import { start } from "loop";
function Card({ n }) {
  const [text, setText] = useState("");
  useEffect(() => void setTimeout(() => setText(n), 20), []);
  return <li>{text}</li>;
}
export default function Example() {
  const box = useRef(null);
  useEffect(() => start(box.current), []);
  return <ul ref={box}>{${list("Card")}}</ul>;
}
`,
        ["idle-work start(box"],
        ["idle-work setText("],
      ],
      [
        "each of two classes, which render again for nothing",
        `import { Component } from "react";
class Prices extends Component {
  render() {
  ${BURN}    return <p>{sum}</p>;
  }
}
class Stock extends Component {
  render() {
  ${BURN.replaceAll("sum", "left")}    return <p>{left}</p>;
  }
}
export default function Example() {
  return <div><Prices /><Stock /></div>;
}
`,
        [
          "wasted-renders class Prices",
          "wasted-renders class Stock",
          "hot-function (i * sum)",
          "hot-function (i * left)",
        ],
        [],
      ],
      [
        "each of two components with the same code",
        `import { memo } from "react";
const Cheap = ({ n }) => <b>{n}</b>;
const Row = ({ n }) => {
  ${BURN}  return <b>{sum + n}</b>;
};
const Cell = memo(({ n }) => {
  ${BURN}  return <b>{sum + n}</b>;
});
const Side = ({ n }) => {
  ${BURN}  return <b>{sum + n}</b>;
};
export default function Example() {
  return <div><Cheap n={0} /><Row n={1} /><Cell n={2} /><Side n={3} /></div>;
}
`,
        ["wasted-renders const Row", "wasted-renders const Side"],
        [],
      ],
      [
        "two packages next to a component of the project",
        `import { Chart } from "chart";
import { Atlas } from "map";
function Side() {
  return <nav>{Array.from({ length: 3 }, (_, i) => <a key={i}><b>{i}</b></a>)}</nav>;
}
export default function Example() {
  return (
    <main>
      <Side />
      <Chart />
      <Atlas />
    </main>
  );
}
`,
        ["hot-function <Chart />", "hot-function <Atlas />"],
        ["hot-function <Side />", "wasted-renders function Side"],
      ],
      [
        "rows that are changed in place",
        `import { useState } from "react";
const rows = Array.from({ length: 700 }, (_, id) => ({ id, isDone: false }));
function Row({ row }) {
  return <li><b>{row.isDone ? "done" : "open"}</b><i>{row.id}</i></li>;
}
export default function Example() {
  const [, draw] = useState(0);
  const finish = () => {
    for (const row of rows) row.isDone = !row.isDone;
    draw((n) => n + 1);
  };
  return <div><button onClick={finish}>Finish</button><ul>{rows.map((row) => <Row key={row.id} row={row} />)}</ul></div>;
}
`,
        ["large-dom <Row key"],
        ["wasted-renders function Row"],
      ],
      [
        "one of two tabs that the same function made",
        `import { useState } from "react";
function withFrame(Inner) {
  return function Framed() {
    return <section><Inner /></section>;
  };
}
const Prices = withFrame(() => <ul>{Array.from({ length: 900 }, (_, i) => <li key={i}>{i}</li>)}</ul>);
const Stock = withFrame(() => <ol>{Array.from({ length: 900 }, (_, i) => <li key={i}>{i}</li>)}</ol>);
export default function Example() {
  const [tab, setTab] = useState(0);
  return <div><button onClick={() => setTab(1 - tab)}>Switch</button>{tab ? <Stock /> : <Prices />}</div>;
}
`,
        [],
        ["remount function Framed"],
      ],
      [
        "a wrapper that is made while rendering",
        `function withFrame(Inner) {
  return function Framed({ n }) {
    return <li><Inner n={n} /></li>;
  };
}
const Cell = ({ n }) => <b>{n}</b>;
export default function Example() {
  const Row = withFrame(Cell);
  return <ul>{${list("Row")}}</ul>;
}
`,
        ["remount function Framed"],
        [],
      ],
    ])("is named: %s", async (_, source, expected, wrong) => {
      const root = tempDir({ ...packages, "Example.tsx": source });
      const { reports } = await measure(root, "Example.tsx", "--budget", "mount=1,interaction=1");
      const at = (cause: string) => {
        const [, id, text] = /^(\S+) (.*)/.exec(cause)!;
        return `${id} Example.tsx:${lineOf(path.join(root, "Example.tsx"), text!)}`;
      };
      expect(causes(reports[0]!), reasons(reports[0]!)).toEqual(expect.arrayContaining(expected.map(at)));
      for (const cause of wrong) expect(causes(reports[0]!)).not.toContain(at(cause));
    });
  });

  describe("in Vue", () => {
    const DATA = `export const makeRows = (count: number) => {
  let sum = 0;
  for (let i = 0; i < count; i++) sum += Math.sqrt((i * sum) % 7);
  return [sum];
};`;
    const ROW = `<script setup>
defineProps(["row", "activeId"]);
</script>
<template><li :class="{ active: row.id === activeId }"><b>{{ row.name }}</b> <i>{{ row.id }}</i></li></template>
`;
    const ROWS = "Array.from({ length: 9000 }, (_, id) => ({ id, name: `row ${id}`, at: { x: id } }))";
    it.each([
      [
        "a watcher that reads everything below",
        `<script setup>
import { reactive, ref, watch } from "vue";
const state = reactive({ open: [], rows: ${ROWS} });
const count = ref(0);
watch(state, () => count.value++, { deep: true });
</script>
<template><button @click="state.open.push(1)">Open {{ count }}</button></template>
`,
        { id: "hot-function", title: "The deep watcher in Example.vue is slow" },
        "watch(state",
      ],
      [
        "a frame loop that outlives its component",
        `<script setup>
import { onMounted, ref } from "vue";
const box = ref();
function spin(time) {
  box.value?.setAttribute("title", String(time));
  requestAnimationFrame(spin);
}
onMounted(() => {
  requestAnimationFrame(spin);
});
</script>
<template><p ref="box">Spin</p></template>
`,
        {
          id: "leak",
          title: "Every mount leaves a requestAnimationFrame loop behind",
          fix: "In onUnmounted, call cancelAnimationFrame() or clearTimeout() with the latest id.",
        },
        "  requestAnimationFrame(spin);\n});",
      ],
      [
        "what a setup calls once",
        `<script setup lang="ts">
import { onMounted, ref } from "vue";
import { makeRows } from "./data";
onMounted(() => document.title);
const rows = ref(makeRows(3_000_000));
</script>
<template><p>{{ rows.length }}</p></template>
`,
        {
          id: "hot-function",
          fix: expect.stringMatching(/^It runs before the component shows/),
          at: { file: "data.ts" },
        },
        "",
      ],
      [
        "the longer one of two lists with the same tag",
        `<script setup>
const groups = Array.from({ length: 20 }, (_, i) => i);
const rows = ${ROWS};
</script>
<template>
  <div>
    <button v-for="group in groups" :key="group" :aria-pressed="group === 1">{{ group }}</button>
    <button v-for="row in rows" :key="row.id" class="row" :title="row.name">{{ row.id }}</button>
  </div>
</template>
`,
        { id: "large-dom" },
        '<button v-for="row in',
      ],
      [
        "a prop that is new for all rows and shows in two",
        `<script setup>
import { ref } from "vue";
import Row from "./Row.vue";
const activeId = ref(1);
const rows = ${ROWS}.slice(0, 1500);
</script>
<template>
  <ul>
    <button @click="activeId++">Next</button>
    <Row
      v-for="row in rows"
      :key="row.id"
      :row="row"
      :active-id="activeId"
    />
  </ul>
</template>
`,
        { id: "wasted-renders", fix: expect.stringContaining(':active="row.id === activeId"') },
        ":active-id",
      ],
      [
        "rows that are built anew because of their key",
        `<script setup>
import { ref } from "vue";
const votes = ref(0);
const rows = ${ROWS}.slice(0, 600);
</script>
<template>
  <ul>
    <button @click="votes++">Vote {{ votes }}</button>
    <li v-for="row in rows" :key="row.id + Math.random()"><b>{{ row.name }}</b></li>
  </ul>
</template>
`,
        { id: "remount", metric: 'click "Vote 0"' },
        "<li v-for",
      ],
    ])("names %s", async (_, source, expected, text) => {
      const root = tempDir({
        "package.json": '{ "dependencies": { "vue": "*" } }',
        "Example.vue": source,
        "Row.vue": ROW,
        "data.ts": DATA,
      });
      const { reports } = await measure(root, "Example.vue");
      const line = source.slice(0, source.indexOf(text)).split("\n").length;
      const [first] = reports[0]!.findings.filter(({ id }) => id === expected.id);
      expect(first, reasons(reports[0]!)).toMatchObject({ at: { file: "Example.vue", line }, ...expected });
    });
  });

  it("does not blame a deep watcher of the project for the one of a package", async () => {
    const root = tempDir({
      "package.json": '{ "dependencies": { "vue": "*", "store": "*" } }',
      "node_modules/store/package.json": '{ "name": "store", "type": "module", "exports": "./index.js" }',
      "node_modules/store/index.js":
        'import { ref, watch } from "vue";\nexport function useStore(first, deep) {\n  const data = ref(first);\n  watch(data, () => {}, { deep });\n  return data;\n}\n',
      "Example.vue": `<script setup>
import { reactive, watch } from "vue";
import { useStore } from "store";
const filter = reactive({ text: "" });
watch(filter, () => {}, { deep: true });
const rows = useStore(Array.from({ length: 9000 }, (_, id) => ({ id, at: { x: id } })), true);
</script>
<template><button @click="rows.push({})">Add {{ rows.length }}</button></template>
`,
    });
    const { reports } = await measure(root, "Example.vue");
    expect(reports[0]!.findings, reasons(reports[0]!)).toEqual([]);
    expect(reports[0]!.notes).toContainEqual(expect.stringMatching(/^No single cause for/));
  });

  it("does not look for a script behind an animation in CSS", async () => {
    const css =
      "@keyframes grow { from { width: 9px } to { width: 900px } } b { display: block; animation: grow 1s infinite }";
    const bars = "Array.from({ length: 1500 }, (_, i) => <b key={i}>{i}</b>)";
    const root = tempDir({
      "package.json": '{ "dependencies": { "react": "*" } }',
      "Bars.jsx": `export default () => <div><style>{"${css}"}</style>{${bars}}</div>;\n`,
    });
    const { reports } = await measure(root, "Bars.jsx");
    const idle = reports[0]!.findings.find(({ id }) => id === "idle-work");
    expect(idle, reasons(reports[0]!)).toMatchObject({ fix: expect.stringMatching(/^No JavaScript runs/) });
  });

  it("lets an animation pass that costs little, and says so", async () => {
    const root = tempDir({
      "package.json": manifest({ react: "*" }),
      "Spinner.jsx": `import { useEffect, useRef } from "react";
export default function Spinner() {
  const box = useRef(null);
  useEffect(() => {
    let id = 0;
    const turn = (time) => {
      box.current.style.rotate = \`\${time}deg\`;
      id = requestAnimationFrame(turn);
    };
    turn(0);
    return () => cancelAnimationFrame(id);
  }, []);
  return <p ref={box}>Wait</p>;
}
`,
    });
    const { reports, output } = await measure(root, "Spinner.jsx");
    expect(reports[0]!.verdict, output).toBe("pass");
    expect(reports[0]!.findings).toMatchObject([
      { id: "idle-work", at: { line: 8 }, fix: expect.stringMatching(/^It costs little/) },
    ]);
  });

  const NO_CHANGE = "nothing in the document changed, so there is nothing to time";
  const listed = ({ untried }: Report) => untried.map(({ control, reason }) => `${control}: ${reason}`);

  it("uses fields and keys like a person and names what it leaves out", async () => {
    const { reports } = await measure(REACT, "Controls.tsx");
    const { metrics, given } = reports[0]!;
    expect(metrics.slice(2).map(({ name }) => name)).toEqual([
      'type "Filter"',
      'click "Open"',
      'click "Row"',
      'press ArrowUp in "Day"',
      'press Enter in "Filter"',
      'press Escape in "Filter"',
    ]);
    expect(listed(reports[0]!)).toEqual([
      'click "Dead": nothing listens to it',
      'click "Row": the same in another row (8 alike)',
      "keyboard shortcuts: which keys they use is not known",
      'click "Covered": div covers it',
      `drag "Card": ${NO_CHANGE}`,
    ]);
    expect(given).toEqual({ title: "Title" });
    const budgets = new Set(metrics.map(({ kind, budget }) => `${kind} ${budget}`));
    expect([...budgets]).toEqual(["mount 50", "update 8", "interaction 100"]);
  });

  it("tries the main button first and look-alikes last, and times nothing that has no effect", async () => {
    const { reports } = await measure(REACT, "Form.tsx");
    expect(reports[0]!.metrics.slice(2).map(({ name }) => name)).toEqual([
      'click "Create account"',
      'type "Mail"',
      'click "Close"',
      'drag "Card"',
      'press Enter in "Mail"',
      'type "Name"',
      'type "City"',
    ]);
    expect(listed(reports[0]!)).toEqual([
      'press Enter in "Name": beyond the first 8',
      'press Enter in "City": beyond the first 8',
      'click "Delete": disabled',
      'click "Help": nothing listens to it',
      `click "Noop": ${NO_CHANGE}`,
    ]);
  });

  it("presses arrows on a combobox, scrolls what is clicked too, and names a list by its code", async () => {
    const { reports } = await measure(REACT, "Picker.tsx");
    const line = lineOf(path.join(REACT, "Picker.tsx"), 'role="listbox"');
    expect(reports[0]!.metrics.slice(2).map(({ name }) => name)).toEqual([
      'type "Country"',
      'click "History"',
      'press ArrowDown in "Country"',
      `press ArrowDown in <listbox> (Picker.tsx:${line})`,
      'press Enter in "Country"',
      'press Escape in "Country"',
      `press Escape in <listbox> (Picker.tsx:${line})`,
      "scroll <div>",
    ]);
  });

  it("opens a select that is a read-only field, also when only the box around it is visible", async () => {
    const { reports } = await measure(REACT, "Selects.tsx");
    expect(reports[0]!.metrics.slice(2).map(({ name }) => name)).toEqual(['click "Assignee"', 'click "Reviewer"']);
  });

  it("measures 8 controls and what a click reveals, and names the rest", async () => {
    const { reports } = await measure(REACT, "Menu.tsx");
    const { metrics } = reports[0]!;
    const first = ["File", "Edit", "View", "Insert", "Format", "Tools", "Window", "Help"];
    expect(metrics.slice(2).map(({ name }) => name)).toEqual([
      ...first.map((name) => `click "${name}"`),
      'click "File" → click "Delete"',
    ]);
    expect(listed(reports[0]!)).toEqual(['click "Close": beyond the first 8']);
  });

  it("finds each control again and says why it leaves one out", async () => {
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "app/layout.tsx": `import { theme } from "../theme";\nexport default () => <html lang={theme} />;\n`,
      "theme.ts": `export const theme = "dark";\nthrow new Error("THEME is missing");\n`,
      "Search.tsx": `import { useState } from "react";
const Field = ({ name, from, hits }: { name: string; from: number; hits: string[] }) => {
  const [text, setText] = useState("");
  const [picked, pick] = useState("");
  const found = text.length < from ? [] : hits.filter((hit) => hit.toLowerCase().includes(text));
  return (
    <div>
      <input aria-label={name} onChange={(event) => setText(event.target.value.toLowerCase())} />
      <p>{picked}</p>
      <section>{found.map((hit) => <button key={hit} onClick={() => pick(hit)}>{hit}</button>)}</section>
    </div>
  );
};
export default () => (
  <>
    <Field name="City" from={1} hits={["Paris", "Oslo", "Accra"]} />
    <Field name="Name" from={3} hits={["Hannah", "Bob"]} />
  </>
);
`,
      "Signup.tsx": `import { useState } from "react";
export default function Signup() {
  const [log, setLog] = useState("");
  const send = (event: React.FormEvent) => (event.preventDefault(), setLog("sent"));
  return (
    <>
      <form onSubmit={send}>
        <label><input type="checkbox" required /> Terms</label>
        <label><input type="radio" name="plan" required /> Free</label>
        <label>Country <select required><option value="">Choose</option><option>DE</option></select></label>
        <input aria-label="Seats" type="number" min={18} max={19} />
        <input aria-label="Code" pattern="[0-9]{5}" required />
        <button>Buy</button>
      </form>
      <form onSubmit={send}>
        <input aria-label="Coupon" pattern="AB-[0-9]{2}" required />
        <button>Redeem</button>
      </form>
      {log && <p>Thanks</p>}
    </>
  );
}
`,
      "Shadow.tsx": `import { useState } from "react";
export default function Shadow() {
  const [clicks, setClicks] = useState(0);
  const draw = (host: HTMLElement | null) => {
    if (host) (host.shadowRoot ?? host.attachShadow({ mode: "open" })).innerHTML = String(clicks);
  };
  return <div><span ref={draw} /><button onClick={() => setClicks(clicks + 1)}>Go</button></div>;
}
`,
      "Texts.tsx": `import { useState } from "react";
let mounts = 0;
export default function Texts() {
  const [order] = useState(Math.random);
  const [name] = useState(() => "x".repeat(40 + mounts++));
  const [log, setLog] = useState("");
  return (
    <div>
      <button onClick={() => setLog("order")}>Order {order}</button>
      <button onClick={() => setLog("name")}>{name}</button>
      <button id={\`radix-:r\${"abcdefgh"[mounts % 8]}:\`} onClick={() => setLog("icon")}><svg width="9" height="9" /></button>
      {log}
    </div>
  );
}
`,
      "Wizard.tsx": `import { useState } from "react";
export default function Wizard() {
  const [step, setStep] = useState(1);
  const finish = () => setStep(3);
  return (
    <div>
      <h2>Step {step}</h2>
      {step === 1 ? <button onClick={() => setStep(2)}>Next</button> : <button onClick={finish}>Finish</button>}
    </div>
  );
}
`,
    });
    const { reports } = await measure(root, ".");
    const byFile = reports.toSorted((a, b) => a.file.localeCompare(b.file));
    const names = byFile.map(({ file, metrics }) => [file, ...metrics.slice(2).map(({ name }) => name)]);
    const stable = (texts: string[]) => texts.map((text) => text.replaceAll(/0\.\d+|xx+/g, "…"));
    expect(names.map(stable)).toEqual([
      ["app/layout.tsx"],
      [
        "Search.tsx",
        'type "City"',
        'type "Name"',
        'type "City" → click "Paris"',
        'type "Name" → click "Hannah"',
        'type "City" → click "Accra"',
      ],
      ["Shadow.tsx", 'click "Go"'],
      [
        "Signup.tsx",
        'click "Buy"',
        'type "Seats"',
        'type "Code"',
        'click "Terms"',
        'click "Free"',
        'choose in "Country"',
        'press Enter in "Seats"',
      ],
      ["Texts.tsx", 'click "Order …"', "click <button> (Texts.tsx:11)"],
      ["Wizard.tsx", 'click "Next"', 'click "Next" → click "Finish"'],
    ]);
    const isHere = (text: string) => !text.includes("beyond the first 8");
    const CHANGES = "its text, its place or whether it is disabled changes with each page load";
    expect(stable(byFile.flatMap(listed).filter(isHere))).toEqual([
      'click "Redeem": no made-up value fits "Coupon", so the form is not sent',
      `click "……": ${CHANGES}`,
      `click "Order …" → click "……": ${CHANGES}`,
      `click <button> (Texts.tsx:11) → click "……": ${CHANGES}`,
    ]);
    expect(byFile[1]!.notes).toContain(
      "Measured without what app/layout.tsx writes on <html> and <body>, since that does not run in a browser.",
    );
  });

  it("tries one day of a calendar, what opens a menu, and what is in the menu, before more of the same", async () => {
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "Calendar.tsx": `import { useState } from "react";
export default function Calendar() {
  const [month, setMonth] = useState("December");
  const [isOpen, open] = useState(false);
  const [picked, pick] = useState("");
  const week = (from: number) => (
    <div>
      {Array.from({ length: 7 }, (_, day) => <button key={day} onClick={() => pick(\`\${from + day}\`)}>Day {from + day}</button>)}
    </div>
  );
  return (
    <div>
      <button onClick={() => setMonth("November")}>Previous</button>
      <h2><button onClick={() => pick(month)}>{month}</button></h2>
      {week(1)}
      {week(8)}
      <footer><button aria-haspopup="menu" onClick={() => open(true)}>View</button></footer>
      {isOpen && ["Year", "Week"].map((view) => <button key={view} onClick={() => pick(view)}>{view}</button>)}
      <p>{picked}</p>
    </div>
  );
}
`,
    });
    const { reports, output } = await measure(root, "Calendar.tsx");
    expect(
      reports[0]!.metrics.slice(2).map(({ name }) => name),
      output,
    ).toEqual([
      ...["View", "Previous", "December", "Day 1", "Day 2", "Day 3", "Day 4", "Day 5"].map((name) => `click "${name}"`),
      ...['"View" → click "Year"', '"View" → click "Week"', '"Previous" → click "November"'].map(
        (name) => `click ${name}`,
      ),
    ]);
  });

  it("does not count what an earlier control left on the page, and lets a lazy part load on the next page", async () => {
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "Mail.tsx": `import { useEffect, useState } from "react";
let mounts = 0;
const wait = () => {
  const end = performance.now() + 40;
  while (performance.now() < end);
};
const leave = () => document.body.append(document.createElement("p"));
function send() {
  leave();
  document.addEventListener("click", wait);
}
export default function Mail() {
  const [saved, save] = useState(0);
  const [isOpen, open] = useState(false);
  useEffect(() => void mounts++, []);
  const reply = () => {
    open(mounts > 4);
    mounts = 9;
  };
  return (
    <div>
      <button onClick={send}>Send</button>
      <button aria-haspopup="dialog" onClick={reply}>Reply</button>
      <button onClick={() => (leave(), save(saved + 1))}>Save {saved}</button>
      {isOpen && <a onClick={() => save(9)}>Discard</a>}
    </div>
  );
}
`,
    });
    const { reports, output } = await measure(root, "Mail.tsx");
    const times = reports[0]!.metrics.slice(2).map(({ name, total }) => [name, total > 30]);
    expect(times, output).toEqual([
      ['click "Reply"', false],
      ['click "Send"', true],
      ['click "Save 0"', false],
      ['click "Reply" → click "Discard"', false],
    ]);
  });

  it("takes the next row when the first is chosen already, and hovers last, in the old version too", async () => {
    const list = `import { useState } from "react";
import { Tip } from "tips";
export default function List() {
  const [chosen, choose] = useState("Ada");
  const [near, point] = useState("");
  const pointAt = (name: string) => {
    const end = performance.now() + 20;
    while (performance.now() < end);
    point(name);
  };
  return (
    <div>
      <ul>
        {["Ada", "Bob", "Cem"].map((name) => (
          <li key={name}>
            <button onClick={() => choose(name)} onMouseEnter={() => pointAt(name)}>{name}</button>
            <button onClick={() => choose(name)}>{name}</button>
            {chosen === name ? "chosen" : "free"}
          </li>
        ))}
      </ul>
      <section>{["D", "E", "F", "G", "H"].map((name) => <button key={name} onClick={() => choose(name)}>{name}</button>)}</section>
      <p>{chosen} {near}</p>
      <Tip />
    </div>
  );
}
`;
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "tips.d.ts": `declare module "tips" { export const Tip: () => JSX.Element }`,
      "node_modules/tips/package.json": `{ "name": "tips", "type": "module", "exports": "./index.js" }`,
      "node_modules/tips/index.js": `import { createElement } from "react";
export const Tip = () => createElement("i", { onMouseEnter: () => console.log("near") }, "Tip");
`,
      "List.tsx": list,
    });
    commitAll(root);
    write(root, { "List.tsx": `// Names\n${list}` });
    const { reports } = await measure(root, "List.tsx", "--vs", "HEAD");
    const { metrics } = reports[0]!;
    expect(metrics.slice(2).map(({ name }) => name)).toEqual([
      'click "Bob"',
      'click "D"',
      'click "Bob" (2)',
      ...["E", "F", "G", "H"].map((name) => `click "${name}"`),
      'hover "Ada"',
    ]);
    expect(metrics.filter(({ before }) => before === null)).toEqual([]);
    expect(metrics.at(-1)!.total).toBeGreaterThan(20);
    const again = "the same in another row (2 alike)";
    expect(listed(reports[0]!)).toEqual([
      'hover "Tip": only a library listens to it',
      `click "Ada": ${again}`,
      `hover "Bob": ${again}`,
    ]);
  });

  it("hovers once warm, where nothing lies on top", async () => {
    // Steps and not a time: the numbers are those of the reference device, whatever the clock says here.
    const hovered = (steps: string, cover: string) => `import { useState } from "react";
let hovers = 0;
export default function Chart() {
  const [count, setCount] = useState(0);
  const point = () => {
    let sum = 0;
    for (let step = 0; step < (${steps}); step++) sum += Math.sqrt(step);
    setCount(count + (sum < 0 ? 2 : 1));
  };
  return (
    <div style={{ position: "relative", width: 200, height: 200 }}>
      <div onMouseMove={point} style={{ height: 200 }}>Sales</div>
      <header style={{ position: "absolute", ${cover} }}>{count}</header>
    </div>
  );
}
`;
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "Center.tsx": hovered("5e7", "inset: 60"),
      "Cold.tsx": hovered("hovers++ ? 0 : 5e7", "inset: 60"),
      "Whole.tsx": hovered("5e7", "inset: 0"),
    });
    const { reports } = await measure(root, ".");
    const [center, cold, whole] = reports.toSorted((a, b) => a.file.localeCompare(b.file));
    const hoverOf = ({ metrics }: Report) => metrics.find(({ name }) => name === 'hover "Sales"')!;
    expect(hoverOf(center!).total, reasons(center!)).toBeGreaterThan(30);
    // The one warm round alone, so nothing it could differ from.
    expect(hoverOf(cold!).total, reasons(cold!)).toBeLessThan(30);
    expect(hoverOf(cold!).spread, reasons(cold!)).toBe(0);
    expect(listed(whole!)).toEqual(['hover "Sales": header covers it']);
  });

  it("takes different buttons in a row for different ones, and names the events that it never makes", async () => {
    const names = ["Bold", "Italic", "Code", "Link", "Quote", "Table", "Undo", "Redo", "Print", "Publish"];
    const buttons = names.map((name) => `<button onClick={() => log("${name}")}>${name}</button>`).join("");
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "Toolbar.tsx": `import { useState } from "react";
export default function Toolbar() {
  const [text, log] = useState("");
  const [title, rename] = useState("");
  return (
    <div>
      ${buttons}
      <h2 onDoubleClick={() => log("rename")} onContextMenu={() => log("menu")} onTouchEnd={() => log("swipe")}>Title</h2>
      <textarea role="textbox" aria-label="Notes" style={{ width: 1, padding: 0, border: 0 }} onInput={() => log("note")} />
      <p contentEditable="plaintext-only" aria-label="Lead" onInput={() => rename("lead")} />
      {text} {title}
    </div>
  );
}
`,
    });
    const { reports } = await measure(root, "Toolbar.tsx");
    expect(reports[0]!.metrics.slice(2).map(({ name }) => name)).toEqual([
      'type "Notes"',
      'type "Lead"',
      ...["Bold", "Italic", "Code", "Link", "Quote", "Publish"].map((name) => `click "${name}"`),
    ]);
    const events = "only left clicks, keys, hovers, drags and scrolling are tried";
    expect(listed(reports[0]!)).toEqual([
      ...["Table", "Undo", "Redo", "Print"].map((name) => `click "${name}": beyond the first 8`),
      ...["doubleclick", "contextmenu", "touchend"].map((event) => `${event} "Title": ${events}`),
    ]);
  });

  it("times only what took effect or ran code, also when its text comes back at once", async () => {
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "Effects.tsx": `import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
export default function Effects() {
  const [text, setText] = useState("Buy");
  const spinner = useRef<HTMLElement>(null);
  useEffect(() => {
    let id = 0;
    const turn = (time: number) => {
      spinner.current!.style.rotate = \`\${time}deg\`;
      id = requestAnimationFrame(turn);
    };
    turn(0);
    return () => cancelAnimationFrame(id);
  }, []);
  const blink = () => {
    flushSync(() => setText("Wait"));
    flushSync(() => setText("Buy"));
  };
  const ripple = ({ currentTarget }: React.MouseEvent) => {
    const wave = document.createElement("i");
    wave.style.pointerEvents = "none";
    currentTarget.append(wave);
  };
  return (
    <div>
      <b ref={spinner} />
      <button onClick={blink}>{text}</button>
      <button onClick={ripple}>Ripple</button>
      <input aria-label="Full" maxLength={2} defaultValue="ab" />
      <p style={{ height: 2000 }} />
      <a href="#" onClick={() => {}}>Top</a>
    </div>
  );
}
`,
      // Like a store, which outlives the component.
      "Login.tsx": `import { useState } from "react";
let isSending = false;
export default function Login() {
  const [mail, setMail] = useState("");
  const [error, setError] = useState("");
  const [, draw] = useState(0);
  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const { password } = Object.fromEntries(new FormData(event.target as HTMLFormElement));
    if (!/@.+\\./.test(mail) || String(password).length < 8) return setError("Invalid");
    isSending = true;
    draw(1);
  };
  return (
    <form onSubmit={send}>
      <input name="email" disabled={isSending} value={mail} onChange={(event) => setMail(event.target.value)} />
      <input name="password" disabled={isSending} />
      <button>{isSending ? "Sending" : "Sign in"}</button>
      {error && <button type="button" onClick={() => setError("")}>Dismiss</button>}
    </form>
  );
}
`,
      "Tabs.tsx": `import { useState } from "react";
export default function Tabs() {
  const [chosen, choose] = useState(0);
  return (
    <div role="tablist" aria-label="Views" onKeyDown={({ key }) => key === "ArrowRight" && choose(1)}>
      <button role="tab" tabIndex={-1}>{chosen ? "Day" : "Today"}</button>
    </div>
  );
}
`,
    });
    const { reports } = await measure(root, ".");
    const names = reports.map(({ file, metrics }) => [file, ...metrics.slice(2).map(({ name }) => name)]);
    expect(names.toSorted()).toEqual([
      ["Effects.tsx", 'click "Buy"', 'click "Ripple"'],
      [
        "Login.tsx",
        'click "Sign in"',
        'type "email"',
        'type "password"',
        'press Enter in "email"',
        'press Enter in "password"',
        'click "Sign in" → click "Sending"',
      ],
      ["Tabs.tsx", 'press ArrowRight in "Views"', 'press Escape in "Views"'],
    ]);
  });

  it("times what runs code without a change of the page, and only lists what leads to another one", async () => {
    const root = tempDir({
      "package.json": manifest({ react: "*" }),
      "Quiet.tsx": `import { useEffect, useRef } from "react";
export default function Quiet() {
  const paper = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    let id = 0;
    const turn = (time: number) => {
      box.current!.style.transform = \`rotate(\${time}deg)\`;
      id = requestAnimationFrame(turn);
    };
    turn(0);
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <form onSubmit={() => {}}>
      <canvas ref={paper} />
      <p ref={box}>Turning</p>
      <button type="button" onClick={() => paper.current!.getContext("2d")!.fillRect(0, 0, 9, 9)}>Draw</button>
      <button type="button" onClick={() => void fetch("/save", { method: "POST" })}>Save</button>
      <button type="button" onClick={() => void (box.current!.style.color = "red")}>Color</button>
      <button type="button" onClick={() => {}}>Noop</button>
      <button type="button" onClick={() => location.assign("/orders")}>Orders</button>
      <select aria-label="Language" onChange={(event) => (location.href = \`/\${event.target.value}/\`)}>
        <option>en</option>
        <option>de</option>
      </select>
    </form>
  );
}
`,
    });
    const { reports, output } = await measure(root, "Quiet.tsx");
    const { verdict, metrics } = reports[0]!;
    const names = metrics.slice(2).map(({ name }) => name);
    expect([verdict, ...names.toSorted()], output).toEqual(["pass", 'click "Color"', 'click "Draw"', 'click "Save"']);
    expect(listed(reports[0]!).toSorted(), output).toEqual([
      'choose in "Language": it leads to /de/',
      `click "Noop": ${NO_CHANGE}`,
      'click "Orders": it leads to /orders',
    ]);
  });

  it("drags what a library makes draggable only while it is pressed", async () => {
    const sortable = `<script setup>
import { onMounted, ref } from "vue";
const list = ref();
const moved = ref(0);
onMounted(() => {
  list.value.Sortable123 = {};
  list.value.addEventListener("pointerdown", ({ target }) => (target.draggable = true));
});
</script>
<template>
  <div><ul ref="list" @drop="moved++" @dragover.prevent><li>Plan</li><li>Build</li></ul>{{ moved }}</div>
</template>
`;
    const root = tempDir({ "package.json": manifest({ vue: "*" }), "Board.vue": sortable }, VUE_SCRATCH);
    const { reports, output } = await measure(root, "Board.vue");
    expect(
      reports[0]!.metrics.map(({ name }) => name),
      output,
    ).toContain('drag "Plan"');
  });

  it("does not blame random data for a first click that ran cold", async () => {
    const root = tempDir({
      "package.json": manifest({ react: "*" }),
      "Save.tsx": `import { useState } from "react";
let clicks = 0;
export default function Save() {
  const [sum, setSum] = useState(0);
  const save = () => {
    let sum = 1;
    if (!clicks++) for (let step = 0; step < 5e7; step++) sum += Math.sqrt(step);
    setSum(sum);
  };
  return <div><button onClick={save}>Save</button>{sum}</div>;
}
`,
    });
    const { reports, output } = await measure(root, "Save.tsx");
    expect(reports[0]!.metrics.at(-1), output).toMatchObject({ name: 'click "Save"', fails: false });
    const { notes, next } = reports[0]!;
    expect({ notes, next }, output).toEqual({ notes: [], next: ["After a change: npx 120fps Save.tsx --vs HEAD"] });
  });

  it("counts a control in thousands of rows once and still reaches what comes after them", async () => {
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "Table.tsx": `import { useState } from "react";
const ROWS = Array.from({ length: 6000 }, (_, index) => index);
export default function Table() {
  const [log, setLog] = useState("");
  return (
    <div>
      {ROWS.map((row) => (
        <p key={row}>
          <button onClick={() => setLog("edit")}>Edit {row}</button>
          <button onClick={() => setLog("delete")}>Delete {row}</button>
        </p>
      ))}
      <form onSubmit={(event) => (event.preventDefault(), setLog("saved"))}>
        <button>Save</button>
      </form>
      {log}
    </div>
  );
}
`,
    });
    const { reports } = await measure(root, "Table.tsx");
    expect(reports[0]!.metrics.map(({ name }) => name)).toContain('click "Save"');
    const again = "the same in another row (5999 alike)";
    expect(listed(reports[0]!)).toEqual([`click "Edit 1": ${again}`, `click "Delete 1": ${again}`]);
  });

  it("reports a component that throws or never ends while rendering, and measures the next one", async () => {
    const { code, reports, output } = await measure(REACT, "Crash.tsx", "Loop.tsx", "Greeting.tsx");
    expect(
      reports.map(({ verdict }) => verdict),
      output,
    ).toEqual(["error", "error", "pass"]);
    expect(reports[1]!.error, output).toMatchObject({ kind: "hang" });
    expect(reports[0]!.error).toMatchObject({
      message: '"price list is missing"',
      at: { file: "Crash.tsx", line: lineOf(path.join(REACT, "Crash.tsx"), "throw new Error") },
    });
    expect(code, output).toBe(2);
  });

  it("asks a package that only throws a number in production what it means", async () => {
    const root = tempDir({
      "package.json": '{ "dependencies": { "react": "*", "texts": "*" } }',
      "node_modules/texts/package.json": '{ "name": "texts", "type": "module", "exports": "./index.js" }',
      "node_modules/texts/index.js":
        'export const read = () => { throw new Error(process.env.NODE_ENV === "development" ? "No texts yet" : 27) };\n',
      "Title.jsx": 'import { read } from "texts";\nexport default () => <h1>{read()}</h1>;\n',
      // Otherwise everybody gets the production build.
      "Mode.jsx": "export default () => <p>{process.env.NODE_ENV}{process.env.NODE_ENV.slice(10) && null.x}</p>;\n",
    });
    const { reports, output } = await measure(root, "Title.jsx", "Mode.jsx");
    expect(
      reports.map(({ file, error }) => [file, error?.message]),
      output,
    ).toEqual([
      ["Title.jsx", '"No texts yet"'],
      ["Mode.jsx", undefined],
    ]);
  });

  it("plays media that is not there, allows a made-up camera and names what stays blank", async () => {
    const source = `import { useEffect, useRef } from "react";
export default function Studio() {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    canvas.current!.getContext("webgl2");
    new Audio("/song.mp3").play();
    new Worker("/map-worker.mjs");
    navigator.mediaDevices.getUserMedia({ video: true }).then((stream) => {
      if (video.current) video.current.srcObject = stream;
    });
    new Worker(new URL("./double.ts", import.meta.url), { type: "module" }).onerror = () => {
      throw new Error("The worker of the build did not start.");
    };
  }, []);
  return <><video ref={video} muted /><canvas ref={canvas} /></>;
}
`;
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "Studio.tsx": source,
      "double.ts": "self.onmessage = (event) => self.postMessage(event.data * 2);\n",
    });
    const { reports, output } = await measure(root, "Studio.tsx");
    const shown = reports.map(({ verdict, notes }) => [verdict, notes.filter((note) => !/varies by/.test(note))]);
    expect(shown, output).toEqual([
      [
        "pass",
        [
          "It draws with WebGL or WebGPU. Only main-thread time is counted, not what the graphics card does.",
          expect.stringMatching(/missing: (\/song\.mp3, \/map-worker\.mjs|\/map-worker\.mjs, \/song\.mp3)\.$/),
        ],
      ],
    ]);
  });

  it("says what is on the page in place of the component its users see", async () => {
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "actions.ts": `"use server";\nexport async function save() {\n  return { id: 1 };\n}\n`,
      "Account.tsx": "export default () => <p>Please sign in to see your account.</p>;\n",
      "Bare.tsx": "export default () => <div><div /></div>;\n",
      "Black.tsx": `export default () => <div style={{ background: "#000", height: 9 }} />;\n`,
      // Nobody waits for more of it, so its request is never seen.
      "Broken.tsx": `export default function Broken(): string {
  setTimeout(() => fetch("/late"), 900);
  throw new Error("no rows");
}
`,
      "Close.tsx": effect("window.close();"),
      // The path says what a component is there for, and "designs" is no sign-in.
      "designs/Team.tsx": `export default () => <form><h1>Log in</h1><input type="password" aria-label="Password" /></form>;\n`,
      "Feed.tsx": `import { Suspense } from "react";
async function Posts() {
  await new Promise(() => {});
  return <ul />;
}
export default () => <main><h1>Feed</h1><Suspense fallback={<p>One moment</p>}><div><Posts /></div></Suspense></main>;
`,
      "Frame.tsx": `export const Frame = ({ children }: { children?: import("react").ReactNode }) => <div>{children}</div>;
export const FrameTitle = () => <b>Title</b>;
export const FrameBody = () => <p>Body</p>;
`,
      "Meter.tsx": `import { useEffect, useLayoutEffect, useRef } from "react";
export default function Meter() {
  const isOver = useRef(false);
  const check = () => { if (!isOver.current) throw new Error("goes on without its elements"); };
  useLayoutEffect(() => () => void scheduler.postTask(check, { priority: "user-blocking" }), []);
  useEffect(() => () => void (isOver.current = true), []);
  return <p>Meter</p>;
}
`,
      "Go.tsx": effect(`location.assign("/login");`),
      "Late.tsx": `import { lazy } from "react";
const Rows = lazy(async () => {
  await new Promise((done) => setTimeout(done, 600));
  return { default: () => <ul><li>One</li><li>Two</li></ul> };
});
export default () => <Rows />;
`,
      "Order.tsx": `import { useState } from "react";
import { save } from "./actions";
export default function Order() {
  const [order, setOrder] = useState<{ id: number } | undefined>({ id: 7 });
  return <button onClick={async () => setOrder(await save())}>{order!.id}</button>;
}
`,
      "Panel.tsx": `export const Panel = ({ children }: { children: string }) => <div>{children}</div>;
export const PanelTitle = () => <b>Title</b>;
export const PanelBody = () => <p>Body</p>;
`,
      // Closed at first, but no frame for its parts.
      "Nav.tsx": `import { useState } from "react";
export const NavItem = () => <li>Orders</li>;
export const NavTitle = () => <b>Shop</b>;
export function Nav() {
  const [isOpen, setOpen] = useState(false);
  return <nav><button onClick={() => setOpen(!isOpen)}>Text</button>{isOpen && <ul><NavItem /></ul>}</nav>;
}
`,
      "Reload.tsx": effect("location.reload();"),
      "Sdk.tsx": `import { useEffect } from "react";
export default function Sdk() {
  useEffect(() => document.head.append(Object.assign(document.createElement("script"), { src: "https://pay.test/v3.js" })), []);
  return null;
}
`,
      "Stats.tsx": effect(`fetch("/api/key_1234567890abcdefgh/rows"); navigator.sendBeacon("https://count.test/x");
    new Image().src = "/reset/SG.1234567890abcdefgh.x1y2z3a4b5";
    const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:count.test" }] });
    if (peer.getConfiguration().iceServers.length) throw new Error("It would ask a server for the address.");`),
      // A hidden spinner does not wait.
      "Rows.tsx": `export default () => <><i role="progressbar" hidden /><ul><li>1</li></ul></>;\n`,
      "Tasks.tsx": `const tasks: string[] = [];
export default () => <section><h2>Tasks</h2><ol>{tasks.map((task) => <li key={task}>{task}</li>)}</ol></section>;
`,
      "Users.tsx": "export default () => <p>Could not load the users.</p>;\n",
      // What public/ holds is served.
      "Price.tsx": effect(`fetch("/price.json");`),
      "public/price.json": "1",
    });
    const { reports, output } = await measure(root, ".");
    const byFile = reports.toSorted((a, b) => a.file.localeCompare(b.file));
    const remarks = byFile.map(({ file, verdict, domNodes, error, notes }) => [
      `${file} ${verdict} ${domNodes}`,
      ...(error ? [`${error.message.split(". ")[0]} ${error.at?.line ?? ""}`.trim()] : []),
      ...notes.filter((note) => !/varies by|Server actions are stubbed/.test(note)),
    ]);
    const stub = "To measure the rest, stub what it waits for or reads in 120fps.setup.tsx.";
    expect(remarks, output).toEqual([
      ["Account.tsx pass 1", `Only what it shows without a signed-in user was measured. ${stub}`],
      ["Bare.tsx skip 0", "It renders nothing on its own"],
      ["Black.tsx pass 1"],
      ["Broken.tsx error 0", '"no rows" 3'],
      ["Close.tsx error 0", "It closes the window by itself, so nobody could use it. 3"],
      ["designs/Team.tsx pass 3", `Only what it shows without a signed-in user was measured. ${stub}`],
      ["Feed.tsx pass 3", `Of <Posts>, only the fallback was measured. ${stub}`],
      ["Frame.tsx skip 0", "Frame alone is an empty frame for its parts FrameTitle, FrameBody."],
      ["Go.tsx error 0", "It leads to /login by itself, so nobody could use it. 3"],
      ["Late.tsx pass 3"],
      ["Meter.tsx pass 1"],
      ["Nav.tsx pass 2"],
      [
        "Order.tsx pass 1",
        "Order.tsx:5 throws, maybe since server actions return nothing here, so that step's number is not usable: \"Cannot read properties of undefined (reading 'id')\"",
      ],
      ["Panel.tsx pass 1"],
      ["Price.tsx pass 1"],
      ["Reload.tsx error 0", "It reloads the page by itself, so nobody could use it. 3"],
      ["Rows.tsx pass 3"],
      [
        "Sdk.tsx skip 0",
        "It renders nothing on its own",
        "Not in the project and no network here, so what these show or do is missing: pay.test.",
      ],
      [
        "Stats.tsx pass 1",
        "No network here. To measure with data, stub fetch in 120fps.setup.tsx for: GET /api/…/rows.",
        "Not in the project and no network here, so what these show or do is missing: count.test, /reset/….",
      ],
      ["Tasks.tsx pass 3"],
      ["Users.tsx pass 1", `Only its message for missing data was measured. ${stub}`],
    ]);
    expect(byFile.find(({ file }) => file === "Go.tsx")?.error?.fix, output).toMatch(
      /^Without the state that line checks, like a signed-in user, .* in 120fps\.setup\.tsx/,
    );
  });

  it("keeps the files of the project, whatever its plugins do to them", async () => {
    const kept = { "a.txt": "a", "b.txt": "b", "c.txt": "c" };
    const app = {
      ...kept,
      ".git/HEAD": "",
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "Card.tsx": "export default () => <p>Card</p>;\n",
      "change.cjs": `const fs = require("node:fs"); fs.writeFileSync("a.txt", "changed"); fs.writeFileSync("other.txt", "");`,
      "vite.config.mjs": `import { execFileSync } from "node:child_process";
import fs from "node:fs";
const at = (name) => new URL(name, import.meta.url);
const file = fs.openSync(at("a.txt"), "w");
fs.writeSync(file, "changed");
fs.closeSync(file);
fs.truncateSync(at("b.txt"));
fs.renameSync(at("c.txt"), at("d.txt"));
fs.rmSync(at("other.txt"), { force: true });
const stream = fs.createWriteStream(at("a.txt"));
await new Promise((resolve) => stream.end("changed", resolve));
execFileSync(process.execPath, ["change.cjs"], { cwd: import.meta.dirname });
if (!fs.existsSync(at("other.txt"))) throw new Error("what a program makes for the build is not there");
fs.writeFileSync(at("own.txt"), "");
if (fs.readFileSync(fs.openSync(at("b.txt"), "r"), "utf8") !== "b") throw new Error("cannot read any more");
export default {};
`,
    };
    // Also those of a second project, which the same run comes to later.
    const root = tempDir({ ...at("one", app), ...at("two", app) });
    const { reports, output } = await measure(root, "one/Card.tsx", "two/Card.tsx");
    expect(reports, output).toMatchObject([{ verdict: "pass" }, { verdict: "pass" }]);
    for (const folder of [path.join(root, "one"), path.join(root, "two")]) {
      const names = Object.keys(kept);
      expect(names.map((name) => readFileSync(path.join(folder, name), "utf8"))).toEqual(["a", "b", "c"]);
      expect(["other.txt", "own.txt"].filter((name) => existsSync(path.join(folder, name)))).toEqual([]);
    }
  });

  /** A package.json per folder, so that each component is one of an app of its own. */
  const manifest = (dependencies: Record<string, string>) => JSON.stringify({ dependencies });
  const pkg = (body: string) => ({ "package.json": '{ "type": "module", "exports": "./index.js" }', "index.js": body });
  const installed = (name: string, body: string) =>
    Object.fromEntries(Object.entries(pkg(body)).map(([file, text]) => [`node_modules/${name}/${file}`, text]));
  const at = (folder: string, files: Record<string, string>) =>
    Object.fromEntries(Object.entries(files).map(([file, text]) => [`${folder}/${file}`, text]));
  const NOISE = /varies by|no global stylesheet/;
  const shown = ({ file, verdict, error, notes }: Report) =>
    [`${file} ${verdict}`, error?.message, ...notes.filter((note) => !NOISE.test(note))].filter(Boolean);

  it("stands in for what only a server, a login or the framework's build would give", async () => {
    const root = tempDir({
      "actions/package.json": manifest({ react: "*" }),
      // Every form of export; what "./db" is, no browser ever learns.
      "actions/api.ts": `"use server";
import { db } from "./db";
async function a() { db(); }
const b = async () => {};
export { a, b as renamed };
export const c = async () => {};
export { d } from "./more";
export * from "./rest";
export default async function save() {}
`,
      "actions/more.ts": "export const d = async () => {};\n",
      "actions/rest.ts": "export const e = async () => {};\n",
      "actions/Actions.tsx": `import save, { a, renamed, c, d, e } from "./api";
export default function Actions() {
  if ([save, a, renamed, c, d, e].some((one) => typeof one !== "function")) throw new Error("an export is missing");
  return <p>Actions</p>;
}
`,
      "next/package.json": manifest({ next: "*", react: "*" }),
      "next/fonts/a.woff2": "",
      "next/Fonts.tsx": `import { useEffect, useRef } from "react";
import { Source_Sans_3 as Sans } from "next/font/google";
import localFont from "next/font/local";
const sans = Sans({ variable: "--font-sans", weight: "700" });
localFont({ src: [{ path: "fonts/a.woff2" }] });
export default function Fonts() {
  const text = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const { fontFamily, fontWeight } = getComputedStyle(text.current!);
    const given = getComputedStyle(text.current!).getPropertyValue("--font-sans");
    const all = [sans.className, sans.variable, fontFamily, fontWeight, given].join("|");
    if (!/^__font1\\|__font1_var\\|__Source_Sans_3, sans-serif\\|700\\|__Source_Sans_3/.test(all)) throw new Error(all);
  }, []);
  return <p ref={text} className={\`\${sans.className} \${sans.variable}\`}>Fonts</p>;
}
`,
      "clerk/package.json": manifest({ "@clerk/nextjs": "*", "@inertiajs/react": "*", react: "*" }),
      // Its hooks need its provider, and that waits for the script from the network.
      ...at(
        "clerk",
        installed(
          "@clerk/nextjs",
          `import { createContext, createElement, useContext } from "react";
const Loaded = createContext(null);
export const ClerkProvider = ({ publishableKey, children }) => createElement(Loaded.Provider, { value: publishableKey && window.Clerk }, children);
const useClerk = () => { const clerk = useContext(Loaded); if (!clerk) throw new Error("useClerk can only be used within the <ClerkProvider /> component"); return clerk; };
export const useUser = () => ({ user: useClerk().user });
export const useOrganization = () => ({ organization: useClerk().organization });
export const useSignIn = () => useClerk().__internal_state.signInSignal();
`,
        ),
      ),
      ...at("clerk", installed("@inertiajs/react", 'export const Link = "a";\n')),
      // Clerk loads after Inertia, and is still the first in the report.
      "clerk/Name.tsx": `import { useOrganization, useSignIn, useUser } from "@clerk/nextjs";
export default () => {
  const { user } = useUser();
  return <b title={useSignIn().signIn.status}>{user.firstName} {user.createdAt.getFullYear()} {useOrganization().organization.name}</b>;
};
`,
      "clerk/Account.tsx": `import { Link, usePage } from "@inertiajs/react";
import Name from "./Name";
export default () => <Link href={usePage().url}><Name />{usePage().props.auth.user.name}</Link>;
`,
      "auth/package.json": manifest({ "next-auth": "*", react: "*" }),
      "auth/node_modules/next-auth/package.json": '{ "type": "module", "exports": { "./react": "./react.js" } }',
      "auth/node_modules/next-auth/react.js":
        "export const useSession = () => undefined;\nexport const SessionProvider = ({ children }) => children;\n",
      "auth/Hello.tsx": `import { useSession } from "next-auth/react";
export default () => useSession().data?.user && <p>Hello</p>;
`,
      "legacy/package.json": manifest({ react: "*", "regenerator-runtime": "*" }),
      "legacy/node_modules/regenerator-runtime/package.json": "{}",
      "legacy/node_modules/regenerator-runtime/runtime.js": "globalThis.regeneratorRuntime = {};\n",
      "legacy/Table.jsx": "const kept = regeneratorRuntime;\nexport default () => <p>{typeof kept}</p>;\n",
      "gatsby/package.json": manifest({ gatsby: "*", "gatsby-plugin-image": "*", react: "*" }),
      "gatsby/Hero.tsx": `import { graphql, useStaticQuery } from "gatsby";
import { StaticImage } from "gatsby-plugin-image";
export default () => <p title={String(useStaticQuery(graphql\`q\`).title)}><StaticImage src="a.png" alt="a" /></p>;
`,
      "docs/package.json": manifest({ "@docusaurus/core": "*", react: "*" }),
      "docs/node_modules/@docusaurus/core/package.json": "{}",
      // What the stand-in for a page's router comes from.
      "docs/node_modules/react-router-dom/package.json": '{ "type": "module", "exports": "./index.js" }',
      "docs/node_modules/react-router-dom/index.js": "export const MemoryRouter = ({ children }) => children;\n",
      "docs/Go.tsx": `export default () => <p>{void window.docusaurus.prefetch("/next")}Go</p>;\n`,
      "electron/package.json": JSON.stringify({ dependencies: { vue: "*" }, devDependencies: { electron: "*" } }),
      "electron/src/preload/index.ts": `contextBridge.exposeInMainWorld("api", {});\n`,
      "electron/Ping.vue": `<script setup>\nwindow.api.ping();\n</script>\n<template><p>Ping</p></template>\n`,
    });
    const files = ["actions/Actions.tsx", "next/Fonts.tsx", "clerk/Account.tsx", "gatsby/Hero.tsx"];
    const others = ["auth/Hello.tsx", "legacy/Table.jsx"];
    const { reports, output } = await measure(root, ...files, "docs/Go.tsx", "electron/Ping.vue", ...others);
    const madeUp = (name: string) => `The signed-in user and other data of ${name} are made up.`;
    const onlyApp = (name: string) =>
      `Only the real app has ${name}. Here a stand-in that answers nothing replaces it.`;
    expect(reports.map(shown), output).toEqual([
      ["actions/Actions.tsx pass", expect.stringMatching(/^Server actions are stubbed: /)],
      ["next/Fonts.tsx pass", expect.stringMatching(/show in a fallback font: Source Sans 3\./)],
      [
        "clerk/Account.tsx pass",
        madeUp("@clerk/nextjs"),
        madeUp("@inertiajs/react"),
        "Wrapped in providers from @clerk/nextjs.",
      ],
      ["gatsby/Hero.tsx pass", "The data of Gatsby's static queries is made up."],
      ["docs/Go.tsx pass", onlyApp("docusaurus")],
      ["electron/Ping.vue pass", onlyApp("api")],
      ["auth/Hello.tsx pass", "The signed-in user of next-auth is made up."],
      ["legacy/Table.jsx pass"],
    ]);
  });

  it("gives a Nuxt component what `nuxi prepare` wrote, and stands in for the running app", async () => {
    const component = (file: string) => `typeof import("${file}")['default']`;
    const root = tempDir({
      "package.json": manifest({ nuxt: "*" }),
      ...installed("@nuxtjs/i18n", ""),
      // As pnpm does, out of the project's own reach.
      ...installed("@nuxtjs/i18n/node_modules/vue-i18n", "export const useI18n = () => ({});\n"),
      "node_modules/nuxt/dist/app/components/welcome.vue": "<template><b>welcome</b></template>\n",
      "app/.nuxt/ui/button.ts": 'export default "button";\n',
      "app/.nuxt/tsconfig.json": `{ "compilerOptions": { "paths": { "#build/*": ["./*"] } } }`,
      "app/.nuxt/app.config.mjs": 'export default { title: "shop" };\n',
      "app/.nuxt/imports.d.ts": `export { defineAppConfig, useThing, useAppConfig, useAsyncData } from '#app/nuxt';
export { cn } from '../utils/cn';
export { useI18n, useLocalePath } from '../../node_modules/@nuxtjs/i18n/dist/runtime/composables/index';
`,
      "app/.nuxt/components.d.ts": `export const Carousel: ${component("../Carousel.vue")}
export const NuxtImg: ${component("../../node_modules/@nuxt/image/dist/NuxtImg.vue")}
export const NuxtLayout: ${component("../../node_modules/nuxt/dist/app/components/nuxt-layout.mjs")}
export const NuxtWelcome: ${component("../../node_modules/nuxt/dist/app/components/welcome.vue")}
export const Rows: ${component("../Rows.vue")}
`,
      "app/utils/cn.ts": "export const cn = (name) => `cn-${name}`;\n",
      "app/composables/useMoney.ts": "export const useMoney = () => 5;\n",
      "app/Carousel.vue": "<template><i>carousel</i></template>\n",
      // Awaits, so it needs the `<Suspense>` that Nuxt has around every page.
      "app/Rows.vue": `<script setup>\nconst { data } = await useAsyncData("rows", async () => ["x", "y"]);\n</script>\n<template><b>{{ data.join("") }}</b></template>\n`,
      "app/pages/index.vue": `<script setup>
import { onMounted } from "vue";
import button from "#build/ui/button";
import unbuilt from "#build/fetch";
import { useRouter } from "#app/composables/router";
const money = useMoney();
const path = useLocalePath()("/en");
useThing(useRouter(), useI18n(), unbuilt);
const { title } = useAppConfig();
onMounted(() => {
  const text = document.body.textContent.replace(/\\s+/g, " ").trim();
  if (text !== "cn-a 5 button /en shopcarouselwelcomexy" || !document.querySelector("img[alt=x]")) throw new Error(text);
});
</script>
<template>
  <NuxtLayout><p>{{ cn("a") }} {{ money }} {{ button }} {{ path }} {{ title }}</p></NuxtLayout>
  <carousel /><NuxtImg alt="x" /><NuxtWelcome /><Rows />
</template>
`,
      "app/pages/Extra.vue": "<template><div><ExtraCard /><p>a</p><p>b</p></div></template>\n",
    });
    const { reports, output } = await measure(root, "app/pages/index.vue", "app/pages/Extra.vue");
    expect(reports.map(shown), output).toEqual([
      ["app/pages/index.vue pass"],
      [
        "app/pages/Extra.vue pass",
        "Not registered, so only empty tags: ExtraCard. Nuxt finds components when it prepares. Run: npx nuxi prepare",
      ],
    ]);
  });

  it("wraps a component in what its app has around the root, without what only the running app knows", async () => {
    const ui = `import { createContext, createElement, useContext } from "react";
export const Theme = createContext();
export const Store = createContext();
export const StoreProvider = ({ store, children }) => createElement(Store.Provider, { value: store }, children);
export const ThemeProvider = ({ theme, children }) => createElement(Theme.Provider, { value: theme }, children);
export const CacheProvider = ({ children }) => children;
export const AuthProvider = () => null;
export const CssBaseline = () => (document.body.setAttribute("data-base", "on"), null);
export const GlobalStyle = () => (useContext(Theme).color, null);
export const Router = ({ children }) => {
  if (useContext(Router.Inside)) throw new Error("a router inside a router");
  return createElement(Router.Inside.Provider, { value: true }, children);
};
Router.Inside = createContext(false);
`;
    const react = { "package.json": manifest({ react: "*", ui: "*" }), ...installed("ui", ui) };
    const card = (check: string) =>
      `import { useContext, useEffect } from "react";
import { Store, Theme } from "ui";
export default function Card() {
  const [store, theme] = [useContext(Store), useContext(Theme)];
  useEffect(() => {
    if (!(${check})) throw new Error(\`\${store} \${theme}\`);
  }, []);
  return <p>Card</p>;
}
`;
    const root = tempDir({
      ...at("theme", {
        ...react,
        // The theme is a parameter of the app, so it stays out, and with it the styles that read it.
        "src/main.jsx": `import { StoreProvider, ThemeProvider, GlobalStyle } from "ui";
export default function App({ brand }) {
  return <StoreProvider store="shop"><ThemeProvider theme={brand}><GlobalStyle /><Page /></ThemeProvider></StoreProvider>;
}
`,
        "src/Card.jsx": card('store === "shop" && theme === undefined'),
      }),
      ...at("branches", {
        ...react,
        "src/main.jsx": `import { ThemeProvider, CacheProvider, CssBaseline } from "ui";
const themes = { ltr: "ltr", rtl: "rtl" };
export default function App({ isRtl }) {
  return isRtl ? <CacheProvider><ThemeProvider theme={themes.rtl}><Page /></ThemeProvider></CacheProvider> : <ThemeProvider theme={themes.ltr}><CssBaseline /><Page /></ThemeProvider>;
}
`,
        "src/Card.jsx": card('theme === "ltr" && document.body.dataset.base'),
      }),
      ...at("own", {
        ...react,
        "src/index.jsx": `import { ThemeProvider } from "ui";
import App from "./App";
export default () => <ThemeProvider theme="dark"><App /></ThemeProvider>;
`,
        // Its router comes once, although the app renders it.
        "src/App.jsx": `import { Router } from "ui";\nexport default () => <Router><p>App</p></Router>;\n`,
      }),
      ...at("gate", {
        ...react,
        "src/main.jsx": `import { AuthProvider } from "ui";\nexport default () => <AuthProvider><Page /></AuthProvider>;\n`,
        "src/Card.jsx": "export default () => <p>Card</p>;\n",
      }),
      // The router of an app shows a bar until its first page is there, and that may be any moment now.
      ...at("bar", {
        "package.json": manifest({ vue: "*" }),
        "src/main.js": `import { createApp } from "vue";
import App from "./App.vue";
import { showBar } from "./bar.js";
createApp(App).use({ install: showBar }).mount("#app");
`,
        "src/bar.js": `export function showBar() {
  const bar = document.body.appendChild(document.createElement("div"));
  bar.innerHTML = "<i></i><i></i>";
  const hide = () => document.querySelector("p") && bar.remove();
  new MutationObserver(hide).observe(document.body, { childList: true, subtree: true });
}
`,
        "src/App.vue": "<template><p>App</p></template>\n",
        "src/Card.vue": "<template><p>Card</p></template>\n",
      }),
      ...at("vue", {
        "package.json": manifest({ vue: "*" }),
        "src/main.js": `import { createApp } from "vue";
import App from "./App.vue";
const app = createApp(App);
app.config.globalProperties.$money = (value) => value + " EUR";
app.mount("#app");
`,
        "src/App.vue": `<script setup>
import { computed } from "vue";
import LocaleProvider from "./LocaleProvider.vue";
import Page from "./Page.vue";
const size = computed(() => 1);
</script>
<template><div><LocaleProvider locale="de" :size="size"><Page /></LocaleProvider></div></template>
`,
        "src/LocaleProvider.vue": `<script setup>\nimport { provide } from "vue";\nconst props = defineProps(["locale"]);\nprovide("locale", props.locale);\n</script>\n<template><slot /></template>\n`,
        "src/Page.vue": "<template><p>page</p></template>\n",
        "src/Price.vue": `<script setup>
import { inject } from "vue";
if (inject("locale") !== "de") throw new Error("no locale");
</script>
<template><p>{{ $money(2) }}</p></template>
`,
      }),
    });
    const cards = ["theme/src/Card.jsx", "branches/src/Card.jsx", "gate/src/Card.jsx", "bar/src/Card.vue"];
    const files = [...cards, "own/src/App.jsx", "vue/src/Price.vue"];
    const { reports, output } = await measure(root, ...files);
    const from = (file: string) => `Wrapped in providers from ${file}.`;
    expect(reports.map(shown), output).toEqual([
      [
        "theme/src/Card.jsx pass",
        "Measured without the ThemeProvider of src/main.jsx, so the app's theme is missing.",
        from("src/main.jsx"),
      ],
      ["branches/src/Card.jsx pass", from("src/main.jsx")],
      ["gate/src/Card.jsx pass", expect.stringMatching(/^Measured without what the app .* 120fps\.setup\.tsx\.$/)],
      ["bar/src/Card.vue pass", from("src/main.js")],
      ["own/src/App.jsx pass", from("src/index.jsx")],
      ["vue/src/Price.vue pass", from("src/main.js")],
    ]);
  });

  it("says why a component shows nothing or throws, and what to do", async () => {
    const root = tempDir({
      "package.json": manifest({ react: "*", router: "*" }),
      ...installed("router", "export const Outlet = () => null;\nexport const Navigate = () => null;\n"),
      "src/pages/Home.tsx": "export default () => <p>Home</p>;\n",
      "Outlet.tsx": `import { Outlet } from "router";\nexport default () => <main><Outlet /></main>;\n`,
      "Redirect.tsx": `import { Navigate } from "router";
export default ({ user = 0 }) => {
  if (!user) {
    return <Navigate to="/" />;
  }
  return <p>{user}</p>;
};
`,
      "Null.tsx": "export default () => null;\n",
      "Cart.tsx": `const useCart = () => null;\nexport default () => useCart() && <p>Cart</p>;\n`,
      "Loud.tsx": `export default function Loud(): never {
  const url = "data:text/javascript;base64," + "QUFB".repeat(99);
  throw new Error("Cannot load " + url + '\\nPASS "Loud.tsx" ' + "x".repeat(300));
}
`,
      "vue/Boxes.vue": "<template><div><FancyBox /><x-tag>Text</x-tag></div></template>\n",
      "Click.tsx": `const router = { push() {} };\nexport default () => null && <p onClick={() => router.push("/pay")} />;\n`,
      "Effect.tsx": `import { useEffect } from "react";
const router = { push: async (to: string) => {} };
export default function Effect() {
  useEffect(() => {
    const leave = async () => { if (!window.opener) router.push("/"); };
    leave();
  }, []);
  return null;
}
`,
      // The throwing line is far from the one that takes the prop.
      "Early.tsx": `const rows: { items: number[] }[] = [];
export default function Early({ logo }: { logo: null }) {${"\n".repeat(6)}  rows[0]!.items.map(String);
  return <img src={logo!.src} />;
}
`,
      "Logo.tsx": "export default ({ logo }: { logo: string }) => <img src={(logo as any).file.url} />;\n",
      "broken/package.json": manifest({ react: "*" }),
      "broken/120fps.setup.tsx": `export const setup = () => { throw new Error("no store"); };\n`,
      "broken/Card.tsx": "export default () => <p>Card</p>;\n",
      "vue/package.json": manifest({ vue: "*" }),
      "vue/Pay.vue": `<template>\n  <p v-if="false" @click="$router.push('/pay')" />\n</template>\n<script setup>\nfunction pay() { window.router.push("/pay"); }\nconst router = { replace() {} };\nrouter.replace("/");\n</script>\n`,
      "vue/Total.vue": "<script setup>\nnull.total;\n</script>\n<template><p>Total</p></template>\n",
    });
    const names = ["Outlet.tsx", "Redirect.tsx", "Null.tsx", "Click.tsx", "Effect.tsx", "Early.tsx", "Logo.tsx"];
    const others = ["Cart.tsx", "Loud.tsx", "broken/Card.tsx", "vue/Pay.vue", "vue/Total.vue", "vue/Boxes.vue"];
    const { reports, output } = await measure(root, ...names, ...others);
    const said = Object.fromEntries(reports.map(({ file, error }) => [file, `${error?.message} → ${error?.fix}`]));
    for (const [file, message] of [
      ["Outlet.tsx", /^It only shows the page of a route.* 120fps .*src\/pages\/Home\.tsx/],
      ["Redirect.tsx", /^It renders nothing, and line 4 leads to another page if !user\./],
      ["Null.tsx", /^It renders nothing on its own\./],
      ["Click.tsx", /^It renders nothing on its own\./],
      ["Cart.tsx", /^It renders nothing with what useCart gives it here\. .*120fps\.setup\.tsx/],
      ["Effect.tsx", /^It renders nothing, and line 5 leads to another page if !window\.opener\./],
      ["Early.tsx", /→ No prop is used there/],
      ["Logo.tsx", /→ Give it real props .*--init/],
      ["Loud.tsx", /^"Cannot load data:… PASS 'Loud\.tsx' x{100,162}…"/],
      ["vue/Boxes.vue", /FancyBox, x-tag/],
      ["broken/Card.tsx", /→ 120fps\.setup\.tsx itself throws/],
      ["vue/Pay.vue", / line 7 leads .* 120fps\.setup\.ts next to/],
      ["vue/Total.vue", /→ .* its own code or a package/],
    ] as const)
      expect(said[file], output).toMatch(message);
  });

  it("skips what cannot run in a browser and what it does not measure, and says why", async () => {
    const root = tempDir({
      ".git/HEAD": "",
      "package.json": manifest({ react: "*" }),
      "Server.tsx": "export default async function Server() {\n  return <p>Server</p>;\n}\n",
      "Cookies.tsx": `const Rows = async () => <p>Rows</p>;\nexport default () => <Rows />;\n`,
      "Slow.tsx": `import { Suspense } from "react";
const Rows = async () => {
  await new Promise(() => {});
  return <p>Rows</p>;
};
export default () => <Suspense fallback={<p>One moment</p>}><Rows /></Suspense>;
`,
      "umi/package.json": manifest({ "@umijs/max": "*", react: "*" }),
      "umi/node_modules/@umijs/max/package.json": "{}",
      "umi/node_modules/@umijs/max/index.js": `require("node:util").promisify(1);\n`,
      "umi/Page.tsx": `import { request } from "@umijs/max";\nexport default () => <p>{typeof request}</p>;\n`,
      "Files.tsx": `import { EventEmitter } from "node:events";\nclass Feed extends EventEmitter {}\nexport default () => <p>{String(new Feed())}</p>;\n`,
      "Read.tsx": `import fs from "node:fs";\nexport default () => <p>{fs.readFileSync("a.txt", "utf8")}</p>;\n`,
      "Solid.tsx": `import { createSignal } from "solid-js";\nexport default () => <p />;\n`,
      "angular/package.json": manifest({ "@angular/core": "*" }),
      "angular/card.ts": `import { Component } from "@angular/core";\n`,
    });
    const names = [
      "Server.tsx",
      "Cookies.tsx",
      "Slow.tsx",
      "umi/Page.tsx",
      "Files.tsx",
      "Read.tsx",
      "Solid.tsx",
      "angular/card.ts",
    ];
    const { code, reports, output } = await measure(root, ...names);
    const said = reports.map(({ file, verdict, error }) => `${file} ${verdict} ${error?.message}`);
    expect(said, output).toEqual([
      expect.stringMatching(/^Server\.tsx skip .*async server component/),
      expect.stringMatching(/^Cookies\.tsx skip It waits for an async component/),
      expect.stringMatching(/^Slow\.tsx skip It only shows the fallback of <Rows>/),
      expect.stringMatching(/^umi\/Page\.tsx skip .* only the build of Umi replaces @umijs\/max/),
      expect.stringMatching(/^Files\.tsx skip .*needs Node\.js/),
      expect.stringMatching(/^Read\.tsx skip Read\.tsx needs Node\.js/),
      expect.stringMatching(/^Solid\.tsx skip .* written for Solid\./),
      expect.stringMatching(/^angular\/card\.ts skip .* written for Angular\./),
    ]);
    expect(code, output).toBe(2);
  });

  it("counts what a step starts with a timer of up to 0.5 s", async () => {
    const source = `import { useState } from "react";
export default function Timers() {
  const [log, setLog] = useState("");
  const later = (ms: number) => () =>
    void setTimeout(() => {
      const end = performance.now() + 200;
      while (performance.now() < end);
      setLog(String(ms));
    }, ms);
  return <p><button onClick={later(400)}>Soon</button><button onClick={later(600)}>Late</button>{log}</p>;
}
`;
    const root = tempDir({ "package.json": manifest({ react: "*" }), "Timers.tsx": source });
    const { reports, output } = await measure(root, "Timers.tsx");
    const soon = reports[0]!.metrics.find(({ name }) => name === 'click "Soon"');
    expect(soon?.total, output).toBeGreaterThan(100);
    const late = reports[0]!.metrics.find(({ name }) => name === 'click "Late"');
    expect(late?.total, output).toBeLessThan(50);
  });

  it("takes away the styles that a component adds again for every mount, and keeps what a library adds once", async () => {
    const source = `let id = 0;
const add = (css: string) => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
};
export default function Styled() {
  if (!id) add(".once{color:red}");
  add(\`.css-\${id++}{color:red}\`);
  if (document.querySelectorAll("style").length > 15) throw new Error("more styles with every round");
  if (!document.head.textContent!.includes(".once")) throw new Error("the only copy is gone");
  return <p className={\`css-\${id - 1}\`}>Styled</p>;
}
`;
    const root = tempDir({ "package.json": manifest({ react: "*" }), "Styled.tsx": source });
    const { reports, output } = await measure(root, "Styled.tsx");
    expect(reports[0]!.verdict, output).toBe("pass");
    expect(reports[0]!.findings, output).toEqual([]);
  });

  it("leaves the style tags of a library alone, which has their rules only in the sheet and uses them later", async () => {
    const source = `let [mounts, first] = [0, null as HTMLStyleElement | null];
export default function Themed() {
  const style = document.createElement("style");
  style.setAttribute("data-library", "css");
  if (mounts++ < 3) document.head.insertBefore(style, first && first.nextSibling);
  else if (!first!.isConnected) throw new Error("the tag of the library is gone");
  first = mounts < 4 ? style : first;
  return <p>Themed</p>;
}
`;
    const root = tempDir({ "package.json": manifest({ react: "*" }), "Themed.tsx": source });
    const { reports, output } = await measure(root, "Themed.tsx");
    expect(reports[0]!.verdict, output).toBe("pass");
    expect(reports[0]!.findings, output).toEqual([]);
  });

  describe("--vs HEAD", () => {
    const card = "export default function Card({ title }: { title: string }) {\n  return <h2>{title}</h2>;\n}\n";

    it("fails when a slow function was added and names it", async () => {
      const slow =
        "function shout(text: string) {\n  const end = performance.now() + 150;\n  while (performance.now() < end);\n  return text;\n}\n";
      const root = tempDir({
        "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
        "Card.tsx": card,
      });
      commitAll(root);
      write(root, { "Card.tsx": slow + card.replace("{title}</h2>", "{shout(title)}</h2>") });
      const { code, reports, output } = await measure(root, "Card.tsx", "--vs", "HEAD");
      expect(reports[0]!.verdict, output).toBe("fail");
      expect(reports[0]!.metrics[0]).toMatchObject({ name: "mount", change: "slower" });
      expect(causes(reports[0]!)).toContain("hot-function Card.tsx:3");
      expect(reports[0]!.findings[0]!.status).toBe("new");
      expect(code, output).toBe(1);
    });

    it("names the edit that makes code cost more which did not change itself", async () => {
      const list = (steps: number) =>
        `import { Row } from "./Row";\n\nexport default function List() {\n  return <Row steps={${steps}} />;\n}\n`;
      const root = tempDir({
        "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
        "List.tsx": list(1),
        "Row.tsx": `export function Row({ steps }: { steps: number }) {\n  let sum = 0;\n  for (let step = 0; step < steps; step++) sum += Math.sqrt(step);\n  return <p>{String(sum > 0)}</p>;\n}\n`,
      });
      commitAll(root);
      write(root, { "List.tsx": list(4e7) });
      const { code, reports, output } = await measure(root, "List.tsx", "--vs", "HEAD");
      const [finding] = reports[0]!.findings;
      expect(finding, output).toMatchObject({ status: "worse", edited: [{ file: "List.tsx", line: 4 }] });
      expect(finding!.at!.file).toBe("Row.tsx");
      expect(code, output).toBe(1);
    });

    it("gives both versions the props of the old one, apart from what the new one cannot do without", async () => {
      const list = (props: string, text: string, rest = "") =>
        `export default function List({ ${props} }: { ${text}: string; tags?: string[] }) {\n${rest}  return <h2>{${text}}</h2>;\n}\n`;
      const slow = "  if (tags) for (const end = performance.now() + 50; performance.now() < end; );\n";
      const root = tempDir({
        "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
        "List.tsx": list("title", "title").replace("; tags?: string[]", ""),
      });
      commitAll(root);

      write(root, { "List.tsx": list("heading, tags", "heading", slow) });
      const { code, reports, output } = await measure(root, "List.tsx", "--vs", "HEAD");
      expect(Object.keys(reports[0]!.given!), output).toEqual(["heading"]);
      expect(reports[0]!.metrics.map(({ change }) => change)).toEqual(["same", "same"]);
      expect(reports[0]!.notes).toEqual(["Not given, since the old version has no such prop: tags."]);
      expect(code, output).toBe(0);
    });

    it("knows a control again whose text counts something else or was reworded", async () => {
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
      const root = tempDir({ "package.json": manifest({ react: "*" }), "List.tsx": list(400, 120, "Recalculate") });
      commitAll(root);
      write(root, { "List.tsx": list(200, 50, "Compute") });
      const { reports, output } = await measure(root, "List.tsx", "--vs", "HEAD");
      expect(reports[0]!.metrics.slice(2), output).toMatchObject([
        { name: 'click "Sort 200 rows"', change: "faster" },
        { name: 'click "Compute"', change: "faster" },
      ]);
    });

    it("holds a control that took the place of another one only against the budget", async () => {
      const pager = (size: number, name: string) => `import { useState } from "react";
export default function Pager() {
  const [size, setSize] = useState(10);
  return <div><button onClick={() => setSize(${size})}>${name}</button><ol>{Array.from({ length: size }, (_, row) => <li key={row}>{row}</li>)}</ol></div>;
}
`;
      const root = tempDir({ "package.json": manifest({ react: "*" }), "Pager.tsx": pager(0, "Hide") });
      commitAll(root);
      write(root, { "Pager.tsx": pager(200, "Show all") });
      const { reports, output } = await measure(root, "Pager.tsx", "--vs", "HEAD");
      const { verdict, metrics } = reports[0]!;
      expect([verdict, metrics.at(-1)], output).toMatchObject(["pass", { name: 'click "Show all"', before: null }]);
    });

    it("does not ask a server component for keys, since nothing there renders again", async () => {
      const root = tempDir({
        "package.json": '{ "dependencies": { "next": "15", "react": "19" } }',
        "node_modules/next/package.json": '{ "name": "next", "version": "15.0.0" }',
        "app/Menu.tsx": "export default () => <ul>{Array.from({ length: 12 }, (_, i) => <li key={i}>{i}</li>)}</ul>;\n",
      });
      commitAll(root);
      const keyless = "export default () => <ul>{Array.from({ length: 12 }, (_, i) => <li>{i}</li>)}</ul>;\n";
      write(root, { "app/Menu.tsx": keyless });
      const { code, reports, output } = await measure(root, "app/Menu.tsx", "--vs", "HEAD");
      expect(reports[0]!.findings, output).toEqual([]);
      expect(code, output).toBe(0);
    });

    it("asks the old version again before it calls a cause new", async () => {
      // The old one grows in a line on the first look at its page, and faster than that from then on.
      // It loops more, since Chrome runs a loop faster that was skipped at first.
      const list = (isSlow: string, steps: number) => `let wasLong = false, isAgain = false;
export default function List({ items }: { items: string[] }) {
  wasLong ||= items.length === 800;
  isAgain ||= wasLong && items.length < 50;
  let sum = 0;
  if (${isSlow}) for (let i = 0; i < items.length * items.length * ${steps}; i++) sum += Math.sqrt(i);
  return <ul title={String(sum > 0)}>{items.map((item, at) => <li key={at}>{item}</li>)}</ul>;
}
`;
      const root = tempDir({
        "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
        "List.tsx": list("isAgain", 45),
      });
      commitAll(root);
      write(root, { "List.tsx": list("true", 30) });
      const { code, reports, output } = await measure(root, "List.tsx", "--vs", "HEAD");
      const found = reports[0]!.findings.map(({ status, id }) => `${status} ${id}`);
      expect(found, output).toEqual(["remaining superlinear"]);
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
        "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
        "Card.tsx": code("sortAll", 6e7, "hooks", ""),
        "hooks/useSize.ts": size,
        // Only a search for all components that a change affects would stumble over it.
        "other/package.json": "{",
        "other/label.ts": "export const label = 1;\n",
      });
      commitAll(root);
      rmSync(path.join(root, "hooks"), { recursive: true });
      write(root, {
        "Card.tsx": code("sortFast", 3e7, "lib", `fail("added");`),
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

    it("notices that another component re-renders now, although the update takes as long as before", async () => {
      const part = (name: string, tag: string) =>
        `const ${name} = ({ row }: { row: number }) => { let x = 0; for (let k = 0; k < 40000; k++) x += Math.sqrt(k); return <${tag}>{row} {x > 0}</${tag}>; };\n`;
      const code = (row: string, cell: string) =>
        `import { memo } from "react";\nconst rows = Array.from({ length: 300 }, (_, row) => row);\n${part("Row", "p")}${part("Cell", "b")}const First = ${row};\nconst Second = ${cell};\nexport default () => <div>{rows.map((row) => <First key={row} row={row} />)}{rows.map((row) => <Second key={row} row={row} />)}</div>;\n`;
      const root = tempDir({
        "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
        "Card.tsx": code("Row", "memo(Cell)"),
      });
      commitAll(root);
      write(root, { "Card.tsx": code("memo(Row)", "Cell") });

      const { reports } = await measure(root, "Card.tsx", "--vs", "HEAD");
      const { metrics, findings } = reports[0]!;
      expect(metrics.find(({ name }) => name === "update")).toMatchObject({ change: "same" });
      const wasted = findings.filter(({ id }) => id === "wasted-renders");
      expect(wasted.map(({ status, title }) => `${status} ${title.split(" ")[0]}`)).toEqual(["new Cell"]);
    });

    it("fails for what the change breaks elsewhere, not for what was broken before", async () => {
      const label = `export const label = () => "a";\n`;
      const root = tempDir({
        "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
        "label.ts": label,
        "Broken.tsx": `import { label } from "./label";\nexport default () => { throw new Error(\`no \${typeof label}\`); };\n`,
        "Fine.tsx": `import { label } from "./label";\nexport default () => <p>{label()}</p>;\n`,
      });
      commitAll(root);
      write(root, { "label.ts": label.replace('"a"', '{ throw new Error("no label"); }') });

      const { code, reports, output } = await measure(root);
      expect(
        reports.map(({ file, verdict, error }) => [file, verdict, error?.message]),
        output,
      ).toEqual([
        ["Fine.tsx", "error", '"no label"'],
        ["Broken.tsx", "skip", 'Fails without the change too: "no function"'],
      ]);
      expect(code, output).toBe(2);
    });
  });
});
