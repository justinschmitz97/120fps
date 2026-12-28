import { describe, it } from "vitest";
import { expectCauses, react, EVERY_CAUSE, describeCauses } from "./apps.js";
import { installed, manifest } from "./files.js";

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
          "  const seen = [];\n  for (let i = 0; i < 30_000; i++) {\n    if (!seen.includes(ids[i % 3000])) seen.push(ids[i % 3000]);\n  }\n  return seen;",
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

  const SLOW_LIBRARIES = {
    ...react({ marked: "*", form: "*" }),
    ...installed(
      "marked",
      "export const parse = (text) => { let sum = text.length; for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7); return sum; };",
    ),
    ...installed(
      "form",
      "export const useInput = () => { let sum = 0; for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7); return { form: sum }; };",
    ),
  };
  // A stand-in for the React Compiler, which moves a function into a variable of its own like this.
  const COMPILED = {
    ...react({ next: "*", "babel-plugin-react-compiler": "*" }),
    "next.config.js": "module.exports = { reactCompiler: true };",
    "node_modules/babel-plugin-react-compiler/package.json": "{}",
    "node_modules/@babel/core/package.json": `{ "main": "index.js" }`,
    "node_modules/@babel/core/index.js": `exports.transformAsync = async (code) => ({ code: code.replace("useEffect(() =>", "let t1; useEffect(t1 = () =>"), map: null });`,
  };
  describeCauses(COMPILED, EVERY_CAUSE, "calls a function as the source does, not as the compiler left it", {
    "an effect": {
      Card: [
        `import { useEffect } from "react";\nexport default function Card() {\n  useEffect(() => {\n    let sum = 0;\n    for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7);\n    document.body.dataset.sum = String(sum);\n  }, []);\n  return <p>Card</p>;\n}\n`,
        [["hot-function", "Math.sqrt"]],
        [["hot-function", "Math.sqrt", /^t1 /]],
      ],
    },
  });

  describeCauses(SLOW_LIBRARIES, EVERY_CAUSE, "fits where the function runs, and names the line behind candidates", {
    "a function that runs in several places": {
      Several: [
        `${DATA}const many = Array.from({ length: 30_000 }, (_, i) => String((i * 7919) % 30_001));\nfunction toRows() {\n  const format = new Intl.NumberFormat();\n  const text = format.format(1);\n  const least = text + many.length;\n  return least + many.toSorted()[0];\n}\n${show()}`,
        [[HOT, "many.toSorted", /→ Sort many once: in a useMemo/]],
      ],
      After: [
        `const text = "row 1,".repeat(200_000);\nexport default function Card() {\n  const format = new Intl.NumberFormat("en");\n  const size = text.replaceAll("1", "2").split(",").join(";").length;\n  return <p>{format.format(size)}</p>;\n}\n`,
        [[HOT, "const size", /→ Move the slow part of Card/]],
        [[HOT, "new Intl"]],
      ],
      Kept: [
        `import { useMemo } from "react";\nconst many = Array.from({ length: 30_000 }, (_, i) => String((i * 7919) % 30_001));\nexport default function Card() {\n  const sorted = useMemo(() => [...many].sort(), [many]);\n  return <p>{sorted[0]}</p>;\n}\n`,
        [[HOT, "[...many].sort", /→ Sort many once: outside of the component, where the data is loaded\.$/]],
      ],
      FirstState: [
        `import { useState } from "react";\nexport default function Card() {\n  const [rows] = useState(Array.from({ length: 3e5 }, (_, i) => i));\n  return <p>{rows.length}</p>;\n}\n`,
        [[HOT, "useState(Array", /→ This first value is made anew .* useState\(\(\) => …\)\.$/]],
      ],
    },
    "what comes from a package, a field or an effect": {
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
      Beyond: [
        `import { useMemo } from "react";\nexport default function Card() {\n  const start = useMemo(() => 1, []);\n  let sum = start;\n  for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7);\n  return <p>{sum}</p>;\n}\n`,
        [[HOT, "Math.sqrt", /→ What Card does outside its useMemo takes the time/]],
      ],
      Effect: [
        `import { useEffect } from "react";\nexport default function Card() {\n  useEffect(() => {\n    let sum = 0;\n    for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7);\n    document.body.dataset.sum = String(sum);\n  }, []);\n  return <p>Card</p>;\n}\n`,
        [[HOT, "Math.sqrt", /→ It holds up the page right after rendering/]],
      ],
      Again: [
        `import { useMemo } from "react";\nexport default function Card() {\n  const given = {};\n  const total = useMemo(() => {\n    let sum = 0;\n    for (let i = 0; i < 1e6; i++) sum += Math.sqrt((i * sum) % 7);\n    return given && sum;\n  }, [given]);\n  return <p>{total}</p>;\n}\n`,
        [[HOT, "Math.sqrt", /→ (Its useMemo runs again although nothing changed|It is in a useMemo already)/]],
      ],
    },
    "a line behind several candidates": {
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
  });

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

  // Loading it later would gain nothing where nothing shows without it.
  const HEAVY = `const end = performance.now() + 60;\nwhile (performance.now() < end);\nconst text = ["${"x".repeat(400_000)}"];\nexport const z = { object: () => text.length }; export const Table = () => text.length; export default z; export const object = () => text.length; export const useBig = () => text.length;`;
  it("names what of a large package an import could leave out", () =>
    expectCauses(
      {
        ...react({ big: "*" }),
        ...installed("big", HEAVY, { type: "module", exports: { ".": "./index.js", "./*": "./*.js" } }),
        "node_modules/big/col.js": "export const Column = () => 1;\n",
        "node_modules/big/sheet.js": 'export { Table } from "./index.js";\n',
      },
      {
        Handler: [
          `import * as z from "big";\nexport default () => <button onClick={async () => {\n  document.title = z.object();\n}}>Save</button>;\n`,
          [["heavy-import", 'from "big"', /→ Load z once it is needed: with await import\("big"\)/]],
        ],
        Called: [
          `import { Table } from "big";\nexport default () => <button onClick={() => {\n  document.title = String(Table.call(null));\n}}>Save</button>;\n`,
          [["heavy-import", 'from "big"', /→ Load Table once it is needed: with await import\("big"\)/]],
        ],
        Hooked: [
          `import { useBig } from "big";\nexport default () => <p>{useBig()}</p>;\n`,
          [],
          ["heavy-import"],
        ],
        Loading: [
          `import {\n  Table,\n} from "big";\nexport const width = Table();\nexport default () => <p>{width}</p>;\n`,
          [],
          ["heavy-import"],
        ],
        Files: [
          `import { Column } from "big/col";\nimport { Table } from "big/sheet";\nexport default () => <p>{Table() + Column()}</p>;\n`,
          [],
          ["heavy-import"],
        ],
        Whole: [
          `import type { Row } from "big";\nimport * as z from "big";\nconst pick = (all) => Object.keys(all);\nexport const all = pick(z);\nexport default () => <p>{all}</p>;\n`,
          [["heavy-import", "import * as z", /→ Import what you use from "big" by name/]],
        ],
        Aliased: [
          `import * as z from "big";\nexport default ({ name = "object" }) => {\n  const byName = z as Record<string, unknown>;\n  return <p>{String(byName[name])}</p>;\n};\n`,
          [["heavy-import", 'from "big"', /→ If you can list every name that is looked up in "big"/]],
        ],
        Made: [
          `import { object } from "big";\nexport const width = object();\nexport default () => <p>{width}</p>;\n`,
          [],
          ["heavy-import"],
        ],
        Lookup: [
          `import * as z from "big";\nexport default ({ name = "object" }) => <p>{String(z[name])}</p>;\n`,
          [
            [
              "heavy-import",
              'from "big"',
              /→ If you can list every name that is looked up in "big", import those into an object/,
            ],
          ],
        ],
      },
      // Within its budgets: next to a failing number load time is not told.
      "mount=1000,update=1000,interaction=1000",
    ));
});
