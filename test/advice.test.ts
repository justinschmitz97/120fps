import { describe, expect, it } from "vitest";
import type { Stage } from "../src/browser.js";
import { adviseOn, findSlowFunctions } from "../src/diagnose.js";
import { findImport, findItem, findTag, loadLess } from "../src/locate.js";
import { mergeFindings } from "../src/measure.js";
import { REACTIVITY, type HotFunction } from "../src/profile.js";
import { findRenderProblems } from "../src/renders.js";
import type { Commit, RenderRecord } from "../src/runtime/page.js";

const FILE = "src/rows.tsx";

function stageOf(source: string, packages: string[] = [], framework = "react"): Stage {
  const bundle = {
    sourceOf: () => source,
    files: [FILE],
    packages: new Map(packages.map((name) => [name, { bytes: 0, through: name }])),
    framework,
  };
  return { bundle } as unknown as Stage;
}
const hot = (overrides: Partial<HotFunction>): HotFunction => ({
  name: "toRows",
  at: { file: FILE, line: 1 },
  lines: [],
  share: 1,
  ...overrides,
});

describe("the advice for a slow function", () => {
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
      /from rows once before the loop/,
    ],
    ["two passes one after the other", "ids.map(String);\nreturn rows.filter(isOpen);", 1, /^Call toRows once/],
    [
      "a search in a counting loop",
      "for (let i = 0; i < ids.length; i++) {\nout.push(rows.find((row) => row.id === ids[i]));\n}",
      3,
      /from rows once before the loop/,
    ],
    ["a search in what each item holds", "rows.map((row) => row.tags.find(isOpen));", 1, /^Call toRows once/],
    ["a search in a text", "return rows.filter((row) => row.name.includes(query));", 1, /^Call toRows once/],
    ["a deep clone", "return JSON.parse(JSON.stringify(rows));", 2, /^Copy only what changes/],
  ])("names the line and the change for %s", (_, body, line, fix) => {
    const advice = adviseOn(stageOf(`function toRows() {\n${body}\n}`), hot({}));
    expect(advice.at).toEqual({ file: FILE, line });
    expect(advice.fix).toMatch(fix);
  });

  it("goes by the line where the time is when several patterns fit", () => {
    const source = "function toRows() {\nconst f = new Intl.NumberFormat();\nlog(f);\nlog(f);\nreturn rows.sort();\n}";
    expect(adviseOn(stageOf(source), hot({ lines: [[5, 0.9]] })).fix).toMatch(/^Sort rows once/);
    expect(adviseOn(stageOf(source), hot({ lines: [[4, 0.1]] })).fix).toMatch(/Intl\.NumberFormat/);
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

  it("finds styles that a component makes on every render", () => {
    const stage = stageOf("function Cell() {\nconst Box = styled.div`padding: 1px`;\nreturn <Box />;\n}", [
      "styled-components",
    ]);
    const advice = adviseOn(stage, hot({ name: "Cell", via: "styled-components" }));
    expect(advice).toMatchObject({ at: { line: 2 }, fix: expect.stringMatching(/^Move the styled call to the top/) });
  });

  it.each([
    ["useMemo", "mount", /in a useMemo already/],
    ["useMemo", "update", /useMemo runs again although nothing changed/],
    ["effect", "mount", /right after rendering/],
    ["callback", "mount", /^Call toRows once and keep the result/],
  ])("does not suggest a useMemo inside of a %s on %s", (hook, metric, fix) => {
    expect(adviseOn(stageOf("function toRows() {}"), hot({ hook }), metric).fix).toMatch(fix);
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
    expect(adviseOn(stageOf("function toRows() {}", [], "vue"), hot(overrides)).fix).toMatch(fix);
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

  const later = /^Load it where run is used, with await import/;
  const apart = /^Move what uses run into a component .* lazy\(/;
  it.each([
    ["shows it in JSX", "const App = () => <run.div />;", apart],
    ["calls it at the top of the module", "const styles = run({});", apart],
    ["hands it to a hook", "function App() {\nuseForm({ resolver: run(schema) });\n}", apart],
    ["calls it while rendering", "const App = ({ ids }) => <p>{ids.map((id) => run(id))}</p>;", apart],
    ["calls it in a handler in JSX", "const App = () => <b onClick={() => run()} />;", later],
    ["calls it in a named handler", "const handleSave = useCallback(() => run(), []);", later],
    ["calls it in an async function", "async function save() {\nrows.map((row) => run(row));\n}", later],
  ])("says how to load it when the file %s", (_, body, advice) => {
    const { bundle } = stageOf(`import { run } from 'big';\n${body}`);
    expect(loadLess(findImport(bundle, "big"), bundle)).toMatch(advice);
  });
});

it("asks for named imports only when the whole package is handed on", () => {
  const advise = (body: string) => {
    const { bundle } = stageOf(`import * as z from "big";\n${body}`);
    return loadLess(findImport(bundle, "big"), bundle);
  };
  expect(advise("export const schema = z.object({});")).toMatch(/^Move what uses z/);
  expect(advise("export const all = pick(z);")).toMatch(/^Import what you use from "big" by name/);
});

describe("the place of an element", () => {
  const list =
    "function List() {\n  return rows.map((row) => {\n    return (\n      <Row row={row} />\n    );\n  });\n}";
  it.each([
    ["a callback with a return", list, "Row", { at: { file: FILE, line: 4 }, hasKey: false }],
    ["a v-for", '<ul>\n  <li v-for="row in rows">{{ row }}</li>\n</ul>', "li", { at: { file: FILE, line: 2 } }],
    ["one that is in no loop", "function List() {\n  return <Row />;\n}", "Row", undefined],
    ["two loops with the same", `${list}\n${list}`, "Row", undefined],
  ])("in a list: %s", (_, source, tag, place) => {
    const item = findItem(stageOf(source).bundle, tag);
    if (place) expect(item).toMatchObject(place);
    else expect(item).toBeUndefined();
  });

  it("is found by either spelling of a Vue component", () => {
    const { bundle } = stageOf("<template>\n  <data-table />\n</template>");
    expect(findTag(bundle, "DataTable")).toEqual({ file: FILE, line: 2 });
    expect(findTag(bundle, "Data")).toBeUndefined();
  });
});

it("shows a function once, with the metric it costs the most, wherever its slowest line is", () => {
  const found = (metric: string, ms: number, line: number, title = "toRows is slow") =>
    ({ id: "hot-function", metric, ms, title, fix: "", at: { file: FILE, line } }) as const;
  const findings = [found("mount", 20, 4), found("update", 30, 6), found("mount", 9, 6, "toCells is slow")];
  expect(mergeFindings(findings, ["mount", "update"])).toMatchObject([
    { metric: "update", ms: 30, at: { line: 6 }, also: ["mount"] },
    { metric: "mount", ms: 9, title: "toCells is slow" },
  ]);
});

describe("render problems", () => {
  const cost = { total: 100, script: 100, layout: 0, layouts: 1 };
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

  it("charges a slow function to the component that calls it, and not to what renders beside it", () => {
    const components = [row, { name: "List", at: { file: FILE, line: 1 }, scriptShare: 0.9 }];
    const parent: RenderRecord = { ...render, type: 1, name: "List", wasted: undefined, keys: [], parents: [] };
    const commits = [commit({ rerendered: 2, weight: 20, renders: [parent, { ...render, parents: [1] }] })];
    // Half of the tenth that is left to React.
    expect(findRenderProblems(stageOf(list), commits, components, cost, 0.9)[0]!.ms).toBeCloseTo(5);
  });

  it("does not ask for memo() around a component of a package", () => {
    const components = [{ name: "Row" }, { name: "List", at: { file: FILE, line: 1 } }];
    expect(findRenderProblems(stageOf(list), [commit({ renders: [render] })], components, cost)).toEqual([]);
  });

  it.each([
    ["reads a ref", "() => setWidth(ref.current.offsetWidth)", /keep it, in useLayoutEffect/],
    ["marks that it is mounted", "() => setMounted(true)", /^Keep it, .* memo\(\)/],
    ["derives a value", "() => setTotal(sum(rows))", /drop this effect/],
  ])("keeps an effect that %s only if it has to", (_, effect, fix) => {
    const commits = [
      commit({ causesNext: true }),
      commit({ setState: [{ type: 0, effects: [effect] }], rerendered: 5 }),
    ];
    const stage = stageOf("");
    Object.assign(stage.bundle, { assets: new Map([["/entry.js", effect]]), locate: () => ({ file: FILE, line: 7 }) });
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
