import { describe, expect, it } from "vitest";
import type { Stage } from "../src/browser.js";
import { findSlowFunctions } from "../src/diagnose.js";
import { adviseOn } from "../src/advice.js";
import { findImport, findTags, adviseLighterImport as loadLess } from "../src/locate.js";
import { mergeFindings } from "../src/verdict.js";
import { profile, REACTIVITY, type HotFunction } from "../src/profile.js";
import { findNewKeys, findRenderProblems } from "../src/renders.js";
import type { Commit, RenderRecord } from "../src/runtime/state.js";

const FILE = "src/rows.tsx";

function stageOf(source: string, packages: string[] = [], framework = "react"): Stage {
  const bundle = {
    sourceOf: () => source,
    files: [framework === "vue" ? "src/Rows.vue" : FILE],
    packages: new Map(packages.map((name) => [name, { bytes: 0, through: name }])),
    framework,
  };
  return { bundle } as unknown as Stage;
}
const hot = (overrides: Partial<HotFunction>): HotFunction => ({
  name: "toRows",
  at: { file: FILE, line: 1 },
  lines: [],
  calls: [],
  share: 1,
  ...overrides,
});

describe("the advice for a slow function", () => {
  const OTHER = /^Call toRows once/;
  it.each([
    [
      "a formatter per call",
      "return new Intl.NumberFormat('de').format(n);",
      2,
      /^Create the Intl\.NumberFormat at the top/,
    ],
    [
      "a search per item",
      "return ids.map((id) =>\n  rows.find((row) => row.id === id));",
      3,
      /from rows by id, keeping the first of each, once before the loop/,
    ],
    [
      "a search in a function that is called for every item",
      "return rows.find((row) => row.id === id).name;",
      2,
      /^If toRows runs for many items, build a Map or Set from rows by id, .* once for all of them/,
    ],
    ["two passes one after the other", "ids.map(String);\nreturn rows.filter((row) => row.id === id);", 3, OTHER],
    [
      "a search in a counting loop",
      "for (let i = 0; i < ids.length; i++) {\nout.push(rows.find((row) => row.id === ids[i]));\n}",
      3,
      /^Build a Map or Set from rows by id, keeping the first of each, once before the loop/,
    ],
    ["a search that decides by more than one value", "bands.map((b) => rows.find((r) => r.at >= b.from));", 2, OTHER],
    ["a search for a part of a text", "rows.filter((row) => terms.some((term) => row.name.includes(term)));", 2, OTHER],
    ["a search in what each item holds", "const tags = [];\nrows.map((row) => row.tags.includes(tag));", 3, OTHER],
    ["a search in a text", "return rows.filter((row) => row.address.includes(query));", 2, OTHER],
    [
      "a list that grows in the loop",
      "const seen = [];\nrows.forEach((id) => {\nif (!seen.includes(id)) seen.push(id);\n});",
      4,
      /^Keep a Map or Set next to seen, filled along with it/,
    ],
    [
      "a comparison with options",
      "return rows.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));",
      2,
      /^Create one Intl\.Collator/,
    ],
    ["a comparison that only names a language", "return a.name.localeCompare(b.name, 'de');", 2, OTHER],
    [
      "a function that a sort calls",
      "return a.at - b.at;\n}\nfunction show() {\nreturn rows.toSorted(toRows);",
      1,
      /^It compares two items for a sort/,
    ],
    ["a deep clone", "return JSON.parse(JSON.stringify(rows));", 2, /^Copy only what is edited/],
  ])("names the line and the change for %s", (_, body, line, fix) => {
    const advice = adviseOn(stageOf(`function toRows() {\n${body}\n}`), hot({ lines: [[line, 1]] }));
    expect(advice.at).toEqual({ file: FILE, line });
    expect(advice.fix).toMatch(fix);
  });

  it("goes by the line where the time is when several patterns fit", () => {
    const source = "function toRows() {\nconst f = new Intl.NumberFormat();\nlog(f);\nlog(f);\nreturn rows.sort();\n}";
    expect(adviseOn(stageOf(source), hot({ lines: [[5, 0.9]] })).fix).toMatch(/^Sort rows once/);
    expect(adviseOn(stageOf(source), hot({ lines: [[2, 0.9]] })).fix).toMatch(/Intl\.NumberFormat/);
    expect(adviseOn(stageOf(source), hot({ lines: [[4, 0.1]] }))).toMatchObject({ isKnown: false, at: { line: 1 } });
    expect(adviseOn(stageOf(source), hot({ calls: [["sort", 0.9]] })).fix).toMatch(/^Sort rows once/);
  });

  it("asks whether a list is long when the function gets it, since each call may bring a short one", () => {
    const stage = stageOf("function toRows(item, all) {\nreturn ids.map((id) => all.find((one) => one.id === id));\n}");
    expect(adviseOn(stage, hot({ lines: [[2, 1]] })).fix).toMatch(/^If all is long, build a Map or Set from all by id/);
  });

  it.each([
    ["an arrow function without braces", "const toRows = (rows) =>\n  rows.map(toRow);"],
    ["a component in memo()", "const Row = memo(function toRows() {\n  return total();\n});"],
  ])("ends %s where it ends", (_, source) => {
    const stage = stageOf(`${source}\n\nfunction names(list) {\n  return list.sort();\n}`);
    expect(adviseOn(stage, hot({ calls: [["sort", 1]] })).isKnown).toBe(false);
  });

  it.each([
    ["Stock.render", {}, /on the instance/],
    ["Filter", {}, /^Move the slow part of Filter into a useMemo that depends on/],
    [
      "Field",
      { lines: [[2, 1]] as [number, number][] },
      /^The time is in useInput\(\), and a useMemo cannot hold a hook/,
    ],
  ])("fits %s during an interaction", (name, overrides, fix) => {
    const stage = stageOf(`function ${name.split(".")[0]}() {\n  const { form } = useInput();\n  return form.rows;\n}`);
    expect(adviseOn(stage, hot({ name, ...overrides }), "click").fix).toMatch(fix);
  });

  it.each([
    ["made anew", "Array.from({ length: 9e5 })", /useState\(\(\) => …\)\.$/],
    ["given as a function", "() => toRows()", /^Move the slow part of Grid into a useMemo/],
  ])("says how a first state %s is made only once", (_, first, fix) => {
    const stage = stageOf(`function Grid() {\n  const [rows] = useState(${first});\n  return rows.length;\n}`);
    expect(adviseOn(stage, hot({ name: "Grid", lines: [[2, 1]] }), "mount").fix).toMatch(fix);
  });

  it("does not tell to sort in a useMemo that is there", () => {
    const stage = stageOf("const sorted = useMemo(() => [...rows].sort(byName), [rows]);");
    const advice = adviseOn(stage, hot({ hook: "useMemo", lines: [[1, 1]] }));
    expect(advice.fix).toBe("Sort rows once: outside of the component, where the data is loaded.");
  });

  it("takes a loop and the search inside of it for one cause, whichever is ahead", () => {
    const stage = stageOf("function toRows() {\nreturn ids.map((id) =>\nrows.find((row) => row.id === id));\n}");
    const advise = (lines: HotFunction["lines"]) => adviseOn(stage, hot({ lines }));
    expect(advise([[3, 0.5], [2, 0.45]])).toMatchObject({ at: { line: 3 } }); // prettier-ignore
    expect(advise([[2, 0.5], [3, 0.45]])).toEqual(advise([[3, 0.5], [2, 0.45]])); // prettier-ignore
  });

  it("points at the call when the time is in a package and does not judge the code around it", () => {
    const stage = stageOf("function toRows() {\nrows.map((row) => all.find(row));\nreturn marked.parse(text);\n}", [
      "marked",
    ]);
    const advice = adviseOn(stage, hot({ via: "marked" }));
    expect(advice).toMatchObject({ at: { line: 3 }, fix: expect.stringMatching(/^Call toRows once/) });
  });

  it.each([
    ["useMemo", "mount", /in a useMemo already/],
    ["useMemo", "update", /useMemo runs again although nothing changed/],
    ["effect", "mount", /right after rendering/],
    ["callback", "mount", /^Call toRows once for the same input/],
  ])("does not suggest a useMemo inside of a %s on %s", (hook, metric, fix) => {
    expect(adviseOn(stageOf("function toRows() { return 1; }"), hot({ hook }), metric).fix).toMatch(fix);
  });

  it.each([
    [
      "keeps the result of one that only calculates",
      "const out = [];\nrows.forEach((row) => out.push(row));\nreturn out;",
      true,
    ],
    ["fills a Map of its own", "  const sums = new Map();\n  sums.set(rows[0].id, 1);\n  return sums;", true],
    ["gives nothing back", "total(rows);"],
    ["sets state", "setRows(rows);\nreturn rows;"],
    ["writes to a field", "total.value = sum(rows);\nreturn rows;"],
    ["calls something for what it does", "  view.show(rows);\nreturn rows;"],
    ["waits for an answer", "return (await load(rows)).rows;"],
  ])("asks to call a function once only when that changes nothing: %s", (_, body, isKept = false) => {
    const { fix } = adviseOn(stageOf(`function toRows(rows) {\n${body}\n}`), hot({}), "click");
    expect(/^Call toRows once for the same input/.test(fix)).toBe(isKept);
  });

  it.each([
    [
      "a formatter",
      "  const text = new Intl.DateTimeFormat('de', {\n    style: 'full',\n  });\n",
      "  return text.format(day);",
      2,
    ],
    ["a clone", "  const own = structuredClone(rows);\n", "  return own.filter((row) => row.id);", 2],
    [
      "no formatter that a loop follows",
      "  const text = new Intl.NumberFormat();\n",
      "  for (const row of rows) total += row;",
      3,
    ],
  ])("finds the call that Chrome counts for the next line: %s", (_, call, next, line) => {
    const source = `function toRows() {\n${call}${next}\n}`;
    const hotLine = source.split("\n").indexOf(next) + 1;
    expect(adviseOn(stageOf(source), hot({ lines: [[hotLine, 1]] })).at.line).toBe(line);
  });

  it("points at the function of the browser that takes the time", () => {
    const stage = stageOf("function toRows() {\n  const board = make();\n  return board.getContext('webgl');\n}");
    expect(adviseOn(stage, hot({ via: "getContext" })).at.line).toBe(3);
  });
});

it("does not ask to read a size before the write it depends on", () => {
  const stage = stageOf("function fit() {\ncard.style.width = width;\nsize(card.offsetWidth);\n}");
  const cost = { total: 100, script: 50, layout: 50, layouts: 20 };
  const [found] = findSlowFunctions(stage, [hot({ name: "fit" })], cost, "mount");
  expect(found!.fix).toMatch(/what a write changes \(check card\.offsetWidth\) once after it/);
});

describe("the advice for Vue", () => {
  const source = [
    "<template>",
    "  <p>{{ title }}</p>",
    '  <li v-for="row in rows">',
    "    {{ new Intl.NumberFormat('de').format(row.price) }}",
    "    {{ slow(row) }}",
    "  </li>",
    "</template>",
  ].join("\n");
  const template = hot({ name: "The template of Rows.vue" });

  it("points at the slow expression of a template", () => {
    const stage = stageOf(source, [], "vue");
    expect(adviseOn(stage, { ...template, lines: [[4, 0.9]] })).toMatchObject({ isKnown: true, at: { line: 4 } });
    const lines: HotFunction["lines"] = [
      [5, 0.9],
      [4, 0.1],
    ];
    const advice = adviseOn(stage, { ...template, lines });
    expect(advice).toMatchObject({ at: { line: 5 }, fix: expect.stringContaining("in a computed") });
  });

  it.each([
    ["a function that the template calls", {}, /^The template calls toRows .* use a computed/],
    ["setup", { hook: "setup" }, /into onMounted\.$/],
    ["a watcher", { hook: "watcher" }, /^It runs for every change it watches/],
    ["reads of reactive data", { hook: "computed", via: REACTIVITY }, /shallowRef\(\)/],
  ])("fits %s", (_, overrides, fix) => {
    expect(adviseOn(stageOf("function toRows() { return 1; }", [], "vue"), hot(overrides)).fix).toMatch(fix);
  });
});

describe("the place of an import", () => {
  it.each([
    ["import type { Row } from 'big';\nimport { type Cell, Table as Grid } from 'big/table';", 2, ["Grid"]],
    ["import {\n  Table,\n} from 'big';\nimport * as all from 'big';", 4, ["* as all"]],
    ["import {\n  Table,\n} from 'big';", 3, ["Table"]],
    ["import { Table } from 'bigger';", undefined, undefined],
  ])("%s", (source, line, names) => {
    const found = findImport(stageOf(source).bundle, "big");
    expect(found?.at.line).toBe(line);
    expect(found?.names).toEqual(names?.map((name) => name.replace("* as ", "")));
  });
});

it.each([
  [
    "used in a handler",
    "export const save = async () => {\n  z.object({});\n};",
    /^Load z once it is needed: with await import\("big"\)/,
  ],
  [
    "needed while the file loads",
    "export const schema = z.object({});",
    /^This needs z to show up, so move the part with it/,
  ],
  ["handed on as a whole", "export const all = pick(z);", /^Import what you use from "big" by name/],
  [
    "looked up by a variable",
    "export const one = (name) => z[name];",
    /^Import the ones you show from "big" by name into an object/,
  ],
])("fits the way to load less to a package that is %s", (_, body, fix) => {
  const { bundle } = stageOf(`import * as z from "big";\n${body}`);
  expect(loadLess(findImport(bundle, "big"), bundle)).toMatch(fix);
});

describe("the place of an element", () => {
  const list =
    "function List() {\n  return rows.map((row) => {\n    return (\n      <Row row={row} />\n    );\n  });\n}";
  it.each([
    ["a callback with a return", list, "Row", [{ at: { file: FILE, line: 4 }, hasKey: false }]],
    ["a v-for", '<ul>\n  <li v-for="row in rows">{{ row }}</li>\n</ul>', "li", [{ at: { line: 2 } }]],
    ["one that is in no loop", "function List() {\n  return <Row />;\n}", "Row", []],
    ["one inside of another item", "const all = rows.map((row) => <p><Row /></p>);", "Row", []],
    ["two loops with the same", `${list}\n${list}`, "Row", [{ at: { line: 4 } }, { at: { line: 11 } }]],
  ])("in a list: %s", (_, source, tag, places) => {
    const framework = source.includes("v-for") ? "vue" : "react";
    const items = findTags(stageOf(source, [], framework).bundle, tag).filter(({ isItem }) => isItem);
    expect(items).toMatchObject(places);
  });

  it("is in the component that owns it", () => {
    const { bundle } = stageOf(`${list}\n${list.replace("<Row", "<Row key={row}")}`);
    expect(findTags(bundle, "Row", { file: FILE, line: 8 })).toMatchObject([{ at: { line: 11 }, hasKey: true }]);
  });

  it("is found by either spelling of a Vue component, but never as a native element or a type", () => {
    const { bundle } = stageOf("<template>\n  <data-table /><button />\n</template>", [], "vue");
    expect(findTags(bundle, "DataTable")).toMatchObject([{ at: { line: 2 } }]);
    expect(findTags(bundle, "Button")).toEqual([]);
    expect(findTags(stageOf("const box = useRef<Item>(null);\nconst App = () => <item />;").bundle, "Item")).toEqual(
      [],
    );
  });
});

it("shows each function once, with the metric it costs the most, wherever its slowest line is", () => {
  const found = (metric: string, ms: number, line: number, subject: string) =>
    ({ id: "hot-function", metric, ms, title: "render is slow", fix: "", at: { file: FILE, line }, subject }) as const;
  const findings = [found("mount", 20, 4, ":3"), found("update", 30, 6, ":3"), found("mount", 9, 6, ":5")];
  expect(mergeFindings(findings, ["mount", "update"])).toEqual([
    { ...found("update", 30, 6, ":3"), subject: undefined, also: ["mount"] },
    { ...found("mount", 9, 6, ":5"), subject: undefined, also: [] },
  ]);
});

it("takes the numbers of causes from the same metric when they are close", () => {
  const found = (metric: string, ms: number, title: string) =>
    ({ id: "hot-function", metric, ms, title, fix: "" }) as const;
  const findings = [
    found("mount", 90, "a"),
    found("mount", 40, "b"),
    found("update", 95, "a"),
    found("update", 20, "b"),
  ];
  expect(mergeFindings(findings, []).map(({ metric, ms }) => [metric, ms])).toEqual([["mount", 90], ["mount", 40]]); // prettier-ignore
});

it("keeps looking when a busy machine takes no samples, and then leaves the time to React", async () => {
  const asked: string[] = [];
  const send = async (method: string) => (asked.push(method), { profile: { nodes: [], timeDeltas: [] } });
  const stage = { ...stageOf(""), cdp: { send }, device: { factor: 1 } } as unknown as Stage;
  const { functions, rendering } = await profile(stage, async () => {}, undefined, 0.2);
  expect({ functions, rendering }).toEqual({ functions: [], rendering: 1 });
  expect(asked.filter((method) => method === "Profiler.start")).toHaveLength(20);
});

describe("render problems", () => {
  const cost = { total: 100, script: 100, layout: 0, layouts: 1, reactMs: 100, rebuilt: 0 };
  const commit = (overrides: Partial<Commit>): Commit => ({
    renders: [],
    setState: [],
    remounted: [],
    rekeyed: [],
    causesNext: false,
    weight: 10,
    rerendered: 0,
    ...overrides,
  });
  const render: RenderRecord = {
    type: 0,
    name: "Row",
    wasted: "identity",
    keys: ["onPick"],
    isMemo: false,
    parents: [1, 2],
    weight: 10,
  };
  const list = "function List() {\n  return (\n    <Row\n      onPick={() => pick()}\n    />\n  );\n}";
  const row = { name: "Row", at: { file: "src/Row.tsx", line: 1 } };

  it("finds who passes the new prop, past the wrappers of a package", () => {
    const components = [row, { name: "Box" }, { name: "List", at: { file: FILE, line: 1 } }];
    const [found] = findRenderProblems(stageOf(list), [commit({ renders: [render] })], components, cost);
    expect(found).toMatchObject({
      at: { file: FILE, line: 4 },
      title: expect.stringContaining("List passes a new `onPick`"),
    });
  });

  it("points at the call that makes a styled component in every render", () => {
    const source = "function List() {\n  const Row = styled.li`color: red`;\n  return <Row />;\n}";
    const components = [{ name: "" }, { name: "List", at: { file: FILE, line: 1 } }];
    const remounted = [{ type: 0, parents: [1], weight: 5 }];
    const layout = { ...cost, total: 180, layout: 80, rebuilt: 0.5 };
    // Half of the time in React, and half of what the browser does for the half of the page that is new.
    const [found] = findRenderProblems(stageOf(source), [commit({ remounted })], components, layout);
    expect(found).toMatchObject({
      id: "remount",
      ms: 90,
      at: { line: 2 },
      fix: expect.stringMatching(/^Move this call/),
    });
  });

  it.each([
    ["React, where the page shows it", FILE, "rows.map((row) => <li key={Math.random()} />);"],
    ["Vue", "src/Rows.vue", '<li\n  v-for="row in rows"\n  :key="uuid()" />', 3],
    ["a key that stays", "src/Rows.vue", '<li v-for="row in rows" :key="row.id">{{ Math.random() }}</li>'],
  ])("finds a key that is new each time: %s", (_, file, source, line?: number) => {
    const stage = stageOf(source);
    Object.assign(stage.bundle, { files: [file] });
    expect(findNewKeys(stage, 9).map(({ at }) => at)).toEqual(line ? [{ file, line }] : []);
  });

  it("charges a slow function to the component that calls it, and not to what renders beside it", () => {
    const components = [row, { name: "List", at: { file: FILE, line: 1 }, scriptShare: 0.5 }];
    const parent: RenderRecord = { ...render, type: 1, name: "List", wasted: undefined, keys: [], parents: [] };
    const commits = [commit({ rerendered: 2, weight: 20, renders: [parent, { ...render, parents: [1] }] })];
    // Half of what React itself took; the rest of the 100 ms belongs to nobody here.
    expect(findRenderProblems(stageOf(list), commits, components, { ...cost, reactMs: 10 })[0]!.ms).toBeCloseTo(5);
  });

  it.each([
    ["the provider, not a field", "<input value={name} />\n<Money.Provider value={{ unit }} />", 3, "Money"],
    ["a context as provider", "<Money value={{ unit }} />", 2, "Money"],
    ["the value that is made on the spot", "<A.Provider value={a} />\n<B.Provider value={{ b }} />", 3, "B"],
  ])("finds %s", (_, body, line, context) => {
    const stage = stageOf(`function App() {\n${body.replace("\n", ";\n")}\n}\nconst Money = createContext(null);`);
    const components = [row, { name: "App", at: { file: FILE, line: 1 } }];
    const wasted: RenderRecord = { ...render, wasted: "context", keys: [], parents: [1] };
    const [found] = findRenderProblems(stage, [commit({ renders: [wasted] })], components, cost);
    expect(found).toMatchObject({ title: expect.stringContaining(`: ${context} gets a new value`), at: { line } });
  });

  it("asks for one handler above the loop, and for state that is set from the old one", () => {
    const source = "function List() {\n  return ids.map((id) => <Row onPick={() => pick(id)} />);\n}";
    const components = [row, { name: "Box" }, { name: "List", at: { file: FILE, line: 1 } }];
    const [found] = findRenderProblems(stageOf(source), [commit({ renders: [render] })], components, cost);
    expect(found!.fix).toMatch(/^Make one `onPick` for all of them above the loop.*setX\(\(old\) => …\)/);
  });

  it("does not ask for memo() around a component of a package", () => {
    const components = [{ name: "Row" }, { name: "List", at: { file: FILE, line: 1 } }];
    expect(findRenderProblems(stageOf(list), [commit({ renders: [render] })], components, cost)).toEqual([]);
  });

  it.each([
    ["reads a ref", "() => setWidth(ref.current.offsetWidth)", /keep it, in useLayoutEffect/],
    ["marks that it is mounted", "() => setMounted(true)", /^Keep it, .* memo\(\)/],
    ["derives a value", "() => setTotal(sum(rows))", /drop this state/],
  ])("keeps an effect that %s only if it has to", (_, effect, fix) => {
    const commits = [
      commit({ causesNext: true }),
      commit({ setState: [{ type: 0, effects: [effect] }], rerendered: 5 }),
    ];
    const stage = stageOf("");
    Object.assign(stage.bundle, { assets: new Map([["/entry.js", effect]]), locate: () => ({ file: FILE, line: 7 }) });
    expect(findRenderProblems(stage, commits, [row], cost)).toMatchObject([{ fix: expect.stringMatching(fix) }]);
  });

  it.each([
    ["without a list of dependencies", "useEffect", "", /^It has no list of dependencies/],
    ["with one", "useEffect", ", [rows]", /^Compute the value/],
    ["in a hook that brings its own", "useMountEffect", "", /^Compute the value/],
  ])("tells an effect %s", (_, hook, list, fix) => {
    const effect = "() => { setTotal(sum(rows)); }";
    const commits = [
      commit({ causesNext: true }),
      commit({ setState: [{ type: 0, effects: [effect] }], rerendered: 5 }),
    ];
    const stage = stageOf(`${hook}(${effect}${list});`);
    Object.assign(stage.bundle, { assets: new Map([["/entry.js", effect]]), locate: () => ({ file: FILE, line: 1 }) });
    expect(findRenderProblems(stage, commits, [row], cost)).toMatchObject([{ fix: expect.stringMatching(fix) }]);
  });

  it("ignores state that a package sets in its own effect", () => {
    const commits = [
      commit({ causesNext: true }),
      commit({ setState: [{ type: 0, effects: ["() => setOpen(true)"] }], rerendered: 5 }),
    ];
    const stage = stageOf("");
    Object.assign(stage.bundle, {
      assets: new Map([["/entry.js", "() => setOpen(true)"]]),
      locate: () => ({ external: "big" }),
    });
    expect(findRenderProblems(stage, commits, [row], cost)).toEqual([]);
    Object.assign(stage.bundle, { locate: () => ({ file: FILE, line: 7 }) });
    expect(findRenderProblems(stage, commits, [row], cost)).toMatchObject([{ id: "cascade", ms: 25, at: { line: 7 } }]);
  });
});
