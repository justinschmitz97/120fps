import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectCauses, react, type Case, EVERY_CAUSE, describeCauses, VUE, working } from "./apps.js";
import { causes, driving, FIXTURES, installed, lineOf, manifest, measure, reportsOf, run, tempDir } from "./files.js";

const HOT = "hot-function";

/** The next run may be a quarter slower or faster, so it takes a few until one ends just within what they mostly take. */
async function justWithin(root: string, file: string) {
  const totals: number[] = [];
  for (let budget = 1000; ;) {
    const { reports, output } = await measure(root, file, "--budget", `mount=${budget},update=1000`);
    const { total } = reports[0]!.metrics[0]!;
    totals.push(total);
    if (totals.length > 9 || (total <= budget && total > budget * 0.85)) return { ...reports[0]!, output };
    budget = totals.toSorted((a, b) => a - b)[totals.length >> 1]! * 1.07;
  }
}

describe.concurrent("the cause of a cost", { timeout: 600_000 }, () => {
  const WORK = "let sum = 0;\n  for (let i = 0; i < 400_000; i++) sum += Math.sqrt((i * sum) % 7);\n";
  const drawing = (name: string) =>
    `import { createElement } from "react";\nexport function ${name}() {\n  ${WORK}  return createElement("i", null, sum);\n}\n`;
  const PACKAGES = {
    ...react({ loop: "*", tick: "*", chart: "*", map: "*", starved: "*", bus: "*", sheet: "*" }),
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
    ...installed(
      "sheet",
      'const { sheet } = document.head.appendChild(document.createElement("style"));\nexport function paint() {\n  for (let i = 0; i < 300; i++) sheet.insertRule(`.r${i} { color: red }`);\n}\n',
    ),
    ...installed("bus", 'export const join = () => window.addEventListener("resize", () => {});\n'),
  };
  const MANY = "Array.from({ length: 500 }, (_, i) => ";

  const inTemplate = (markup: string) =>
    `<script setup>\nimport { Chart } from "chart";\n</script>\n<template>\n  <div>\n${markup}  </div>\n</template>\n`;
  const VUE_CHART = `import { h } from "vue";\nexport const Chart = {\n  setup: () => () => {\n  ${WORK}  return h("i", sum);\n  },\n};\n`;
  describeCauses(
    { ...VUE, ...installed("chart", VUE_CHART) },
    EVERY_CAUSE,
    "never says so for a Vue component either",
    {
      "an element with and without something next to it": {
        Alone: [
          inTemplate("    <Chart />\n"),
          [["hot-function", "<Chart", /→ This <Chart> is all its component shows/]],
        ],
        Beside: [
          inTemplate("    <p>Sales</p>\n    <Chart />\n"),
          [["hot-function", "<Chart", /→ Render <Chart> only once it is in view or open/]],
        ],
      },
    },
  );

  const WRAPPERS = {
    ...PACKAGES,
    ...installed(
      "chart",
      `${drawing("Chart")}export const Mark = () => createElement("i");\nexport { Chart as Row };\nexport const Parts = { Root: Chart };\n`,
    ),
    "Icon.tsx": 'import { Mark } from "chart";\nexport const Icon = () => <Mark />;\n',
    "Plot.tsx": 'import { Parts as Drawn } from "chart";\nexport const Plot = () => <p><Drawn.Root /></p>;\n',
  };
  describeCauses(WRAPPERS, EVERY_CAUSE, "never says to render later what is all of a component", {
    "an element with and without something next to it": {
      Alone: [
        `import { Chart } from "chart";\nexport default function Alone() {\n  return (\n    <div>\n      <Chart />\n    </div>\n  );\n}\n`,
        [
          [
            "hot-function",
            "<Chart",
            /→ This <Chart> is all its component shows, so it cannot wait: give it less to show/,
          ],
        ],
      ],
      Placing: [
        `import { Row } from "chart";\nexport default () => (\n  <Row>\n    <p>Sales</p>\n  </Row>\n);\n`,
        [
          [
            "hot-function",
            "<Row",
            /→ This <Row> is all .*: lay it out with a <div> and CSS instead of <Row>, and show/,
          ],
        ],
      ],
      Framed: [
        `import { Chart, Row } from "chart";\nexport default () => <Chart><Row /></Chart>;\n`,
        [["hot-function", "<Chart", /: give it less to show/]],
        [["hot-function", "<Chart", /<div>/]],
      ],
      Beside: [
        `import { Chart } from "chart";\nexport default ({ rows = [1] }) => (\n  <div>\n    <p>{rows.length}</p>\n    <Chart data={rows} />\n  </div>\n);\n`,
        [["hot-function", "<Chart", /→ Render <Chart> only once it is in view or open, or pass it less in data\./]],
      ],
    },
    "the one of several files around it that the page shows the most of": {
      Wrapped: [
        `import { Icon } from "./Icon";\nimport { Plot } from "./Plot";\nexport default () => (\n  <div>\n    <Icon />\n    <Plot />\n  </div>\n);\n`,
        [["hot-function", "<Plot", /→ Render <Plot> only once it is in view or open/]],
      ],
    },
  });

  describeCauses(PACKAGES, EVERY_CAUSE, "names what keeps running: a loop, a clock, a count, a timer", {
    "a loop, even of a library that starves it": {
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
        [["idle-work", "requestAnimationFrame(next)", /→ Do less in next\(\) each time/]],
      ],
    },
    "a clock, a count and a timer that ran once": {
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
      Poll: [
        `import { useEffect, useRef } from "react";
export default function Example() {
  const box = useRef(null);
  useEffect(() => {
    const look = () => {
      ${working(40)}
      box.current.title = Math.random();
    };
    const id = setInterval(look, 120);
    return () => clearInterval(id);
  }, []);
  return <p ref={box}>Poll</p>;
}
`,
        [["idle-work", "setInterval(look"]],
      ],
    },
  });

  it("sees work that no timer starts, however long its pauses are", () => {
    const starting = (start: string, before = "") => `import { useEffect } from "react";
${before}export default function Example() {
  useEffect(() => {
    let isOver = false;
    const work = () => {
      ${working(60)}
      if (!isOver) next();
    };
    let next = () => {};
    let worker;
    ${start}
    return () => {
      isOver = true;
      worker?.terminate();
    };
  }, []);
  return <p>Work</p>;
}
`;
    const idle = (start: string, says = /./, before = ""): Case => [starting(start, before), [["idle-work", "", says]]];
    // The page only loads once it posts: on a busy machine, it may start after the look at what nobody touches.
    // It waits for the page each time, or a slow one would never get done with its messages.
    const WORKER = `const running = new Worker(URL.createObjectURL(new Blob(["let id; onmessage = () => (clearTimeout(id), (id = setTimeout(() => postMessage(1), 90))); onmessage()"])));
await new Promise((first) => (running.onmessage = first));\n`;
    return expectCauses(react(), {
      Worker: idle("next = () => running.postMessage(1);\n    running.onmessage = work;\n    next();", /./, WORKER),
      Task: idle("next = () => void scheduler.postTask(work, { delay: 70 });\n    next();"),
      // Without a pause it is busy for all that a loaded machine leaves it, and never for more than a second.
      Spare: idle("next = () => void requestIdleCallback(work);\n    next();", /busy for (\d{3}|1000) ms/),
    });
  });

  describeCauses(PACKAGES, EVERY_CAUSE, "names what stays behind or starts itself again", {
    "what starts itself again": {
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
      // What runs most often is not the culprit, so more than one timer has to be stopped.
      Behind: [
        `import { useEffect, useRef } from "react";
export default function Behind() {
  const box = useRef(null);
  useEffect(() => {
    const tick = setInterval(() => {}, 20);
    const look = () => {
      ${working(40)}
      box.current.title = Math.random();
    };
    const id = setInterval(look, 120);
    return () => (clearInterval(tick), clearInterval(id));
  }, []);
  return <p ref={box}>Behind</p>;
}
`,
        [["idle-work", "setInterval(look"]],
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
    },
    "what stays behind after unmounting": {
      Chat: [
        'import { useEffect } from "react";\nimport { join } from "bus";\nexport default function Chat() {\n  useEffect(() => join(), []);\n  return <p>Chat</p>;\n}\n',
        [["leak", "join()", /update that package/]],
      ],
      Resize: [
        'import { useEffect } from "react";\nexport default function Resize() {\n  useEffect(() => {\n    window.addEventListener("resize", () => {});\n  }, []);\n  return <p>Resize</p>;\n}\n',
        [["leak", "addEventListener("]],
      ],
      // React starts the effect from elsewhere when it renders again first, as it also does on a busy machine.
      Rerendered: [
        `import { useEffect, useLayoutEffect, useState } from "react";
let mounts = 0;
export default function Rerendered() {
  const [isOdd, setOdd] = useState(false);
  useLayoutEffect(() => setOdd(mounts++ % 2 === 1), []);
  useEffect(() => window.addEventListener("scroll", () => {}), []);
  return <p>{String(isOdd)}</p>;
}
`,
        [["leak", "addEventListener("]],
      ],
      Bars: [
        'export default () => <div><style>{"@keyframes grow { from { width: 9px } to { width: 900px } } b { display: block; animation: grow 1s infinite }"}</style>{Array.from({ length: 1500 }, (_, i) => <b key={i}>{i}</b>)}</div>;\n',
        [["idle-work", "", /→ No JavaScript runs/]],
      ],
      // The browser takes the id as a string, too.
      Strung: [
        `import { useEffect } from "react";
export default function Strung() {
  useEffect(() => {
    const id = String(setInterval(() => {}, 1000));
    return () => clearInterval(id);
  }, []);
  return <p>Strung</p>;
}
`,
        [],
        ["leak"],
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
    },
  });

  it("names a page of 2,000 nodes as large, also where it is within its budget", () =>
    expectCauses(
      react(),
      {
        Table: [
          `export default () => <ul>{${MANY}<li key={i}><b>{i}</b><i /><u /></li>)}</ul>;\n`,
          [["large-dom", "<li key"]],
        ],
      },
      "mount=1000,update=1000",
    ));

  describeCauses(PACKAGES, "mount=1,interaction=1", "names the one of several alike that costs the time", {
    "a component among several alike": {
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
  return <nav>{Array.from({ length: 100 }, (_, i) => <a key={i}><b>{i}</b></a>)}</nav>;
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
    },
    "a style sheet written again and again": {
      Chips: [
        `import { useInsertionEffect } from "react";
function Chip({ i }) {
  useInsertionEffect(() => {
    document.head.appendChild(document.createElement("style")).textContent = \`.chip-\${i} { color: hsl(\${i} 50% 40%); }\`;
  });
  return <span className={\`chip-\${i}\`}>{i}</span>;
}
export default function Example() {
  return <div>{Array.from({ length: 300 }, (_, i) => <Chip key={i} i={i} />)}</div>;
}
`,
        [["style-injection", "document.head"]],
      ],
      Themed: [
        `import { useLayoutEffect, useRef } from "react";
function Box({ i }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const color = \`hsl(\${i} 50% 40%)\`;
    // Once would be hardly more than a tenth of the time, from which on it is named.
    for (let shade = 0; shade < 40; shade++) ref.current.textContent = \`.box-\${i} { color: \${color}; }\`;
  });
  return <div className={\`box-\${i}\`}><style ref={ref} />{i}</div>;
}
export default function Example() {
  return <div>{Array.from({ length: 700 }, (_, i) => <Box key={i} i={i} />)}</div>;
}
`,
        [["style-injection", "ref.current.textContent"]],
      ],
      Held: [
        `import { useLayoutEffect, useRef } from "react";
const text = {
  toString() {
  ${WORK}    return \`.held { order: \${Math.round(sum) % 9}; }\`;
  },
};
export default function Example() {
  const ref = useRef(null);
  useLayoutEffect(() => {
    ref.current.textContent = text;
  });
  return <p className="held"><style ref={ref} />Held</p>;
}
`,
        [[HOT, "useLayoutEffect(() =>"]],
        [["style-injection", ""]],
      ],
      Library: [
        `import { useLayoutEffect } from "react";
import { paint } from "sheet";
export default function Example() {
  useLayoutEffect(paint);
  return <p>Painted</p>;
}
`,
        [],
        [["style-injection", ""]],
      ],
    },
    "what renders in place, in tabs or behind a wrapper": {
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
  });

  it("claims no more for a cause than the step takes, whatever else the same function made", async () => {
    const make = `const make = (tag) => function Made({ n }) {\n  ${WORK}  return createElement(tag, null, sum + n);\n};\n`;
    const names = ["Bold", "Item", "Mark"];
    const made = names.map((name) => `export const ${name} = make("${name === "Item" ? "i" : "b"}");\n`).join("");
    const all = names.map((name) => `<${name} n={1} />`).join("");
    const imported = `import { createElement } from "react";\n${make}${made}`;
    const root = tempDir({
      ...react({ kit: "*" }),
      ...installed("kit", imported),
      "OfPackage.tsx": `import { ${names} } from "kit";\nexport default () => <div>${all}</div>;\n`,
      "OfProject.tsx": `${imported}export default () => <div>${all}</div>;\n`,
    });
    const { reports, output } = await measure(root, "OfPackage.tsx", "OfProject.tsx", "--budget", "mount=1,update=1");
    const claimed = reports.map(({ file, metrics, findings }) => {
      const { total } = metrics.find(({ name }) => name === "update")!;
      const { ms } = findings.find(({ id }) => id === "wasted-renders")!;
      return `${file} ${ms > total ? "more than all" : ms > total / 2 ? "most" : "a part"}`;
    });
    // One of the three of a project is a cause by itself.
    expect(claimed.sort(), output).toEqual(["OfPackage.tsx most", "OfProject.tsx a part"]);
  });

  it("names the causes of what is just within its budget, since the next run may be over it", async () => {
    const parts = ["First", "Second", "Third", "Fourth"];
    const slow = parts.map(
      (name) => `const ${name} = () => {\n  ${WORK.replace("400_000", "100_000")}  return <i>{sum}</i>;\n};\n`,
    );
    const root = tempDir({
      ...react(),
      "Parts.tsx": `${slow.join("")}export default () => <div>${parts.map((name) => `<${name} />`).join("")}</div>;\n`,
    });
    const { reports, output } = await measure(root, "Parts.tsx", "--budget", "mount=1000,update=1000");
    expect(reports[0]!.findings, output).toEqual([]);
    const close = await justWithin(root, "Parts.tsx");
    const found = close.findings.map(({ metric, title }) => `${metric} ${title}`);
    // Each takes a quarter, and on a busy machine one of them may fall below what is worth a line.
    expect(found.length, close.output).toBeGreaterThan(1);
    expect(parts.map((name) => `mount ${name} is slow`)).toEqual(expect.arrayContaining(found));
  });

  it("lets no cause decide the verdict of what is just within its budget", async () => {
    const root = tempDir({
      ...react(),
      "Rules.tsx": `import { useLayoutEffect } from "react";
const sheet = document.head.appendChild(document.createElement("style")).sheet;
const addRules = () => {
  for (let i = 0; i < 200; i++) sheet.insertRule(\`.r\${i} { color: rgb(\${i}, 0, 0) }\`);
};
export default function Rules() {
  ${WORK}  useLayoutEffect(addRules, []);
  return <p>{sum}</p>;
}
`,
    });
    const { verdict, findings, output } = await justWithin(root, "Rules.tsx");
    const ids = findings.map(({ id }) => id);
    expect([verdict, ids[0], ids.includes("style-injection")], output).toEqual(["pass", "hot-function", false]);
  });

  const LIBRARY_LISTS = {
    ...PACKAGES,
    "package.json": manifest({ react: "*", kit: "*", chart: "*" }),
    ...installed(
      "kit",
      `import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
const Text = ({ children }) => h("b", null, h("i", null, children));
const Wrapper = ({ children }) => h("li", null, h(Text, null, children));
const MenuItem = ({ item }) => h(Wrapper, null, h(Text, null, item));
export function Menu({ items }) {
  const [isOpen, open] = useState(false);
  const show = () => {
    open(!isOpen);
    // Like the wave that spreads from a button of antd.
    setTimeout(() => createRoot(document.body.appendChild(document.createElement("div"))).render(h("i")));
  };
  return h("div", null, h("button", { onClick: show }, "Open"), isOpen && h("ul", null, items.map((item) => h(MenuItem, { key: item, item }))));
}
const SelectItem = ({ children }) => h(Wrapper, null, h(Text, null, children));
export const Select = {
  Root: ({ children }) => h("div", null, h("button", null, "Choose"), children),
  Content: ({ children }) => h("ul", { hidden: true }, children),
  Item: SelectItem,
};
`,
      { type: "module", exports: { types: "./index.d.ts", default: "./index.js" } },
    ),
    "node_modules/kit/index.d.ts": `type Component<P> = (props: P & { children?: any }) => any;
export declare const Menu: Component<{ items: number[]; virtual?: boolean }>;
export declare const Select: { Root: Component<{ lazyMount?: boolean; keepMounted?: boolean }>; Content: Component<{}>; Item: Component<{}> };
`,
  };
  describeCauses(LIBRARY_LISTS, "mount=1,interaction=1", "names a long list of a library, and the prop against it", {
    "what a list draws while it is closed or out of view": {
      Opens: [
        `import { Menu } from "kit";
const items = Array.from({ length: 250 }, (_, i) => i);
export default function Example() {
  return (
    <section>
      <Menu items={items} />
    </section>
  );
}
`,
        [["large-dom", "<Menu items", /^250 <MenuItem> at once .* <Menu> can do that itself: see its prop virtual\.$/]],
      ],
      Elsewhere: [
        `import { Menu } from "kit";
const rows = Array.from({ length: 1000 }, (_, i) => i);
export default () => <section><Menu items={[1, 2]} /><ul>{rows.map((row) => <li key={row}><b>{row}</b></li>)}</ul></section>;
`,
        [["large-dom", "export default", /find in page then only reaches those\.$/]],
      ],
      Html: [
        `const chapters = Array.from({ length: 110 }, (_, i) => i);
const html = Array.from({ length: 700 }, () => "<p>" + "Lorem ipsum dolor ".repeat(60) + "</p>").join("");
export default () => <div><ul>{chapters.map((one) => <li key={one}>{one}</li>)}</ul><article dangerouslySetInnerHTML={{ __html: html }} /></div>;
`,
        [],
        [["large-dom", "export default"]],
      ],
      Native: [
        `const cities = Array.from({ length: 2000 }, (_, i) => i);
export default () => <select>{cities.map((city) => <option key={city}>{city}</option>)}</select>;
`,
        [["large-dom", "export default", /→ Render only the rows in view/]],
      ],
      Kept: [
        `import { Select } from "kit";
const items = Array.from({ length: 250 }, (_, i) => <Select.Item key={i}>{i}</Select.Item>);
export default () => <Select.Root keepMounted><Select.Content>{items}</Select.Content></Select.Root>;
`,
        [["large-dom", "", /<Select\.Root> draws them only because of its prop keepMounted: leave it out\.$/]],
      ],
    },
    "a long list that is closed, and what stands beside it": {
      Closed: [
        `import { Select } from "kit";
export default function Example() {
  return (
    <Select.Root>
      <Select.Content>
        {Array.from({ length: 250 }, (_, i) => (
          <Select.Item key={i}>{i}</Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}
`,
        [
          [
            "large-dom",
            "<Select.Item",
            /→ They are not to be seen yet: .* <Select\.Root> .* see its prop lazyMount\.$/,
          ],
        ],
      ],
      Beside: [
        `import { Chart } from "chart";
export default function Example() {
  return (
    <main>
      <ul>{Array.from({ length: 150 }, (_, i) => <li key={i}>{i}</li>)}</ul>
      {[1, 2, 3, 4, 5].map((n) => <Chart key={n} />)}
    </main>
  );
}
`,
        [[HOT, "<Chart key"]],
        ["large-dom"],
      ],
    },
  });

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
  const VUE_STORES = {
    "package.json": manifest({ vue: "*", store: "*", tables: "*" }),
    ...installed(
      "store",
      'import { ref, watch } from "vue";\nexport function useStore(first, deep) {\n  const data = ref(first);\n  watch(data, () => {}, { deep });\n  return data;\n}\n',
    ),
    ...installed(
      "tables",
      `import { Teleport, h } from "vue";
export const Table = () => h(Teleport, { to: "body" }, Array.from({ length: 250 }, (_, i) => h("p", { key: i }, Array.from({ length: 9 }, () => h("b", i)))));
`,
    ),
    "data.ts": MODULE,
    "Row.vue": ROW_VUE,
  };
  describeCauses(VUE_STORES, EVERY_CAUSE, "names what is slow in Vue, or that no single cause is", {
    "watchers and deep reactivity": {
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
      Ranks: [
        `<script setup lang="ts">
const props = defineProps<{ rows: { name: string; score: number }[] }>();
function rankOf(row: { name: string }) {
  return [...props.rows].sort((a, b) => a.score - b.score).findIndex((one) => one.name === row.name);
}
</script>
<template><ol><li v-for="row in rows" :key="row.name">{{ rankOf(row) }}</li></ol></template>
`,
        [["superlinear", "return [...props.rows]", /mostly in rankOf/]],
      ],
      // Laying out the texts takes longer than the ranks, and as much longer as there are more rows.
      Hidden: [
        `<script setup lang="ts">
const props = defineProps<{ rows: { name: string; score: number }[] }>();
function rankOf(row: { name: string }) {
  return [...props.rows].sort((a, b) => a.score - b.score).findIndex((one) => one.name === row.name);
}
</script>
<template><ol><li v-for="row in rows" :key="row.name"><p style="visibility: hidden; width: 90px">{{ "a word ".repeat(60) }}</p>{{ rankOf(row) }}</li></ol></template>
`,
        [["superlinear", "return [...props.rows]", /mostly in rankOf/]],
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
    },
    "renders that one change or one prop causes": {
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
const rows = ${ROWS}.slice(0, 1700);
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
const rows = ${ROWS}.slice(0, 600);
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
const rows = ${ROWS}.slice(0, 300);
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
  });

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

  const LIST = "const ids = Array.from({ length: 600 }, (_, id) => id);\n";
  const ROW =
    "const Row = memo(function Row({ id, onPick }) {\n  let sum = id;\n  for (let i = 0; i < 2000; i++) sum += Math.sqrt(i);\n  return <li onClick={onPick}>{sum}</li>;\n});\n";
  const BOXES = {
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
  };
  it("does not take a machine that gets slower meanwhile for a cost that grows", async () => {
    const root = tempDir({
      ...react(),
      "List.tsx": `let isSlow = false;
export default function List({ items }: { items: string[] }) {
  isSlow ||= items.length === 800;
  let sum = 0;
  for (let i = 0; i < items.length * (isSlow ? 10_000 : 1000); i++) sum += Math.sqrt((i * sum) % 7);
  return <ul title={String(sum > 0)}>{items.map((item, at) => <li key={at}>{item}</li>)}</ul>;
}
`,
    });
    const { reports, output } = await measure(root, "List.tsx");
    expect(reports[0]!.scaling, output).toMatchObject({ prop: "items", growth: "linear" });
  });

  it("does not take a moment in which the machine stands still for a cost that grows", async () => {
    const root = tempDir({
      ...react(),
      "List.tsx": `let drawn = 0;
export default function List({ items }: { items: string[] }) {
  const isStill = items.length === 800 && ++drawn === 2;
  let sum = 0;
  for (let i = 0; i < items.length * (isStill ? 15_000 : 5000); i++) sum += Math.sqrt((i * sum) % 7);
  return <ul title={String(sum > 0)}>{items.map((item, at) => <li key={at}>{item}</li>)}</ul>;
}
`,
    });
    const { reports, output } = await measure(root, "List.tsx");
    expect(reports[0]!.scaling, output).toMatchObject({ prop: "items", growth: "linear" });
  });

  it("counts rows that a new key rebuilds in place with all that the browser does for them", async () => {
    const row =
      "const Row = memo(({ row }) => <li><b>{row.id}</b> <i>row</i></li>);\nconst rows = ids.map((id) => ({ id }));\n";
    const root = tempDir({
      ...react(),
      "List.jsx": `import { memo } from "react";\nlet last = 0;\n${LIST}${row}export default function List() {\n  last++;\n  return <ul>{rows.map((row) => <Row key={\`${"${last}-${row.id}"}\`} row={row} />)}</ul>;\n}\n`,
    });
    const { reports, output } = await measure(root, "List.jsx", "--budget", EVERY_CAUSE);
    const rebuilt = reports[0]!.findings.find(({ id }) => id === "remount");
    const total = reports[0]!.metrics.find(({ name }) => name === rebuilt?.metric)?.total ?? 0;
    expect((rebuilt?.ms ?? 0) / total, output).toBeGreaterThan(0.7);
  });

  it("names an effect that renders again where the frame in between comes too late", async () => {
    const root = tempDir({
      ...react(),
      "List.jsx": `import { useEffect, useState } from "react";\n${LIST.replace("600", "200")}export default function List() {\n  const [isMounted, setMounted] = useState(false);\n  useEffect(() => setMounted(true), []);\n  return <ul>{ids.map((id) => <li key={id}>{String(isMounted)}</li>)}</ul>;\n}\n`,
    });
    // At 60 frames per second both renders are done before the next one.
    const late = driving("", "", "options.args = options.args.filter((flag) => !/frame-rate|vsync/.test(flag));");
    const { reports, output } = reportsOf(await run(root, ["List.jsx", "--budget", EVERY_CAUSE, "--json"], late));
    expect(causes(reports[0]!), output).toContain("cascade List.jsx:5");
  });

  describeCauses(BOXES, EVERY_CAUSE, "finds what makes React render for nothing", {
    "a new value from above or from a package": {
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
        `import { createContext, memo, useContext } from "react";\n${LIST.replace("600", "3000")}const Money = createContext(null);\nconst Unit = createContext(null);\nconst unit = {};\nconst Row = memo(({ id }) => <li>{useContext(Money).unit}{id}</li>);\nexport default function List() {\n  return (\n    <Unit.Provider value={unit}>\n      <input value="a" readOnly />\n      <Money value={{ unit: 1 }}>\n        {ids.map((id) => <Row key={id} id={id} />)}\n      </Money>\n    </Unit.Provider>\n  );\n}\n`,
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
    },
    "what a mount, a derived value or a key renders anew": {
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
      NewKey: [
        `${LIST}export default function List() {\n  return (\n    <ul>\n      {ids.map((id) => <li key={\`\${id}-\${Math.random()}\`}>{id}</li>)}\n    </ul>\n  );\n}\n`,
        [["remount", "<li key", /→ Use a key that belongs to the item/]],
        ["wasted-renders "],
      ],
      KeptKeys: [
        `import { useMemo } from "react";\nlet last = 0;\nconst uniqueId = () => ++last;\nexport default function List() {\n  const rows = useMemo(() => [1, 2, 3].map((n) => <li key={uniqueId()}>{n}</li>), []);\n  return <ul>{rows}</ul>;\n}\n`,
        [],
        ["remount "],
      ],
      MissingId: [
        `${LIST}export default function List() {\n  return <ul>{ids.map((id) => <li key={id ?? Math.random()}>{id}</li>)}</ul>;\n}\n`,
        [],
        ["remount "],
      ],
      OfPackage: [
        `import { Late } from "box";\n${LIST}export default function List() {\n  return <Late>{() => ids.map((id) => <li key={id}>{id}</li>)}</Late>;\n}\n`,
        [],
        ["cascade "],
      ],
    },
  });
});
