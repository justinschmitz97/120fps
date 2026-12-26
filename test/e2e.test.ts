import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Report } from "../src/types.js";
import { causes, lineOf, measure, reasons, tempDir, write } from "./files.js";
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
  it("passes a fast component, but not a file without one that was named", async () => {
    const { code, reports } = await measure(REACT, "Greeting.tsx", "format.tsx");
    expect(reports.map(({ verdict, findings }) => [verdict, findings])).toEqual([
      // The worst first, whatever the order of the files.
      ["skip", []],
      ["pass", []],
    ]);
    expect(code).toBe(2);
  });

  it("does not pass a named folder in which everything is skipped", async () => {
    const root = tempDir({ "package.json": "{}", "lib/price.tsx": "export const price = 1;\n" });
    const { code, reports } = await measure(root, "lib");
    expect(reports.map(({ verdict }) => verdict)).toEqual(["skip"]);
    expect(code).toBe(2);
  });

  it.each([
    ["a misspelled file", ["src/Greting.tsx"], "src/Greting.tsx", "Did you mean Greeting.tsx?"],
    ["a misspelled option", ["Greeting.tsx", "--bugdet", "mount=9"], "", "Did you mean --budget?"],
  ])("corrects %s", async (_, args, file, fix) => {
    const { code, reports } = await measure(REACT, ...args);
    expect(reports).toMatchObject([{ verdict: "error", file, metrics: [], error: { kind: "usage", fix } }]);
    expect(code).toBe(2);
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
  ])("fails %s and points at its line", async (_, cwd, file, id, text) => {
    const { code, reports } = await measure(cwd, file);
    expect(reports[0]!.verdict, reasons(reports[0]!)).toBe("fail");
    expect(causes(reports[0]!), reasons(reports[0]!)).toContain(`${id} ${file}:${lineOf(path.join(cwd, file), text)}`);
    expect(code).toBe(1);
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
      /** About ten frames per second. */
      "node_modules/starved/index.js":
        "const { requestAnimationFrame: draw, setTimeout: wait } = window;\nwindow.requestAnimationFrame = (callback) => draw(() => wait(() => draw(callback), 90));\n",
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
      'click "Row": the same control in another row of a list (8 alike)',
      'click "Covered": div covers it',
      `drag "Card": ${NO_CHANGE}`,
    ]);
    expect(given).toEqual({ title: "Title" });
  });

  it("tries the main button first and every field, and times nothing that has no effect", async () => {
    const { reports } = await measure(REACT, "Form.tsx");
    expect(reports[0]!.metrics.slice(2).map(({ name }) => name)).toEqual([
      'click "Create account"',
      'type "Mail"',
      'type "Name"',
      'type "City"',
      'click "Close"',
      'drag "Card"',
      'press Enter in "Mail"',
    ]);
    expect(listed(reports[0]!)).toEqual([
      'press Enter in "Name": only the first 8 controls are measured',
      'press Enter in "City": only the first 8 controls are measured',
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

  it("measures 8 controls and what a click reveals, and names the rest", async () => {
    const { reports } = await measure(REACT, "Menu.tsx");
    const { metrics } = reports[0]!;
    const first = ["File", "Edit", "View", "Insert", "Format", "Tools", "Window", "Help"];
    expect(metrics.slice(2).map(({ name }) => name)).toEqual([
      ...first.map((name) => `click "${name}"`),
      'click "File" → click "Delete"',
    ]);
    expect(listed(reports[0]!)).toEqual(['click "Close": only the first 8 controls are measured']);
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
        'type "City" → click "Accra"',
        'type "Name" → click "Hannah"',
      ],
      ["Shadow.tsx", 'click "Go"'],
      [
        "Signup.tsx",
        'click "Buy"',
        'type "Seats"',
        'type "Code"',
        'type "Coupon"',
        'click "Terms"',
        'click "Free"',
        'choose in "Country"',
      ],
      ["Texts.tsx", 'click "Order …"'],
      ["Wizard.tsx", 'click "Next"', 'click "Next" → click "Finish"'],
    ]);
    const isHere = (text: string) => !text.includes("only the first 8 controls");
    const CHANGES = "its text or its place changes with each page load";
    expect(stable(byFile.flatMap(listed).filter(isHere))).toEqual([
      'click "Redeem": no made-up value fits "Coupon", so the form is not sent',
      `click "……": ${CHANGES}`,
      `click "Order …" → click "……": ${CHANGES}`,
    ]);
    expect(byFile[1]!.notes).toContain(
      "Measured without what app/layout.tsx writes on <html> and <body>, since that does not run in a browser.",
    );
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
      'click "Bob" (2)',
      ...["D", "E", "F", "G", "H"].map((name) => `click "${name}"`),
      'hover "Ada"',
    ]);
    expect(metrics.filter(({ before }) => before === null)).toEqual([]);
    expect(metrics.at(-1)!.total).toBeGreaterThan(20);
    const again = "the same control in another row of a list (2 alike)";
    expect(listed(reports[0]!)).toEqual([
      'hover "Tip": only a library listens to it',
      `click "Ada": ${again}`,
      `hover "Bob": ${again}`,
    ]);
  });

  it("hovers once warm, where nothing lies on top", async () => {
    const hovered = (work: string, cover: string) => `import { useState } from "react";
let hovers = 0;
export default function Chart() {
  const [count, setCount] = useState(0);
  const point = () => {
    const end = performance.now() + (${work});
    while (performance.now() < end);
    setCount(count + 1);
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
      "Center.tsx": hovered("60", "inset: 60"),
      "Cold.tsx": hovered("hovers++ ? 0 : 1", "inset: 60"),
      "Whole.tsx": hovered("60", "inset: 0"),
    });
    const { reports } = await measure(root, ".");
    const [center, cold, whole] = reports.toSorted((a, b) => a.file.localeCompare(b.file));
    const hoverOf = ({ metrics }: Report) => metrics.find(({ name }) => name === 'hover "Sales"')?.total;
    expect(hoverOf(center!), reasons(center!)).toBeGreaterThan(60);
    expect(hoverOf(cold!), reasons(cold!)).toBeLessThan(2 * cold!.environment!.deviceFactor);
    expect(listed(whole!)).toEqual(['hover "Sales": header covers it']);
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
    const again = "the same control in another row of a list (5999 alike)";
    expect(listed(reports[0]!)).toEqual([`click "Edit 1": ${again}`, `click "Delete 1": ${again}`]);
  });

  it("reports a component that throws and still measures the next one", async () => {
    const { code, reports } = await measure(REACT, "Crash.tsx", "Greeting.tsx");
    expect(reports.map(({ verdict }) => verdict)).toEqual(["error", "pass"]);
    expect(reports[0]!.error).toMatchObject({
      message: '"price list is missing"',
      at: { line: lineOf(path.join(REACT, "Crash.tsx"), "throw new Error") },
    });
    expect(code).toBe(2);
  });

  it("quotes what a component throws on one short line, without the data it holds", async () => {
    const source = `export default function Loud(): never {
  const url = "data:text/javascript;base64," + "QUFB".repeat(99);
  throw new Error("Cannot load " + url + '\\nPASS "Loud.tsx" ' + "x".repeat(300));
}
`;
    const root = tempDir({
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "Loud.tsx": source,
    });
    const { reports } = await measure(root, "Loud.tsx");
    const { message } = reports[0]!.error!;
    expect(message).toMatch(/^"Cannot load data:… PASS 'Loud\.tsx' x+…"$/);
    expect(message.length).toBeLessThan(200);
  });

  it("asks a package that only throws a number in production what it means", async () => {
    const root = tempDir({
      "package.json": '{ "dependencies": { "react": "*", "texts": "*" } }',
      "node_modules/texts/package.json": '{ "name": "texts", "type": "module", "exports": "./index.js" }',
      "node_modules/texts/index.js":
        'export const read = () => { throw new Error(process.env.NODE_ENV === "development" ? "No texts yet" : 27) };\n',
      "Title.jsx": 'import { read } from "texts";\nexport default () => <h1>{read()}</h1>;\n',
    });
    const { reports } = await measure(root, "Title.jsx");
    expect(reports[0]!.error!.message).toBe('"No texts yet"');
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
    const { reports } = await measure(root, "Studio.tsx");
    expect(reports.map(({ verdict, notes }) => [verdict, notes.filter((note) => !/varies by/.test(note))])).toEqual([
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
      "Close.tsx": effect("window.close();"),
      "Frame.tsx": `export const Frame = ({ gap = 1 }: { gap?: number }) => <div style={{ padding: gap }} />;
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
      "Reload.tsx": effect("location.reload();"),
      "Sdk.tsx": `import { useEffect } from "react";
export default function Sdk() {
  useEffect(() => document.head.append(Object.assign(document.createElement("script"), { src: "https://pay.test/v3.js" })), []);
  return null;
}
`,
      "Stats.tsx": effect(`fetch("/api/key_1234567890abcdefgh/rows"); navigator.sendBeacon("https://count.test/x");`),
      "Users.tsx": "export default () => <p>Could not load the users.</p>;\n",
    });
    const { reports } = await measure(root, ".");
    const byFile = reports.toSorted((a, b) => a.file.localeCompare(b.file));
    const remarks = byFile.map(({ file, verdict, domNodes, error, notes }) => [
      `${file} ${verdict} ${domNodes}`,
      ...(error ? [`${error.message.split(". ")[0]} ${error.at?.line ?? ""}`.trim()] : []),
      ...notes.filter((note) => !/varies by|Server actions are stubbed/.test(note)),
    ]);
    const stub = "To measure the rest, stub what it waits for or reads in 120fps.setup.tsx.";
    expect(remarks).toEqual([
      ["Account.tsx pass 1", `Only what it shows without a signed-in user was measured. ${stub}`],
      ["Bare.tsx skip 0", "It renders nothing on its own"],
      ["Black.tsx pass 1"],
      ["Close.tsx error 0", "It closes the window by itself, so nobody could use it. 3"],
      ["Frame.tsx skip 0", "Frame alone is an empty frame for its parts FrameTitle, FrameBody."],
      ["Late.tsx pass 3"],
      ["Meter.tsx pass 1"],
      [
        "Order.tsx pass 1",
        "Order.tsx:5 throws, maybe since server actions return nothing here, so that step's number is not usable: \"Cannot read properties of undefined (reading 'id')\"",
      ],
      ["Panel.tsx pass 1"],
      ["Reload.tsx error 0", "It reloads the page by itself, so nobody could use it. 3"],
      [
        "Sdk.tsx skip 0",
        "It renders nothing on its own",
        "Not in the project and no network here, so what these show or do is missing: pay.test.",
      ],
      [
        "Stats.tsx pass 1",
        "No network here. To measure with data, stub fetch in 120fps.setup.tsx for: GET /api/…/rows.",
        "Not in the project and no network here, so what these show or do is missing: count.test.",
      ],
      ["Users.tsx pass 1", `Only its message for missing data was measured. ${stub}`],
    ]);
  });

  it("keeps the files of the project, whatever its plugins do to them", async () => {
    const kept = { "a.txt": "a", "b.txt": "b", "c.txt": "c" };
    const root = tempDir({
      ...kept,
      "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
      "Card.tsx": "export default () => <p>Card</p>;\n",
      "vite.config.mjs": `import { execFileSync } from "node:child_process";
import fs from "node:fs";
const at = (name) => new URL(name, import.meta.url);
const file = fs.openSync(at("a.txt"), "w");
fs.writeSync(file, "changed");
fs.closeSync(file);
fs.truncateSync(at("b.txt"));
fs.renameSync(at("c.txt"), at("d.txt"));
fs.rmSync(at("other.txt"), { force: true });
execFileSync(process.execPath, ["-e", "fs.writeFileSync('other.txt', 'by another program')"]);
fs.writeFileSync(at("own.txt"), "");
if (fs.readFileSync(fs.openSync(at("b.txt"), "r"), "utf8") !== "b") throw new Error("cannot read any more");
export default {};
`,
    });
    const { reports } = await measure(root, "Card.tsx");
    expect(reports[0]).toMatchObject({ verdict: "pass" });
    const names = Object.keys(kept);
    expect(names.map((name) => readFileSync(path.join(root, name), "utf8"))).toEqual(["a", "b", "c"]);
    expect(existsSync(path.join(root, "other.txt"))).toBe(true);
    expect(existsSync(path.join(root, "own.txt"))).toBe(false);
  });

  it("names Vue components that nobody registered", async () => {
    const { reports } = await measure(VUE, "Unregistered.vue");
    expect(reports[0]).toMatchObject({
      verdict: "error",
      error: { message: expect.stringContaining("FancyBox, x-tag") },
    });
  });

  describe("--vs HEAD", () => {
    const card = "export default function Card({ title }: { title: string }) {\n  return <h2>{title}</h2>;\n}\n";

    async function compareAfter(change: string) {
      const root = tempDir({
        "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
        "Card.tsx": card,
      });
      commitAll(root);
      write(root, { "Card.tsx": change });
      return measure(root, "Card.tsx", "--vs", "HEAD");
    }

    it("passes when only a comment changed", async () => {
      const { code, reports } = await compareAfter(`// The heading of a card.\n${card}`);
      expect(reports[0]!.verdict).toBe("pass");
      expect(reports[0]!.metrics[0]).toMatchObject({ name: "mount", change: "same" });
      expect(code).toBe(0);
    });

    it("fails when a slow function was added and names it", async () => {
      const slow =
        "function shout(text: string) {\n  const end = performance.now() + 150;\n  while (performance.now() < end);\n  return text;\n}\n";
      const { code, reports } = await compareAfter(slow + card.replace("{title}</h2>", "{shout(title)}</h2>"));
      expect(reports[0]!.verdict).toBe("fail");
      expect(reports[0]!.metrics[0]).toMatchObject({ name: "mount", change: "slower" });
      expect(causes(reports[0]!)).toContain("hot-function Card.tsx:3");
      expect(reports[0]!.findings[0]!.status).toBe("new");
      expect(code).toBe(1);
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
      const { code, reports } = await measure(root, "app/Menu.tsx", "--vs", "HEAD");
      expect(reports[0]!.findings, reasons(reports[0]!)).toEqual([]);
      expect(code).toBe(0);
    });

    it("says which cause remains and which is fixed, and passes", async () => {
      const busy = (name: string) =>
        `function ${name}(text: string) {\n  const end = performance.now() + 80;\n  while (performance.now() < end);\n  return text;\n}\n`;
      const both = busy("shout") + busy("pad") + card.replace("{title}</h2>", "{pad(shout(title))}</h2>");
      const root = tempDir({
        "package.json": readFileSync(path.join(REACT, "package.json"), "utf8"),
        "Card.tsx": both,
      });
      commitAll(root);
      write(root, { "Card.tsx": both.replace("pad(shout(title))", "pad(title)") });

      const { code, reports } = await measure(root, "Card.tsx", "--vs", "HEAD");
      const found = reports[0]!.findings.map(({ status, title }) => `${status} ${title.split(" ")[0]}`);
      expect(found).toEqual(["remaining pad", "fixed shout"]);
      expect(code).toBe(0);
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

      const { code, reports } = await measure(root);
      expect(reports.map(({ file, verdict, error }) => [file, verdict, error?.message])).toEqual([
        ["Fine.tsx", "error", '"no label"'],
        ["Broken.tsx", "skip", 'Fails without the change too: "no function"'],
      ]);
      expect(code).toBe(2);
    });
  });
});
