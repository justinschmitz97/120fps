import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import type * as Browser from "../src/browser.js";
import type { Stage } from "../src/browser.js";
import { askedFor } from "../src/causes.js";
import { looksChanged, withStatus } from "../src/compare.js";
import { isMeasurable } from "../src/component-files.js";
import * as limits from "../src/limits.js";
import { findCode } from "../src/locate.js";
import { bytesOf, collectGarbage } from "../src/memory.js";
import { profile, shareOfFramework } from "../src/profile.js";
import { closeCalls, metricText } from "../src/report.js";
import { quietOf, usualOf } from "../src/samples.js";
import type { Finding, Metric, Report } from "../src/types.js";
import { conclude, mergeFindings, toMetric } from "../src/verdict.js";
import { Versions } from "../src/versions.js";
import { CLI } from "./files.js";

// The rules that no run shows for certain, since its numbers differ from those of the next one.

const samples = (...totals: number[]) => totals.map((total) => ({ total, script: total, layout: 0, layouts: 0 }));
const around = (center: number) =>
  samples(...[0, 1, -1, 2, -2, 1, 0, -1, 2, 0, 1, -2].map((offset) => center + offset * center * 0.01));
const mixed = [samples(10, 30, 14, 26, 18, 22, 34, 12), samples(32, 12, 28, 16, 24, 20, 10, 30)];
const stray = [samples(20, 21, 19, 20, 500, 20), samples(20, 21, 19, 20, 20, 21)];

it.each([
  ["the same numbers", "same pass", around(20), around(20)],
  ["clearly slower", "slower fail", around(40), around(20)],
  ["clearly faster", "faster pass", around(20), around(40)],
  [
    "4 ms more, where Chrome clears its memory in every fourth round",
    "slower fail",
    samples(5.5, 5.5, 5.7, 22.8, 3.5, 4.8, 6.6, 14.6, 3.2, 3.4, 10.2, 2.8),
    samples(2.2, 3.1, 1.8, 14.3, 0.6, 0.7, 0.7, 13.1, 0.5, 0.9, 0.6, 14.5),
  ],
  ["noise that mixes both sides", "same pass", ...mixed],
  ["one outlier", "same pass", ...stray],
  ["1 ms more in a tiny component", "same pass", around(2.1), around(1.1)],
  ["over 1.5 ms more, which is three times as much", "slower fail", around(2.7), around(0.8)],
  ["over 1.5 ms more, which is twice as much", "same pass", around(4.2), around(2)],
  ["2 ms less, which is a third", "same pass", around(3.9), around(5.9)],
  ["3 ms more, which is a third", "slower fail", around(12), around(9)],
  ["less than 1 ms more", "same pass", around(3.2), around(2.3)],
  ["half as much again, but less than 1.5 ms", "same pass", around(3.9), around(2.6)],
  ["less than 10 % more", "same fail", around(215), around(200)],
  ["a jump with one stray round", "slower fail", samples(44, 45, 43, 44, 46), samples(2, 2, 50, 2, 2)],
  ["a jump seen in only three rounds", "slower fail", samples(200, 201, 202), samples(100, 101, 102)],
  ["far below the budget", "undefined pass", around(39), []],
  ["a little below it", "undefined pass, close at 43 ms", around(43), []],
  ["a little over it", "undefined pass, close at 54 ms", around(54), []],
  ["clearly over it", "undefined fail, close at 57 ms", around(57), []],
  ["far over it", "undefined fail", samples(40, 50, 70, 80, 90), []],
  ["a little over it and no slower than before", "same pass, close at 54 ms", around(54), around(54)],
  ["clearly over it and no slower than before", "same fail, close at 57 ms", around(57), around(57)],
])("judges %s: %s", (_, expected, after, before) => {
  const budgets = { mount: 50 };
  const metric = toMetric({ name: "mount", kind: "mount", after, before } as never, budgets);
  const close = closeCalls([metric], budgets) || "";
  const at = /\d+ ms(?= of 50 ms)/.exec(close)?.[0];
  expect(`${metric.change} ${metric.fails ? "fail" : "pass"}${at ? `, close at ${at}` : ""}`).toBe(expected);
});

it("asks for a closer look before it is certain, but not on two samples", () => {
  expect(looksChanged(samples(13, 14, 15), samples(10, 11, 12))).toBe(true);
  expect(looksChanged(samples(40, 41), samples(10, 11))).toBe(false);
  // The machine stood still in two of five rounds.
  expect(looksChanged(samples(21, 20, 60, 22, 70), samples(47, 46, 48, 45, 47))).toBe(true);
  expect(looksChanged(samples(1, 1, 5, 1, 6), samples(2, 2, 2, 2, 2))).toBe(false);
});

it.each([
  ["two rounds of next to nothing", false, [1, 1], [1, 1]],
  ["three of them", true, [1, 1.4, 1], [1, 1, 1]],
  ["one that is long enough to change", false, [1, 1, 1], [1, 2, 1]],
  ["four rounds that are alike", false, [10, 10, 10, 10], [10, 10, 10, 10]],
  ["five of them", true, [10.7, 10.7, 10.7, 10.7, 10.7], [10, 10, 10, 10, 10]],
  ["five that may still turn out to be slower", false, [10.8, 10.8, 10.8, 10.8, 10.8], [10, 10, 10, 10, 10]],
  ["a slow component within 5 %", true, [208, 208, 208, 208, 208], [200, 200, 200, 200, 200]],
])("has seen enough of two versions after %s: %s", (_, isEnough, after, before) => {
  const versions = new Versions({} as never, {} as never, {}, {} as never);
  const measured = { kind: "mount", after: samples(...after), before: samples(...before) };
  expect(versions.isClear(measured as never)).toBe(isEnough);
});

const cause = (id: Finding["id"], title: string, ms = 40, file = "Table.tsx"): Finding => {
  return { id, title, ms, metric: "", fix: "", at: { file, line: 1 } };
};
const leak = (kind: string, file?: string) => cause("leak", `Every mount leaves a ${kind} behind`, 0, file);
const nested = (name: string, ms?: number) =>
  cause("superlinear", `Cost grows faster than \`rows\`: 4× the …, mostly in ${name}`, ms);
const unnamed = {
  ...cause("superlinear", "Cost grows faster than `rows`: 4× the items take 6× as long"),
  at: undefined,
};
const heavy = (name: string, size = 400) => cause("heavy-import", `Pulls in ${size} kB of ${name} (unminified)`);
const wasted = (name: string, times = 400) => cause("wasted-renders", `${name} re-renders ${times}× with nothing …`);
const [now, once] = ["setInterval", '"resize" listener'];

it.each([
  ["the same function", "remaining", nested("findRow"), nested("findRow")],
  ["another function", "new", nested("sortRows"), nested("findRow")],
  ["one that was not seen before", "remaining", nested("findRow"), unnamed],
  ["one that is not seen now", "remaining", unnamed, nested("findRow")],
  ["the same one at twice its cost", "new", nested("findRow", 90), nested("findRow")],
  ["the same one on a slower page", "remaining", nested("findRow", 76), nested("findRow")],
  ["another component in the same file", "new", wasted("Cell"), wasted("Row")],
  ["another part of the same .vue file", "new", nested("The setup of A.vue"), nested("The template of A.vue")],
  ["a component that renders less often", "remaining", wasted("Row", 80), wasted("Row")],
  ["another kind of leak in the same file", "new", leak(now), leak(once)],
  ["another package behind the same file", "new", heavy("chart.js"), heavy("moment")],
  ["the same package on a busy machine", "remaining", { ...heavy("antd"), ms: 95 }, heavy("antd")],
  ["the same function on a busy machine", "new", { ...wasted("Row"), ms: 95 }, wasted("Row")],
  [
    "the same package imported from another file",
    "remaining",
    { ...heavy("moment"), at: { file: "Box.tsx", line: 3 } },
    heavy("moment"),
  ],
  ["a package that became smaller", "remaining", heavy("moment", 310), heavy("moment")],
  [
    "a package of some megabytes",
    "remaining",
    { ...heavy("moment"), title: "Pulls in 2.40 MB of moment (unminified)" },
    heavy("moment"),
  ],
  ["a leak in a file that has moved", "remaining", leak(now, "new/size.ts"), leak(now, "size.ts")],
  ["the same leak in another file", "new", leak(now, "Row.tsx"), leak(now, "size.ts")],
])("calls a cause next to that of the old version: %s is %s", (_, status, after, before) => {
  const origin = (file: string) => (file === "new/size.ts" ? "size.ts" : file);
  const found = withStatus([after], [before], origin).map(({ status, title }) => [status, title]);
  const isGone = status === "new" && after.ms === before.ms;
  expect(found).toEqual([[status, after.title], ...(isGone ? [["fixed", before.title]] : [])]);
});

it.each([
  ["is told when nothing else is found", ["moment"], [heavy("moment")]],
  ["is left out next to another cause", ["row"], [heavy("moment"), cause("wasted-renders", "row")]],
  ["is told when a change adds it", ["row", "moment"], [{ ...heavy("moment"), status: "new" }, wasted("row", 1)]],
  ["is told when a change removes it", ["row", "moment"], [{ ...heavy("moment"), status: "fixed" }, wasted("row", 1)]],
] satisfies [string, string[], Finding[]][])("load time %s", (_, told, findings) => {
  const report = { metrics: [], notes: [], findings } as unknown as Report;
  conclude(report, []);
  expect(report.findings.map(({ title }) => told.find((name) => title.includes(name)))).toEqual(told);
});

it("lists a function once, with the metric it costs the most, or the first one when they are close", () => {
  const found = (metric: string, ms: number, subject: string) => ({
    ...cause("hot-function", subject, ms),
    metric,
    subject,
  });
  const [mount, other] = [found("mount", 90, "a"), found("mount", 40, "b")];
  const listed = (...findings: Finding[]) =>
    mergeFindings(findings, []).map(({ metric, ms, also }) => `${metric} ${ms} also ${also}`);
  expect(listed(mount, other, found("update", 95, "a"), found("update", 20, "b"))).toEqual([
    "mount 90 also update",
    "mount 40 also update",
  ]);
  expect(listed(found("mount", 20, "a"), found("update", 90, "a"))).toEqual(["update 90 also mount"]);
});

it.each([
  ["what one line ends before the nodes it draws again", ["large-dom 60", "remount 45", "hot-function 4"], [1, 0, 2]],
  ["it also in a run in which the nodes seem dearer", ["large-dom 101", "wasted-renders 38"], [1, 0]],
  ["the nodes first where little else costs much", ["hot-function 55", "large-dom 300"], [1, 0]],
  ["two functions that cost almost the same by their lines", ["hot-function 35", "hot-function 38"], [0, 1]],
  ["two that are less than 1 ms apart by their lines", ["wasted-renders 1.7", "wasted-renders 2.6"], [0, 1]],
  ["the clearly dearer one first", ["hot-function 33", "hot-function 38"], [1, 0]],
  ["what a package takes to load last", ["heavy-import 38", "wasted-renders 4"], [1, 0]],
])("lists %s", (_, costs, order) => {
  const found = costs.map((cost, line): Finding => {
    const [id, ms] = cost.split(" ");
    return { ...cause(id as Finding["id"], cost, Number(ms)), at: { file: "Table.tsx", line } };
  });
  expect(mergeFindings(found, []).map(({ title }) => title)).toEqual(order.map((index) => costs[index]));
});

it("explains the same two of several interactions that take almost as long", () => {
  const asked = (...totals: number[]) => {
    const metrics = totals.map((total) => ({ kind: "interaction", total, budget: 100, fails: false }) as Metric);
    return metrics.flatMap((metric, index) => (askedFor({ isCompared: false }, metrics)(metric) ? index : []));
  };
  expect([asked(50, 40, 96, 52), asked(50, 40, 96, 48), asked(40, 50, 96, 52)]).toEqual([
    [0, 2],
    [0, 2],
    [1, 2],
  ]);
});

it("puts a cause of what is just within its budget next to one of what fails", () => {
  const metric = (name: string, total: number, fails: boolean) => ({ name, total, budget: 100, fails });
  const metrics = [metric("mount", 160, true), metric("click", 104, false), metric("type", 60, false)];
  const costs = { mount: 5, click: 36, type: 20 };
  const findings = Object.entries(costs).map(([name, ms]) => ({
    ...cause("hot-function", name, ms, name),
    metric: name,
  }));
  const report = { metrics, notes: [], findings } as unknown as Report;
  conclude(report, []);
  expect(report.findings.map(({ title }) => title)).toEqual(["click", "mount", "type"]);
});

it.each([
  ["ps on Linux", "    1  688\n  123  1368\n  124  4212\n"],
  ["ps on macOS", "    1  22336\n  123   1368\n12345 432912\n"],
  ["tasklist in English", '"chrome.exe","1123","Console","1","5 K"\r\n"chrome.exe","123","Console","1","1,368 K"\r\n'],
  [
    "tasklist in French",
    '"chrome.exe","123","Console","1","1\u202f368 K"\r\n"chrome.exe","124","Console","1","9 K"\r\n',
  ],
])("reads the memory of one process from %s", (_, rows) => {
  expect(bytesOf(123, rows)).toBe(1368 * 1024);
});

it("runs the workload in a process that starts with the one of the page", async () => {
  // The scripts of the page only exist once they are compiled.
  const { Device, Stage }: typeof Browser = await import(new URL("browser.js", pathToFileURL(CLI)).href);
  const device = await Device.start();
  const system = await device.browser.newBrowserCDPSession();
  const renderersOf = async (stage: Browser.Stage) => {
    await device.isWarm;
    const { processInfo } = await system.send("SystemInfo.getProcessInfo");
    await stage.close();
    return processInfo.filter(({ type }) => type === "renderer").map(({ id }) => id);
  };
  const first = await renderersOf(await Stage.open(device, { html: "" } as never));
  const second = await renderersOf(await Stage.open(device, { html: "" } as never));
  await device.browser.close();
  expect(first.length).toBeGreaterThan(1);
  expect(second.filter((id) => first.includes(id))).toEqual([]);
});

it("gives both versions of a step one factor, that of the machine since shortly before it", async () => {
  const { Device }: typeof Browser = await import(new URL("browser.js", pathToFileURL(CLI)).href);
  // Quick until long before the step, then half as fast; a phone takes 12.5 ms.
  const paces = [...Array(4).fill(1), ...Array(12).fill(6.25)];
  const device = Object.assign(Object.create(Device.prototype), { paces });
  const cost = { script: 20, layout: 10, layouts: 1 };
  const rounds = [
    { ...cost, total: 40, factor: 4, pacedAt: 12 },
    { ...cost, total: 24, factor: 2, pacedAt: 14 },
  ];
  device.level(rounds);
  // A second time changes nothing.
  device.level(rounds);
  expect(rounds).toEqual([
    { total: 20, script: 10, layout: 5, layouts: 1, factor: 2, pacedAt: 12 },
    { ...cost, total: 24, factor: 2, pacedAt: 14 },
  ]);
});

it("takes no single fast round for a quiet moment", () => {
  expect(quietOf(samples(30, 5, 20, 31, 22, 33, 29, 32))).toBe(22);
});

it.each([
  ["a list of exports over several lines", "const Card = 1;\nexport {\n  type Props,\n  Card,\n};\n", true],
  ["another name for a component", "export { card as Card };\n", true],
  ["a list without a component", "export { useCard, Card as card };\n", false],
  ["10,000 lines at once", `export const Big = () => <p />;\n${"// Text of a Row\n".repeat(1e4)}`, true],
])("tells from %s whether a file has something to measure", (_, text, expected) => {
  expect(isMeasurable("Card.tsx", text)).toBe(expected);
});

it("frees at once what nobody holds any more", async () => {
  const kept = [new Array(1000), new Array(1000)];
  const [first, second] = kept.map((one) => new WeakRef(one));
  kept.pop();
  // A new weak reference holds on until the task is over.
  await new Promise((done) => setTimeout(done));
  collectGarbage();
  expect([first!.deref(), second!.deref()]).toEqual([kept[0], undefined]);
});

it.each([
  [16.2, "16.2 ms barely over budget (16 ms)"],
  [16.02, "16.1 ms barely over budget (16 ms)"],
  [16.7, "17 ms barely over budget (16 ms)"],
  [15.8, "16 ms"],
])("prints %s ms so that it fits what is said about a budget of 16 ms", (total, text) => {
  const metric = { name: "mount", kind: "mount" as const, total, layout: 0, spread: 0, budget: 16, fails: false };
  expect(metricText(metric)).toBe(`mount ${text}`);
});

it.each([
  ["a twentieth of one that fails", 100, true, 5],
  ["1 ms in one that fails", 10, true, 1],
  ["half of one that fails with next to nothing", 1.2, true, 0.6],
  ["in one that passes, as much as a quiet round would still show", 30, false, 7.5],
])("wants a cause to cost %s", (_, total, fails, limit) => {
  const [cost] = samples(total);
  expect(limits.limitOf({ cost: cost!, fails, relevantMs: 1, quiet: (total * 2) / 3 })).toBeCloseTo(limit);
});

it.each([
  [
    "without the round that was held up",
    [
      [500, 11000],
      [560, 13000],
      [4000, 14000],
    ],
    1060 / 24000,
  ],
  ["of the only round", [[500, 1000]], 0.5],
  [
    "when nothing at all was seen",
    [
      [0, 0],
      [0, 0],
    ],
    1,
  ],
])("takes the share of the framework %s", (_, rounds, share) => {
  const seen = rounds.map(([rendering = 0, total = 0]) => ({ rendering, total }));
  expect(shareOfFramework(seen)).toBeCloseTo(share, 5);
});

it("counts the time on a line that calls a slow function to that function", async () => {
  const code = [
    "function work(rows) {",
    "  return rows.sort();",
    "}",
    "export function Table({ rows }) {",
    "  const title = String(work(rows));",
    "  return title + rows.join();",
    "}",
  ].join("\n");
  const node = (id: number, functionName: string, lineNumber: number, ticks: [line: number, ticks: number][]) => ({
    id,
    callFrame: { functionName, lineNumber, columnNumber: 0, url: "http://localhost/entry.js", scriptId: "1" },
    children: id === 1 ? [2] : [],
    positionTicks: ticks.map(([line, ticks]) => ({ line, ticks })),
  });
  // A tenth is the own work of Table, on its last line.
  const nodes = [
    node(1, "Table", 3, [
      [5, 30],
      [6, 10],
    ]),
    node(2, "work", 0, [[2, 60]]),
    // Chrome knows the line of a sample, and counts none for it.
    node(3, "brief", 6, [[7, 0]]),
  ];
  const samples = [...Array<number>(40).fill(1), ...Array<number>(60).fill(2), 3];
  const timeDeltas = samples.map((id) => (id === 3 ? 0 : 1000));
  const made = { nodes, samples, timeDeltas, startTime: 0, endTime: 1 };
  const stage = {
    cdp: { send: async (method: string) => (method === "Profiler.stop" ? { profile: made } : {}) },
    device: { factor: 1 },
    bundle: {
      packages: new Map(),
      framework: {},
      locate: (_: string, line: number) => ({ file: "Table.jsx", line: line + 1 }),
      sourceOf: () => code,
    },
  } as unknown as Stage;
  const { functions, packages } = await profile(stage, async () => {}, undefined, 0.2);
  expect(functions.map(({ name, share }) => [name, Number(share.toFixed(2))])).toEqual([
    ["work", 0.9],
    ["Table", 0.1],
    ["brief", 0],
  ]);
  expect([...packages].map(([name, ms]) => [name, Math.round(ms)])).toEqual([["Table.jsx", 100]]);
});

it.each([
  ["the only one", "() => 1", undefined, "entry.js:1:14"],
  ["of two the one kept in the variable", "() => 2", "last$3", "entry.js:3:15"],
  ["two in a row without a name", "() => 2", "Card", undefined],
  ["code that is nowhere", "() => 9", undefined, undefined],
])("finds a function in the output: %s", (_, code, name, place) => {
  const text = "// made\nconst first = () => 1;\nconst other = () => 2;\nconst last$1 = () => 2;\n";
  const assets = new Map<string, string | Uint8Array>([
    ["style.css", code],
    ["entry.js", Buffer.from(text)],
  ]);
  const locate = (asset: string, line: number, column: number) => `${asset}:${line}:${column}`;
  const { bundle } = { bundle: { assets, locate } } as unknown as Stage;
  expect(findCode({ bundle }, code, name)?.at).toBe(place);
});

it("specs state each limit that they name with the value of src/limits.ts", () => {
  const scales: Record<string, number> = { s: 1000, min: 60_000, kB: 1000, GB: 1e9, "%": 0.01 };
  const specs = path.join(import.meta.dirname, "../specs");
  const stated = readdirSync(specs).flatMap((spec) => {
    const text = readFileSync(path.join(specs, spec), "utf8");
    return Array.from(text.matchAll(/\(`([A-Z][A-Z_]+)((?:\.\w+)*)`\)/g), ({ 1: name = "", 2: keys = "", index }) => {
      // The last number before the name, such as `30 s` or `> 1,500 nodes, or`.
      const [, number = "", unit = ""] =
        /(\d[\d,.]*)\s*(?:(ms|s|min|kB|GB|%)(?![a-z]))?\D*$/.exec(text.slice(0, index)) ?? [];
      const scale = name.endsWith("SECONDS") ? 1 : (scales[unit] ?? 1);
      let value: any = limits;
      for (const key of [name, ...keys.split(".").slice(1)]) value = value?.[key];
      const written = Number((Number(number.replaceAll(",", "")) * scale).toFixed(6));
      return { where: `${spec} ${name}${keys}`, written, value };
    });
  });
  expect(stated.filter(({ written, value }) => written !== value)).toEqual([]);
  // A pattern that finds no name would pass too.
  expect(stated.length).toBeGreaterThan(40);
});

it("takes the mean speed of the machine, but no moment in which it stood still", () => {
  expect(usualOf([10, 12, 14, 12])).toBe(12);
  // A burst of other programs reaches the samples as well.
  expect(usualOf([10, 10, 10, 14])).toBe(11);
  expect(usualOf([10, 10, 10, 10, 10, 10, 10, 400])).toBe(10.625);
});
