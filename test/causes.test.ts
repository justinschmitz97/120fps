import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectCauses, react } from "./apps.js";
import { causes, FIXTURES, installed, lineOf, manifest, measure } from "./files.js";

const DATA =
  'const rows = Array.from({ length: 3000 }, (_, id) => ({ id, at: (id * 7919) % 3001, name: `row ${id}`, tags: ["a", `${id}`] }));\nconst ids = rows.map(({ id }) => id);\n';
const show = (call = "toRows()") => `export default function Card() {\n  return <p>{String(${call}).length}</p>;\n}\n`;
/** A slow function of the project that a component calls while rendering. */
const slow = (body: string, given = "", call?: string) =>
  `${DATA}function toRows(${given}) {\n${body}\n}\n${show(call)}`;
const HOT = "hot-function";
const ONCE = /→ Call toRows once: at the top level/;

describe.concurrent("the advice for what is slow", { timeout: 600_000 }, () => {
  it("fits what a function does, at the line that takes the time", () =>
    expectCauses(react(), {
      Formatter: [
        slow('  return rows.slice(0, 1000).map((row) =>\n    new Intl.NumberFormat("de").format(row.id));'),
        [[HOT, "new Intl", /→ Create the Intl\.NumberFormat at the top/]],
      ],
      Search: [
        slow("  return ids.map((id) =>\n    rows.find((row) => row.id === id)?.at);"),
        [[HOT, "rows.find", /→ Build a Map or Set from rows by id, keeping the first of each, once before the loop/]],
      ],
      PerItem: [
        slow("  return rows.find((row) => row.id === id).name;", "id", "ids.map(toRows)"),
        [[HOT, "rows.find", /→ If toRows runs for many items, build a Map or Set from rows by id, .* for all of them/]],
      ],
      Given: [
        slow("  return ids.map((id) => all.find((one) => one.id === id)?.at);", "all", "toRows(rows)"),
        [[HOT, "all.find", /→ If all is long, build a Map or Set from all by id/]],
      ],
      Growing: [
        slow(
          "  const seen = [];\n  for (let i = 0; i < 6000; i++) {\n    if (!seen.includes(ids[i % 3000])) seen.push(ids[i % 3000]);\n  }\n  return seen;",
        ),
        [[HOT, "seen.includes", /→ Keep a Map or Set next to seen, filled along with it/]],
      ],
      TwoValues: [slow("  return ids.map((id) => rows.find((row) => row.id >= id)?.at);"), [[HOT, "rows.find", ONCE]]],
      Text: [
        slow("  return ids.slice(0, 200).map((id) => rows.filter((row) => row.name.includes(id)).length);"),
        [[HOT, "row.name.includes", ONCE]],
      ],
      Collator: [
        slow('  return rows.toSorted((a, b) => a.name.localeCompare(b.name, "de", { numeric: true })).length;'),
        [[HOT, "localeCompare", /→ Create one Intl\.Collator/]],
      ],
      Clone: [
        slow(
          "  const own = structuredClone([rows, rows.map(String), rows.map((row) => ({ ...row }))]);\n  return own.length;",
        ),
        [[HOT, "structuredClone", /→ Copy only what is edited/]],
      ],
      Comparator: [
        `${DATA}function toRows(a, b) {\n  let sum = a.at - b.at;\n  for (let i = 0; i < 25; i++) sum += Math.sin(i * sum) / 1e9;\n  return sum;\n}\n${show("rows.toSorted(toRows)")}`,
        [[HOT, "Math.sin", /→ It compares two items for a sort/]],
      ],
    }));

  it("fits where the function runs, and names the line behind several candidates", () =>
    expectCauses(
      {
        ...react({ marked: "*", form: "*" }),
        ...installed(
          "marked",
          "export const parse = (text) => { let sum = text.length; for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7); return sum; };",
        ),
        ...installed(
          "form",
          "export const useInput = () => { let sum = 0; for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7); return { form: sum }; };",
        ),
      },
      {
        Several: [
          `${DATA}const many = Array.from({ length: 30_000 }, (_, i) => String((i * 7919) % 30_001));\nfunction toRows() {\n  const format = new Intl.NumberFormat();\n  const text = format.format(1);\n  const least = text + many.length;\n  return least + many.toSorted()[0];\n}\n${show()}`,
          [[HOT, "many.toSorted", /→ Sort many once: in a useMemo/]],
        ],
        Kept: [
          `import { useMemo } from "react";\nconst many = Array.from({ length: 30_000 }, (_, i) => String((i * 7919) % 30_001));\nexport default function Card() {\n  const sorted = useMemo(() => [...many].sort(), [many]);\n  return <p>{sorted[0]}</p>;\n}\n`,
          [[HOT, "[...many].sort", /→ Sort many once: outside of the component, where the data is loaded\.$/]],
        ],
        FirstState: [
          `import { useState } from "react";\nexport default function Card() {\n  const [rows] = useState(Array.from({ length: 3e5 }, (_, i) => i));\n  return <p>{rows.length}</p>;\n}\n`,
          [[HOT, "useState(Array", /→ This first value is made anew .* useState\(\(\) => …\)\.$/]],
        ],
        Package: [
          `import { parse } from "marked";\n${DATA}function toRows() {\n  const same = rows.slice(0, 300).map((row) => ids.find((id) => id === row.name.length));\n  return parse("a" + same.length);\n}\n${show()}`,
          [[HOT, "return parse(", ONCE]],
        ],
        Field: [
          `import { useInput } from "form";\nexport default function Card() {\n  const { form } = useInput();\n  return <p>{form}</p>;\n}\n`,
          [[HOT, "= useInput()", /→ The time is in useInput\(\), and a useMemo cannot hold a hook/]],
        ],
        Stock: [
          `import { Component } from "react";\nexport default class Stock extends Component {\n  render() {\n    let sum = 0;\n    for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7);\n    return <p>{sum}</p>;\n  }\n}\n`,
          [[HOT, "Math.sqrt", /→ Keep its last result with the input on the instance/]],
        ],
        Effect: [
          `import { useEffect } from "react";\nexport default function Card() {\n  useEffect(() => {\n    let sum = 0;\n    for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7);\n    document.body.dataset.sum = String(sum);\n  }, []);\n  return <p>Card</p>;\n}\n`,
          [[HOT, "Math.sqrt", /→ It holds up the page right after rendering/]],
        ],
        Again: [
          `import { useMemo } from "react";\nexport default function Card() {\n  const given = {};\n  const total = useMemo(() => {\n    let sum = 0;\n    for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7);\n    return given && sum;\n  }, [given]);\n  return <p>{total}</p>;\n}\n`,
          [[HOT, "Math.sqrt", /→ (Its useMemo runs again although nothing changed|It is in a useMemo already)/]],
        ],
        Clicks: [
          `import { useState } from "react";
const work = (n) => {
  let sum = n;
  for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7);
  return sum;
};
export default function Card() {
  const [total, setTotal] = useState(0);
  const add = () => {
    let left = total;
    for (let i = 0; i < 1e6; i++) left += Math.sqrt((i * left) % 7);
    setTotal(left);
  };
  return <div><button onClick={() => setTotal(work(total))}>Work</button><button onClick={add}>Add</button>{total}</div>;
}
`,
          [
            [HOT, "sum += Math.sqrt", /→ Call work once for the same input and keep the result/],
            [HOT, "left += Math.sqrt", /→ Do less on this line, .* it has to run each time\.$/],
          ],
        ],
      },
    ));

  const VUE_DATA =
    "import { computed, ref, watch } from 'vue';\nconst rows = Array.from({ length: 2000 }, (_, id) => ({ id, price: id }));\n";
  const BURN = "let sum = 0;\n  for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7);";
  it("fits Vue", () =>
    expectCauses(
      { "package.json": manifest({ vue: "*" }) },
      {
        Template: [
          `<script setup>\n${VUE_DATA}</script>\n<template>\n  <p>Prices</p>\n  <li v-for="row in rows" :key="row.id">\n    {{ new Intl.NumberFormat("de").format(row.price) }}\n  </li>\n</template>\n`,
          [[HOT, "new Intl", /→ Create the Intl\.NumberFormat at the top/]],
        ],
        Called: [
          `<script setup>\n${VUE_DATA}function toRows(n) {\n  ${BURN}\n  return sum + n;\n}\n</script>\n<template><p>{{ toRows(1) }}</p></template>\n`,
          [[HOT, "Math.sqrt", /→ The template calls toRows .* use a computed/]],
        ],
        Watched: [
          `<script setup>\n${VUE_DATA}const count = ref(0);\nconst total = ref(0);\nwatch(count, () => {\n  ${BURN}\n  total.value = sum;\n});\n</script>\n<template><button @click="count++">{{ total }}</button></template>\n`,
          [[HOT, "Math.sqrt", /→ It runs for every change it watches/]],
        ],
        Reactive: [
          `<script setup>\n${VUE_DATA}const many = ref(Array.from({ length: 30_000 }, (_, id) => ({ id, price: id })));\nconst total = computed(() => many.value.reduce((sum, row) => sum + row.price * row.id, 0));\n</script>\n<template><p>{{ total }}</p></template>\n`,
          [[HOT, "many.value.reduce", /shallowRef\(\)/]],
        ],
      },
    ));

  const HEAVY = `const end = performance.now() + 60;\nwhile (performance.now() < end);\nconst text = ["${"x".repeat(400_000)}"];\nexport const z = { object: () => text.length }; export const Table = () => text.length; export default z; export const object = () => text.length;`;
  it("names what of a large package an import could leave out", () =>
    expectCauses(
      { ...react({ big: "*" }), ...installed("big", HEAVY) },
      {
        Handler: [
          `import * as z from "big";\nexport default () => <button onClick={async () => {\n  document.title = z.object();\n}}>Save</button>;\n`,
          [["heavy-import", 'from "big"', /→ Load z once it is needed: with await import\("big"\)/]],
        ],
        Loading: [
          `import {\n  Table,\n} from "big";\nexport const width = Table();\nexport default () => <p>{width}</p>;\n`,
          [["heavy-import", 'from "big"', /→ This needs Table to show up, so move the part with it/]],
        ],
        Whole: [
          `import type { Row } from "big";\nimport * as z from "big";\nconst pick = (all) => Object.keys(all);\nexport const all = pick(z);\nexport default () => <p>{all}</p>;\n`,
          [["heavy-import", "import * as z", /→ Import what you use from "big" by name/]],
        ],
        Lookup: [
          `import * as z from "big";\nexport default ({ name = "object" }) => <p>{String(z[name])}</p>;\n`,
          [["heavy-import", 'from "big"', /→ Import the ones you show from "big" by name into an object/]],
        ],
      },
    ));

  const LIST = "const ids = Array.from({ length: 600 }, (_, id) => id);\n";
  const ROW =
    "const Row = memo(function Row({ id, onPick }) {\n  let sum = id;\n  for (let i = 0; i < 2000; i++) sum += Math.sqrt(i);\n  return <li onClick={onPick}>{sum}</li>;\n});\n";
  it("finds what makes React render for nothing", () =>
    expectCauses(
      {
        ...react({ box: "*", styled: "*" }),
        ...installed(
          "box",
          `import { createElement, useEffect, useState } from "react";
export const Box = ({ children }) => createElement("ul", null, children);
export const Item = ({ id }) => createElement("li", null, createElement("b", null, id));
export const Late = ({ children }) => { const [isOpen, setOpen] = useState(false); useEffect(() => setOpen(true), []); return createElement("ul", { title: String(isOpen) }, children()); };
export const useMountEffect = (effect) => useEffect(effect, []);`,
        ),
        ...installed(
          "styled",
          `import { createElement } from "react";\nexport const styled = { li: () => ({ children }) => createElement("li", null, children) };`,
        ),
      },
      {
        NewProp: [
          `import { memo } from "react";\nimport { Box } from "box";\n${LIST}${ROW}export default function List() {\n  return (\n    <Box>\n      {ids.map((id) => <Row key={id} id={id} onPick={() => document.title} />)}\n    </Box>\n  );\n}\n`,
          [
            [
              "wasted-renders",
              "<Row key",
              /List passes a new `onPick` each time → Make one `onPick` for all of them above the loop.*setX\(\(old\) => …\)/,
            ],
          ],
        ],
        Styled: [
          `import { styled } from "styled";\n${LIST}export default function List() {\n  const Row = styled.li\`color: red\`;\n  return <ul>{ids.map((id) => <Row key={id}>{id}</Row>)}</ul>;\n}\n`,
          [["remount", "styled.li", /→ Move this call to the top level/]],
        ],
        Provider: [
          `import { createContext, memo, useContext } from "react";\n${LIST}const Money = createContext(null);\nconst Unit = createContext(null);\nconst unit = {};\nconst Row = memo(({ id }) => <li>{useContext(Money).unit}{id}</li>);\nexport default function List() {\n  return (\n    <Unit.Provider value={unit}>\n      <input value="a" readOnly />\n      <Money value={{ unit: 1 }}>\n        {ids.map((id) => <Row key={id} id={id} />)}\n      </Money>\n    </Unit.Provider>\n  );\n}\n`,
          [["wasted-renders", "<Money value", /: Money gets a new value on every render/]],
        ],
        FromPackage: [
          `import { Item } from "box";\n${LIST}export default function List() {\n  return <ul>{ids.map((id) => <Item key={id} id={id} onPick={() => id} />)}</ul>;\n}\n`,
          [],
          ["wasted-renders FromPackage.tsx:3 Item"],
        ],
        ReadsPage: [
          `import { useEffect, useRef, useState } from "react";\n${LIST}export default function List() {\n  const box = useRef(null);\n  const [width, setWidth] = useState(0);\n  useEffect(() => setWidth(box.current.offsetWidth), []);\n  return <ul ref={box} title={width}>{ids.map((id) => <li key={id}>{width}</li>)}</ul>;\n}\n`,
          [["cascade", "useEffect(()", /→ It reads the page, so keep it, in useLayoutEffect/]],
        ],
        Mounted: [
          `import { useEffect, useState } from "react";\n${LIST}export default function List() {\n  const [isMounted, setMounted] = useState(false);\n  useEffect(() => setMounted(true), []);\n  return <ul title={String(isMounted)}>{ids.map((id) => <li key={id}>{String(isMounted)}</li>)}</ul>;\n}\n`,
          [["cascade", "useEffect(()", /→ Keep it, .* memo\(\)/]],
        ],
        Derived: [
          `import { useState } from "react";\nimport { useMountEffect } from "box";\n${LIST}export default function List() {\n  const [total, setTotal] = useState(0);\n  useMountEffect(() => {\n    setTotal(ids.length);\n  });\n  return <ul>{ids.map((id) => <li key={id}>{total}</li>)}</ul>;\n}\n`,
          [["cascade", "useMountEffect(()", /→ Compute the value .* drop this state/]],
        ],
        Always: [
          `import { useEffect, useState } from "react";\n${LIST}export default function List() {\n  const [total, setTotal] = useState(0);\n  useEffect(() => {\n    setTotal(ids.length);\n  });\n  return <ul>{ids.map((id) => <li key={id}>{total}</li>)}</ul>;\n}\n`,
          [["cascade", "useEffect(()", /→ It has no list of dependencies/]],
        ],
        OfPackage: [
          `import { Late } from "box";\n${LIST}export default function List() {\n  return <Late>{() => ids.map((id) => <li key={id}>{id}</li>)}</Late>;\n}\n`,
          [],
          ["cascade "],
        ],
      },
    ));

  const WORK = "let sum = 0;\n  for (let i = 0; i < 400_000; i++) sum += Math.sqrt((i * sum) % 7);\n";
  const drawing = (name: string) =>
    `import { createElement } from "react";\nexport function ${name}() {\n  ${WORK}  return createElement("i", null, sum);\n}\n`;
  const PACKAGES = {
    ...react({ loop: "*", tick: "*", chart: "*", map: "*", starved: "*", bus: "*" }),
    ...installed(
      "loop",
      `export function start(box) {
  let id;
  const next = () => {
  ${WORK}  box.title = sum;
    id = requestAnimationFrame(next);
  };
  next();
  return () => cancelAnimationFrame(id);
}
`,
    ),
    // About three frames per second.
    ...installed(
      "starved",
      "const { requestAnimationFrame: draw, setTimeout: wait } = window;\nwindow.requestAnimationFrame = (callback) => draw(() => wait(() => draw(callback), 300));\n",
    ),
    ...installed(
      "tick",
      "export const tasks = new Set();\nconst next = () => {\n  for (const task of tasks) task();\n  requestAnimationFrame(next);\n};\nnext();\n",
    ),
    ...installed("chart", drawing("Chart")),
    ...installed("map", drawing("Atlas")),
    ...installed("bus", 'export const join = () => window.addEventListener("resize", () => {});\n'),
  };
  const MANY = "Array.from({ length: 500 }, (_, i) => ";

  it("names what keeps running, and tells a loop from a clock, a count and a timer that ran once", () =>
    expectCauses(PACKAGES, {
      Loop: [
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
        [["idle-work", "start(box"]],
        [
          ["idle-work", "setNow("],
          ["wasted-renders", "function Example"],
        ],
      ],
      Starved: [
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
        [["idle-work", "requestAnimationFrame(next)"]],
      ],
      Clock: [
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
        [["idle-work", "setInterval("]],
      ],
      Turn: [
        `import { useEffect, useRef } from "react";
import { tasks } from "tick";
export default function Example() {
  const box = useRef(null);
  useEffect(() => {
    const turn = () => {
  ${WORK}      box.current.title = sum;
    };
    tasks.add(turn);
    return () => void tasks.delete(turn);
  }, []);
  return <p ref={box}>Turn</p>;
}
`,
        [["idle-work", "const turn"]],
        [["leak", "tasks.add"]],
      ],
    }));

  it("names what stays behind or starts itself again", () =>
    expectCauses(PACKAGES, {
      Again: [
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
        [["leak", "const ask"]],
        [
          ["leak", "    requestAnimationFrame(count"],
          ["idle-work", "    requestAnimationFrame(count"],
        ],
      ],
      Timers: [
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
  return <ul ref={box}>{${MANY}<Card key={i} n={i} />)}</ul>;
}
`,
        [["idle-work", "start(box"]],
        [["idle-work", "setText("]],
      ],
      Chat: [
        'import { useEffect } from "react";\nimport { join } from "bus";\nexport default function Chat() {\n  useEffect(() => join(), []);\n  return <p>Chat</p>;\n}\n',
        [["leak", "join()", /update that package/]],
      ],
      Resize: [
        'import { useEffect } from "react";\nexport default function Resize() {\n  useEffect(() => {\n    window.addEventListener("resize", () => {});\n  }, []);\n  return <p>Resize</p>;\n}\n',
        [["leak", "addEventListener("]],
      ],
      Bars: [
        'export default () => <div><style>{"@keyframes grow { from { width: 9px } to { width: 900px } } b { display: block; animation: grow 1s infinite }"}</style>{Array.from({ length: 500 }, (_, i) => <b key={i}>{i}</b>)}</div>;\n',
        [["idle-work", "", /→ No JavaScript runs/]],
      ],
      Spinner: [
        `import { useEffect, useRef } from "react";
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
        [["idle-work", "requestAnimationFrame(turn)", /→ It costs little, so it does not fail/]],
      ],
    }));

  it("names the one of several alike that costs the time", () =>
    expectCauses(
      PACKAGES,
      {
        Classes: [
          `import { Component } from "react";
class Prices extends Component {
  render() {
  ${WORK}    return <p>{sum}</p>;
  }
}
class Stock extends Component {
  render() {
  ${WORK.replaceAll("sum", "left")}    return <p>{left}</p>;
  }
}
export default function Example() {
  return <div><Prices /><Stock /></div>;
}
`,
          [
            ["wasted-renders", "class Prices"],
            ["wasted-renders", "class Stock"],
            [HOT, "(i * sum)"],
            [HOT, "(i * left)"],
          ],
        ],
        Same: [
          `import { memo } from "react";
const Cheap = ({ n }) => <b>{n}</b>;
const Row = ({ n }) => {
  ${WORK}  return <b>{sum + n}</b>;
};
const Cell = memo(({ n }) => {
  ${WORK}  return <b>{sum + n}</b>;
});
const Side = ({ n }) => {
  ${WORK}  return <b>{sum + n}</b>;
};
export default function Example() {
  return <div><Cheap n={0} /><Row n={1} /><Cell n={2} /><Side n={3} /></div>;
}
`,
          [
            ["wasted-renders", "const Row"],
            ["wasted-renders", "const Side"],
          ],
        ],
        Packages: [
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
          [
            [HOT, "<Chart />"],
            [HOT, "<Atlas />"],
          ],
          [
            [HOT, "<Side />"],
            ["wasted-renders", "function Side"],
          ],
        ],
        InPlace: [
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
          [["large-dom", "<Row key"]],
          [["wasted-renders", "function Row"]],
        ],
        Tabs: [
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
          [["remount", "function Framed"]],
        ],
        Wrapper: [
          `function withFrame(Inner) {
  return function Framed({ n }) {
    return <li><Inner n={n} /></li>;
  };
}
const Cell = ({ n }) => <b>{n}</b>;
export default function Example() {
  const Row = withFrame(Cell);
  return <ul>{${MANY}<Row key={i} n={i} />)}</ul>;
}
`,
          [["remount", "function Framed"]],
        ],
      },
      "mount=1,interaction=1",
    ));

  const MODULE = `export const makeRows = (count: number) => {
  let sum = 0;
  for (let i = 0; i < count; i++) sum += Math.sqrt((i * sum) % 7);
  return [sum];
};`;
  const ROW_VUE = `<script setup>
defineProps(["row", "activeId"]);
</script>
<template><li :class="{ active: row.id === activeId }"><b>{{ row.name }}</b> <i>{{ row.id }}</i></li></template>
`;
  const ROWS = "Array.from({ length: 3000 }, (_, id) => ({ id, name: `row ${id}`, at: { x: id } }))";
  it("names what is slow in Vue, or that no single cause is", () =>
    expectCauses(
      {
        "package.json": manifest({ vue: "*", store: "*", tables: "*" }),
        ...installed(
          "store",
          'import { ref, watch } from "vue";\nexport function useStore(first, deep) {\n  const data = ref(first);\n  watch(data, () => {}, { deep });\n  return data;\n}\n',
        ),
        ...installed(
          "tables",
          `import { Teleport, h } from "vue";
export const Table = () => h(Teleport, { to: "body" }, Array.from({ length: 700 }, (_, i) => h("p", { key: i }, Array.from({ length: 9 }, () => h("b", i)))));
`,
        ),
        "data.ts": MODULE,
        "Row.vue": ROW_VUE,
      },
      {
        Watch: [
          `<script setup>
import { reactive, ref, watch } from "vue";
const state = reactive({ open: [], rows: ${ROWS} });
const count = ref(0);
watch(state, () => count.value++, { deep: true });
</script>
<template><button @click="state.open.push(1)">Open {{ count }}</button></template>
`,
          [[HOT, "watch(state", /^The deep watcher in Watch\.vue is slow/]],
        ],
        Deep: [
          `<script setup>
import { reactive, watch } from "vue";
import { useStore } from "store";
const filter = reactive({ text: "" });
watch(filter, () => {}, { deep: true });
const rows = useStore(Array.from({ length: 3000 }, (_, id) => ({ id, at: { x: id } })), true);
</script>
<template><button @click="rows.push({})">Add {{ rows.length }}</button></template>
`,
          [],
          [HOT],
        ],
        Spin: [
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
          [
            [
              "leak",
              "  requestAnimationFrame(spin);\n});",
              /^Every mount leaves a requestAnimationFrame loop behind → In onUnmounted, call cancelAnimationFrame\(\)/,
            ],
          ],
        ],
        Once: [
          `<script setup lang="ts">
import { onMounted, ref } from "vue";
import { makeRows } from "./data";
onMounted(() => document.title);
const rows = ref(makeRows(1_000_000));
</script>
<template><p>{{ rows.length }}</p></template>
`,
          [[HOT, "data.ts | sum +=", /→ It runs before the component shows/]],
        ],
        Longer: [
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
          [["large-dom", '<button v-for="row in']],
        ],
        NewProp: [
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
          [["wasted-renders", ":active-id", /:active="row\.id === activeId"/]],
        ],
        Keyed: [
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
          [["remount", "<li v-for"]],
        ],
        Page: [
          '<script setup>\nimport * as tables from "tables";\n</script>\n<template>\n  <Teleport to="body"><p>Menu</p></Teleport>\n  <component :is="tables.Table" />\n</template>\n',
          [["large-dom", ""]],
        ],
      },
    ));

  it.each([
    [
      "of a page",
      path.join(FIXTURES, "cli/ids"),
      [
        ["Nested.tsx", "remount", "const Item ="],
        ["Keys.tsx", "remount", "<Item key="],
        ["Unkeyed.tsx", "remount", "<li>"],
        ["Thrash.tsx", "layout-thrash", "item.offsetWidth"],
        ["Styles.tsx", "style-injection", "insertRule"],
        ["Superlinear.tsx", "superlinear", "names.filter("],
      ],
    ],
    [
      "of an interaction",
      path.join(FIXTURES, "react"),
      [
        ["Rows.tsx", "wasted-renders", "function Row("],
        ["Search.tsx", "hot-function", "Math.sqrt"],
        ["Board.tsx", "hot-function", "Math.sqrt"],
        ["Huge.tsx", "large-dom", ""],
      ],
    ],
    ["of an update that never ends", path.join(FIXTURES, "react"), [["Retry.tsx", "hang", "for (;;)"]]],
  ])("fails for the causes %s and points at their lines", async (_, folder, expected) => {
    const files = expected.map(([file]) => file!);
    const { code, reports, output } = await measure(folder, ...files, "--budget", "mount=1,update=1,interaction=30");
    const said = reports.flatMap((report) => [report.verdict, ...causes(report)]);
    const wanted = expected.map(([file, id, text]) => `${id} ${file}:${lineOf(path.join(folder, file!), text!)}`);
    expect(said, output).toEqual(expect.arrayContaining(["fail", ...wanted]));
    expect(code, output).toBe(1);
  });

  // Each cause sits this many lines below the text.
  it.each([
    // Of the four controls only the two slowest are searched, and the slow export counts less than a failing mount.
    [
      "exceptions first, then what makes a metric fail, each by milliseconds",
      "Order.tsx",
      [
        ["error", "throw new", 0],
        ["hot-function", "function sumAll(", 2],
        ["hot-function", "function sumSome(", 2],
        ["hot-function", "function exportAll(", 2],
        ["hot-function", "function printAll(", 2],
      ],
    ],
    [
      "hangs before what makes a metric fail, and leaks before the rest",
      "Ranking.tsx",
      [
        ["hang", "for (;;)", 0],
        ["hot-function", "+ 20;", 1],
        ["leak", "addEventListener", 0],
        ["hot-function", "+ 40;", 1],
      ],
    ],
  ] as const)("lists %s", async (_, file, expected) => {
    const folder = path.join(FIXTURES, "cli/ids");
    // No click is over its budget.
    const { reports, output } = await measure(folder, file, "--budget", "mount=1,update=1,interaction=99999");
    const ranked = expected.map(
      ([id, text, below]) => `${id} ${file}:${lineOf(path.join(folder, file), text) + below}`,
    );
    // A slow machine can add a small cause of its own.
    const listed = causes(reports[0]!).filter((cause) => ranked.includes(cause));
    expect(listed, output).toEqual(ranked);
  });
});
