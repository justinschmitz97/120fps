import { describe, expect, it } from "vitest";
import { emptyReport, formatReport, msOf, tidy, toJson, wrap } from "../src/report.js";
import { ShortText } from "../src/short-report.js";
import type { Finding, Metric, Report } from "../src/types.js";

const metric = (name: string, total: number, rest: Partial<Metric> = {}): Metric => ({
  name,
  kind: "mount",
  total,
  layout: 0,
  spread: 0,
  budget: 50,
  fails: false,
  ...rest,
});
const finding = (title: string, ms: number, rest: Partial<Finding> = {}): Finding => ({
  id: "hot-function",
  metric: "mount",
  ms,
  title,
  fix: `Fix ${title}.`,
  at: { file: "src/Card.tsx", line: 6 },
  ...rest,
});
const report = (rest: Partial<Report>): Report => ({
  ...emptyReport("src/Card.tsx"),
  verdict: "pass",
  props: "none",
  metrics: [metric("mount", 31)],
  ...rest,
});
const shortReport = (one: Report) => new ShortText(true).add(one)!;
const slow = metric("mount", 114, { fails: true });
const slower = { ...slow, before: 31, change: "slower" as const };

describe("the text for coding agents", () => {
  it("names what fails with its causes, and what limits the result", () => {
    const text = shortReport(
      report({
        verdict: "fail",
        props: "made up from its types",
        metrics: [slow, metric("update", 3)],
        findings: [
          finding("formatDay", 52),
          finding("sortRows", 20, {
            at: { file: "ui/src/Card.tsx", line: 3 },
            edited: [{ file: "src/a.ts", line: 1 }],
          }),
          finding("zod", 60, { id: "heavy-import", metric: "load" }),
        ],
        untried: [
          { control: 'click "Row 2"', reason: "the same in another row" },
          { control: 'click "Save"', reason: "something covers it" },
        ],
        notes: ["Wrapped in providers from src/main.tsx.", "No network here."],
        next: ["After a change: npx 120fps src/Card.tsx --vs HEAD"],
      }),
    );
    expect(text).toBe(`FAIL src/Card.tsx  mount 114 ms over budget (50 ms); props made up
  1. formatDay
  line 6  ~52 ms of mount
  → Fix formatDay.
  2. sortRows
  ui/src/Card.tsx:3  ~20 ms of mount
  costs more since this changed: src/a.ts:1
  → Fix sortRows.
  … 1 more
  not tried: click "Save" (something covers it)
  note: No network here.
  After a change: npx 120fps src/Card.tsx --vs HEAD`);
  });

  it("keeps the order of the findings where a later one costs more", () => {
    const findings = [
      finding("Row", 30, { id: "wasted-renders" }),
      finding("1,600 DOM nodes", 90, { id: "large-dom" }),
    ];
    expect(shortReport(report({ verdict: "fail", metrics: [slow], findings }))).toMatch(/1\. Row\n[^]*2\. 1,600 DOM/);
  });

  it("goes on below the title where a fix has code to copy", () => {
    const error = { message: "rows is not defined", at: { file: "src/a.ts", line: 2 }, fix: "Add:\n  rows = [];" };
    expect(shortReport(report({ verdict: "error", error }))).toBe(
      "ERROR src/Card.tsx  rows is not defined\n  at src/a.ts:2\n  → Add:\n    rows = [];",
    );
  });

  it.each<[string, Partial<Report>, string]>([
    [
      "what got faster",
      { metrics: [{ ...slower, total: 31, before: 114, change: "faster", fails: false }, metric("update", 3)] },
      "mount 31 ms 3.7× faster than before (114 ms)",
    ],
    [
      "at most five numbers",
      { verdict: "fail", metrics: Array.from("abcdefg", (name) => ({ ...slow, name })) },
      `${Array.from("abcde", (name) => `${name} 114 ms over budget (50 ms)`).join("; ")}; 2 more`,
    ],
    ["the file the props come from", { props: "Card.stories.tsx" }, "mount 31 ms; props from Card.stories.tsx"],
  ])("names %s", (_, given, numbers) => {
    expect(shortReport(report(given))).toBe(`${given.verdict?.toUpperCase() ?? "PASS"} src/Card.tsx  ${numbers}`);
  });

  const old = finding("old", 40, { status: "remaining" });
  it.each<[string, Partial<Report>, string[]]>([
    [
      "leaves out old causes beside new ones",
      { verdict: "fail", metrics: [slower], findings: [old, finding("new", 9, { status: "new" })] },
      ["1. new", "… 1 more"],
    ],
    [
      "names old causes when the old limit is still missed",
      { metrics: [{ ...slow, change: "same", before: 114, fails: false }], findings: [old] },
      ["1. There before this change too: old"],
    ],
    [
      "names a leak, which has no cost",
      { verdict: "fail", findings: [finding("leak", 0, { id: "leak", metric: "unmount" })] },
      ["1. leak"],
    ],
    [
      "names three causes at most",
      { verdict: "fail", metrics: [slow], findings: Array.from("abcde", (name, index) => finding(name, 50 - index)) },
      ["1. a", "2. b", "3. c", "… 2 more"],
    ],
    [
      "leaves out minor and fixed causes",
      { findings: [finding("minor", 4), finding("gone", 90, { status: "fixed" })] },
      [],
    ],
    [
      "names what grows too fast, though it passes",
      { findings: [finding("grows", 70, { id: "superlinear" })] },
      ["1. grows"],
    ],
  ])("%s", (_, given, titles) => {
    const lines = shortReport(report(given))
      .split("\n")
      .map((line) => line.trim());
    expect(lines.filter((line) => /^(\d+\.|…) /.test(line))).toEqual(titles);
  });

  it.each<[string, boolean, Partial<Report>]>([
    ["made-up props", true, { props: "made up from its types" }],
    ["the app's providers", true, { notes: ["Wrapped in providers from src/main.tsx."] }],
    ["a missing provider", false, { notes: ["Wrapped in providers from src/main.tsx, without AuthProvider."] }],
    ["a control nothing listens to", true, { untried: [{ control: "click", reason: "nothing listens to it" }] }],
    [
      "a control left out for time",
      false,
      { untried: [{ control: "click", reason: "only the first 8 controls are measured" }] },
    ],
    ["a gain", false, { metrics: [metric("mount", 31, { change: "faster", before: 60 })] }],
    ["a reason to skip it", true, { verdict: "skip", error: { message: "exports no component" } }],
    [
      "a way to measure it",
      false,
      { verdict: "skip", error: { message: "exports no component", fix: "Measure Page.tsx" } },
    ],
    ["a limit missed like before", false, { metrics: [{ ...slow, fails: false, change: "same", before: 114 }] }],
    ["a failure", false, { verdict: "fail" }],
  ])("among others, with %s, is it enough to count it: %s", (_, isCounted, given) => {
    expect(new ShortText(false).add(report(given)) === undefined).toBe(isCounted);
  });

  it("ends with the ten worst of what fails", () => {
    const reports = Array.from("abcdefghijkl", (name, index) =>
      report({ verdict: "fail", metrics: [{ ...slow, total: 60 + index }], file: `${name}.tsx` }),
    );
    expect(new ShortText(false).summary(reports)).toBe(
      "12 components: 12 fail, 0 error, 0 pass\nWorst first: l.tsx, k.tsx, j.tsx, i.tsx, h.tsx, g.tsx, f.tsx, e.tsx, d.tsx, c.tsx and 2 more",
    );
  });

  it("says once what limits several components, and counts it at the end", () => {
    const short = new ShortText(false);
    const notes = ["No network here."];
    const reports = [
      report({ notes }),
      report({ notes, file: "src/b.tsx" }),
      report({ file: "src/c.tsx", verdict: "skip", error: { message: "exports no component" } }),
      report({ notes: [...notes, "Built without a plugin."], file: "src/d.tsx" }),
    ];
    expect(reports.map((one) => short.add(one))).toEqual([
      "PASS src/Card.tsx  mount 31 ms\n  note: No network here.",
      undefined,
      undefined,
      "PASS src/d.tsx  mount 31 ms\n  note: Built without a plugin.",
    ]);
    expect(short.summary(reports)).toBe(
      "3 components: 0 fail, 0 error, 3 pass; 1 skipped\nSKIP src/c.tsx  exports no component\n3 × note: No network here.",
    );
  });
});

describe("the text for coding agents, after a change", () => {
  it("says what got faster also next to what still fails", () => {
    const faster = metric('click "Sort"', 66, { kind: "interaction", budget: 100, before: 121, change: "faster" });
    expect(shortReport(report({ verdict: "fail", metrics: [slower, faster] }))).toContain(
      'mount 114 ms 3.7× slower than before (31 ms); click "Sort" 66 ms 83% faster than before (121 ms)',
    );
  });

  it("says what the change fixed, also where the component passes", () => {
    const findings = [finding("a leak", 0, { status: "fixed" })];
    expect(shortReport(report({ findings }))).toBe("PASS src/Card.tsx  mount 31 ms\n  Fixed by this change: a leak");
  });
});

describe("the text for people", () => {
  it("calls a step by its whole name, and gives one that throws no time", () => {
    const step = 'click "Recalculate all quarterly revenue numbe…"';
    const long = 'click "Month" → click "Year"';
    const text = formatReport(
      report({
        verdict: "fail",
        metrics: [
          metric("mount", 31),
          metric(step, 1130, { kind: "interaction", budget: 100, fails: true }),
          metric(long, 140, { kind: "interaction", budget: 100, fails: true }),
        ],
        findings: [finding(`${step} throws: no`, 0, { id: "error", metric: step })],
        scaling: { prop: "rows", points: [{ count: 50, ms: 833 }], growth: "linear" },
        given: { rows: [{ id: 1 }, "… 2 more"] },
      }),
    );
    expect(text).toMatch(/^  click "Recalculate all quarterly revenue numbe…" +throws$/m);
    expect(text).toMatch(/^  click "Month" → click "Year" +140 ms {2}over budget/m);
    expect(text).toContain("mount by number of items in `rows` (3 above): 833 ms with 50");
    expect(text).not.toMatch(/1\.13 s|Why .*Recalculate/);
  });

  it.each([40, 48, 60])("keeps numbers, limits and commands whole at %d columns", (width) => {
    const command = "npx 120fps src/components/tables/SettingsPage.tsx --vs HEAD";
    const step = 'click "Recalculate all quarterly revenue numbe…"';
    const rows = metric(step, 1130, { kind: "interaction", budget: 100, fails: true });
    const text = wrap(formatReport(report({ metrics: [rows], next: [`After a change: ${command}`] })), width);
    expect(text).toContain("over budget (100 ms)");
    expect(text).toContain("1.13 s");
    expect(text).toContain(command);
  });

  it.each<[number, number, string]>([
    [100.21, 100, "100.2 ms"],
    [100.04, 100, "100.1 ms"],
    [50.46, 50, "51 ms"],
    [99.97, 100, "100 ms"],
  ])("gives %d the same number in a note as in the table", (total, budget, shown) => {
    const measured = metric("mount", total, { budget, fails: total > budget });
    expect(msOf(measured)).toBe(shown);
    expect(msOf(tidy(report({ metrics: [measured] })).metrics[0]!)).toBe(shown);
  });
});

describe("the JSON report", () => {
  it("marks minor findings and counts every control not tried by its reason", () => {
    const untried = Array.from({ length: 12 }, (_, index) => ({
      control: `${index % 2 ? "click" : "press Enter in"} "${index}"`,
      reason: index < 11 ? "only the first 8 are tried" : "something covers it",
    }));
    const [json] = JSON.parse(toJson([report({ findings: [finding("small", 4)], untried })]));
    expect(json.findings).toMatchObject([{ title: "small", minor: true }]);
    expect(json).toMatchObject({ update: null });
    expect(toJson([report({})])).toMatch(
      /^ {6}\{ "before": null, "change": null, "name": "mount".*"fails": false \}$/m,
    );
    expect(json.untriedReasons).toEqual({
      "only the first 8 are tried": { press: 6, click: 5 },
      "something covers it": { click: 1 },
    });
    // The text names it, so it is one of the ten.
    expect(json.untried[0]).toMatchObject({ control: 'click "11"' });
  });
});
