import path from "node:path";
import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import {
  closeCalls,
  crowded,
  describeError,
  formatMarkdown,
  formatReport,
  formatSummary,
  tidy,
  toJson,
  wrap,
} from "../src/report.js";
import type { Device } from "../src/browser.js";
import { bytesOf } from "../src/memory.js";
import type { Bundle } from "../src/types.js";
import { UserError, type Finding, type Metric, type Report } from "../src/types.js";
import { reportsOf, run, tempDir } from "./files.js";

const report = (overrides: Partial<Report>): Report => ({
  version: "1.0.0",
  file: "src/Table.tsx",
  component: path.parse(overrides.file ?? "Table").name,
  verdict: "pass",
  props: "made up from its types",
  scene: "default",
  domNodes: 12,
  metrics: [],
  findings: [],
  untried: [],
  notes: [],
  next: [],
  ...overrides,
});
const metric = (name: string, total: number, overrides: Partial<Metric> = {}): Metric => ({
  name,
  kind: "mount",
  total,
  layout: 0,
  spread: 0,
  budget: 50,
  fails: false,
  ...overrides,
});
const at = { file: "src/rows.ts", line: 12 };
const finding: Finding = {
  id: "hot-function",
  metric: "mount",
  ms: 80,
  title: "formatRow is slow",
  fix: "Create the formatter once.",
  at,
};

const lines = (overrides: Partial<Report>) =>
  formatReport(report(overrides))
    .split("\n")
    .map((line) => line.trim().replace(/ {2,}/g, " "));

describe("the report", () => {
  it("shows a pass with its numbers and notes, and no complaint", () => {
    const shown = lines({ metrics: [metric("mount", 8)], notes: ["Wrapped in providers from main.tsx."] });
    expect(shown[0]).toBe("PASS src/Table.tsx");
    expect(shown).toEqual(expect.arrayContaining(["mount 8.0 ms", "note: Wrapped in providers from main.tsx."]));
    expect(lines({ next: ["After a change: npx 120fps"] })).toContain("note: After a change: npx 120fps");
  });

  it("shows a failure with the budget, the cause, its place and the fix", () => {
    const shown = lines({
      verdict: "fail",
      component: "Row",
      metrics: [metric("mount", 120, { fails: true })],
      findings: [finding],
    });
    expect(shown[0]).toBe("FAIL src/Table.tsx #Row");
    expect(shown).toEqual(
      expect.arrayContaining([
        "mount 120 ms over budget (50 ms)",
        "1. formatRow is slow",
        "src/rows.ts:12 ~80 ms of mount",
        "→ Create the formatter once.",
      ]),
    );
  });

  it("does not number what costs little in a component within its budgets", () => {
    const shown = (total: number) => lines({ metrics: [metric("mount", total)], findings: [finding] }).join("\n");
    expect(shown(20)).toContain("minor: formatRow is slow");
    expect(shown(60)).toContain("1. formatRow is slow");
    const growing = { ...finding, id: "superlinear" as const, ms: 99 };
    expect(lines({ metrics: [metric("mount", 20)], findings: [growing] })).toContain("1. formatRow is slow");
  });

  it("shows what changed next to the old number", () => {
    const shown = lines({
      metrics: [
        metric("mount", 60, { before: 20, change: "slower", fails: true }),
        metric("update", 70, { before: 71, change: "same" }),
      ],
    });
    expect(shown).toEqual(
      expect.arrayContaining([
        "mount 60 ms 3× slower than before (20 ms)",
        "update 70 ms still over budget (50 ms) same as before (71 ms)",
      ]),
    );
  });

  it("keeps every slow interaction and says how many findings it left out", () => {
    const clicks = Array.from({ length: 8 }, (_, index) =>
      metric(`click ${index}`, 60 + index, { kind: "interaction", fails: true }),
    );
    const shown = lines({
      metrics: [...clicks, metric("click fast", 1, { kind: "interaction" })],
      findings: Array.from({ length: 8 }, () => finding),
    });
    expect(shown.filter((line) => line.startsWith("click "))).toHaveLength(8);
    expect(shown).toContain("… 2 more findings in --json");
    const quick = lines({ verdict: "fail", metrics: clicks.map((click) => ({ ...click, fails: false })) });
    expect(quick.filter((line) => line.startsWith("click "))).toHaveLength(5);
  });

  it.each([
    ["skip", "SKIP src/Table.tsx", { message: "Table.tsx exports no component." }, ["Table.tsx exports no component."]],
    [
      "error",
      "ERROR src/Table.tsx",
      { message: "rows is undefined", at, fix: "Give it real props." },
      ["rows is undefined", "at src/rows.ts:12", "→ Give it real props."],
    ],
  ] as const)("shows why it could not measure: %s", (verdict, first, error, rest) => {
    expect(lines({ verdict, error })).toEqual([first, ...rest]);
  });

  it("shortens the name of a control so that similar ones stay apart", () => {
    const names = ['click "Open the menu of row 1"', 'click "Open the menu of row 1" → click "Save"'];
    const shown = lines({ verdict: "fail", metrics: names.map((name) => metric(name, 1, { kind: "interaction" })) });
    expect(shown).toEqual(expect.arrayContaining(['click "Open the men…row 1" 1.0 ms', 'then click "Save" 1.0 ms']));
  });

  it("puts a component's own text on one line, without control characters", () => {
    const [mount] = tidy(
      report({ metrics: [metric(`click "\x1b[31mBuy\r\u202e${"y".repeat(5000)}"`, 8.123)] }),
    ).metrics;
    expect(mount!.total).toBe(8.1);
    expect(mount!.name).toMatch(/^click "Buy  y{388}…$/);
    expect(formatReport(report({ verdict: "error", error: { message: "a\nPASS src/Fake.tsx" } }))).toBe(
      "ERROR src/Table.tsx\n  a\n    PASS src/Fake.tsx",
    );
  });

  it("asks for a report when 120fps itself breaks, and shows the stack only then", () => {
    expect(describeError(new UserError("No component.", { fix: "Name one." }))).toEqual({
      message: "No component.",
      fix: "Name one.",
    });
    const { kind, message, fix } = describeError(new TypeError("x is undefined"));
    expect([kind, message.split("\n").length]).toEqual(["internal", 4]);
    expect(message).toMatch(/^120fps itself failed: TypeError: x is undefined\n/);
    expect(fix).toMatch(/issues \(120fps [\d.]+, Node v/);
    const long = Object.assign(new Error("chdir"), { code: "ENAMETOOLONG" });
    expect(describeError(long).message).toContain("The path is too long");
  });

  it.each([
    ["what the system refuses", { code: "ENOSPC" }, "setup", "The disk is full"],
    ["a file in place of a folder", { code: "ENOTDIR" }, "setup", "One of its folders is a file"],
    ["a disk that cannot be written", { code: "EROFS" }, "setup", "The disk is read-only"],
    ["a browser that does not start", new UserError("No browser.", { kind: "setup" }), "setup", "No browser."],
  ])("calls %s a fault of the machine and says where to report it", (_, thrown, kind, message) => {
    const error = describeError(thrown);
    expect([error.kind, error.message.startsWith(message)]).toEqual([kind, true]);
    expect(error.fix).toMatch(/not your component\. .+issues \(120fps [\d.]+, Node v/);
  });

  it("keeps a message on one line and hides what a .env file holds, however it is written", () => {
    const secret = "s3cr3t key";
    const forms = [secret, encodeURIComponent(secret), Buffer.from(secret).toString("base64")];
    const { error } = tidy(report({ error: { message: `a ${forms.join(" ")} ${secret}\nPASS` } }), forms);
    expect(error!.message).toBe("a *** *** *** *** PASS");
  });

  it.each([
    ["the end of a label", 'click "Key: live_4…" → click "Save"', 'click "Key: ***…" → click "Save"'],
    ["a text, but what was not cut stays", 'click "Go live_4"', 'click "Go live_4"'],
    ["a text, but not in the path of the file", "src/live_42abc/Card.tsx", "src/live_42abc/Card.tsx"],
  ])("hides what is left of a secret in %s", (_, text, shown) => {
    const at = { file: "src/live_42abc/Card.tsx", line: 1 };
    const { error } = tidy(report({ error: { message: text, at } }), ["live_42abc"]);
    expect(error).toEqual({ message: shown, at });
  });

  it("prints every JSON report with the same fields, the worst first", () => {
    const failing = report({
      file: "src/Slow.tsx",
      verdict: "fail",
      metrics: [metric("mount", 60, { fails: true })],
      findings: [{ id: finding.id, metric: "mount", ms: 80, title: finding.title, fix: finding.fix }],
      untried: Array.from({ length: 30 }, () => ({ control: "hover A", reason: "covered" })),
    });
    const [first, second] = JSON.parse(toJson([report({}), failing], "main"));
    expect(first).toMatchObject({
      file: "src/Slow.tsx",
      base: "main",
      environment: null,
      given: null,
      scaling: null,
      error: null,
      metrics: [{ before: null, change: null }],
      findings: [{ also: [], at: null, status: null, edited: [] }],
      untriedCount: 30,
    });
    expect(first.untried).toHaveLength(10);
    expect(Object.keys(second)).toEqual(Object.keys(first));
  });

  it("shows what became of a finding, where else it costs, what was not tried, and seconds as such", () => {
    const shown = lines({
      metrics: [metric("mount", 1643)],
      findings: [
        { ...finding, status: "remaining", also: ["update"] },
        { ...finding, title: "sortRows is slow", status: "fixed" },
      ],
      untried: [
        { control: "click A", reason: "no value fits, so it is not sent" },
        { control: "hover A", reason: "the same in another row (2 alike)" },
        { control: "click B → hover C", reason: "the same in another row" },
        { control: "click B → drag D", reason: "the same in another row" },
      ],
    });
    expect(shown.slice(3)).toEqual([
      "mount 1.64 s barely over budget (50 ms)",
      "",
      "There before this change too:",
      "1. formatRow is slow",
      "src/rows.ts:12 ~80 ms of mount (also update)",
      "→ Create the formatter once.",
      "Fixed by this change:",
      "2. sortRows is slow",
      "",
      "not tried: click A (no value fits); 2 hover, 1 drag (the same in another row)",
    ]);
  });

  it("lists findings below what they explain, the dearest of each group first, and what else changed", () => {
    const shown = lines({
      verdict: "fail",
      metrics: [
        metric("update", 4, { kind: "update", before: 2, change: "slower", fails: true }),
        metric("mount", 90, { before: 40, change: "slower", fails: true }),
        metric('click "New"', 5, { kind: "interaction" }),
      ],
      findings: [
        { ...finding, title: "A is slow", ms: 20, status: "worse", edited: [{ file: "src/b.ts", line: 3 }] },
        { ...finding, title: "B is slow", ms: 30, status: "new", also: ["update"] },
        { ...finding, title: "C grows", metric: "mount with 800 rows", ms: 900, status: "new" },
        { ...finding, title: "D is slow", ms: 0.4, status: "remaining" },
      ],
    });
    expect(shown.filter((line) => /^(\d\.|~|src|costs|new|update|click)|:$|~/.test(line))).toEqual([
      "update (re-render) 4.0 ms 2× slower than before (2.0 ms)",
      'click "New" 5.0 ms new, no old value',
      "Why mount is slower:",
      "1. B is slow",
      "src/rows.ts:12 ~30 ms of mount (also update)",
      "2. A is slow",
      "src/rows.ts:12 ~20 ms of mount",
      "costs more since this changed: src/b.ts:3",
      "Added by this change:",
      "3. C grows",
      "src/rows.ts:12 ~900 ms of mount with 800 rows",
      "There before this change too:",
      "4. D is slow",
      "src/rows.ts:12 mount",
    ]);
  });

  it("wraps between words, below the start of the text, and keeps places in one piece", () => {
    const text = "  1. A callback is slow\n     src/components/Table.tsx:120  mount\n  mount  9 ms";
    expect(wrap(text, 20).split("\n")).toEqual([
      "  1. A callback is",
      "     slow",
      "     src/components/Table.tsx:120",
      "     mount",
      "  mount  9 ms",
    ]);
  });

  it("keeps the verdict beside a long path and goes on below the number on a narrow screen", () => {
    expect(wrap("FAIL src/components/Table.tsx", 20)).toBe("FAIL src/components/Table.tsx");
    expect(wrap("  mount    60 ms  3× slower than before", 30).split("\n")).toEqual([
      "  mount    60 ms  3× slower",
      "           than before",
    ]);
  });

  it("gives files that were not measured for one reason one row", () => {
    const skipped = ["a.ts", "b.ts", "c.ts", "d.ts"].map((file) =>
      report({ file, component: "", verdict: "skip", error: { message: "Cannot be compared." } }),
    );
    expect(formatSummary(skipped, "main").split("\n")).toEqual([
      "No component to measure compared with main; 4 skipped",
      "SKIP  a.ts, b.ts, c.ts and 1 more  Cannot be compared.",
    ]);
  });

  it("ends with the counts and what did not pass, the worst problem of the worst first", () => {
    const failing = (file: string, ...metrics: Metric[]) => report({ file, verdict: "fail", metrics });
    const reports = [
      report({ file: "src/format.ts", verdict: "skip", error: { message: "format.ts exports no component." } }),
      report({}),
      failing("src/Slow.tsx", metric("update", 60, { fails: true }), metric("mount", 100, { fails: true })),
      report({ file: "src/Broken.tsx", verdict: "error", error: { message: "rows is undefined\n    at x" } }),
      failing("src/Slower.tsx", metric("mount", 60, { before: 20, change: "slower", fails: true })),
      report({ file: "src/Leak.tsx", verdict: "fail", findings: [finding] }),
    ];
    expect(formatSummary(reports, "main").split("\n")).toEqual([
      "5 components compared with main: 3 fail, 1 error, 1 pass; 1 skipped",
      "FAIL  src/Slower.tsx  mount 60 ms 3× slower than before (20 ms)",
      "FAIL  src/Slow.tsx  mount 100 ms over budget (50 ms)",
      "FAIL  src/Leak.tsx  formatRow is slow",
      "ERROR src/Broken.tsx  rows is undefined",
      "SKIP  src/format.ts  format.ts exports no component.",
    ]);
  });

  it.each([
    [
      "barely over it",
      [metric("mount", 52.4), metric("update", 53)],
      "Only a little over budget, so another run may decide otherwise: mount by 3 ms, update by 3 ms.",
    ],
    [
      "failing by little",
      [metric("update", 57, { fails: true })],
      "Only a little over budget, so another run may decide otherwise: update by 7 ms.",
    ],
    ["not over it, or by too much", [metric("mount", 49), metric("update", 63, { fails: true })], false],
    ["slower than before", [metric("mount", 52, { before: 40, change: "slower", fails: true })], false],
    ["decided by the comparison", [metric("update", 17, { before: 17, change: "same" })], false],
    [
      "barely over a budget of the user, and as slow as before",
      [metric("mount", 51, { before: 50, change: "same" })],
      "Only a little over budget, so another run may decide otherwise: mount by 1 ms.",
    ],
  ])("says that a verdict is close: %s", (_, metrics, note) => {
    expect(closeCalls(metrics, { mount: 50 })).toBe(note);
  });

  it.each([
    ["full", 9, 91, expect.stringMatching(/over 90 % in use/)],
    ["busy", 11, 89, false],
  ])("says when the processor was %s", (_, idle, user, note) => {
    const at = (idle: number, user: number) => [
      { model: "", speed: 0, times: { user, nice: 0, sys: 0, idle, irq: 0 } },
    ];
    expect(crowded(at(5000, 0), at(5000 + idle, user))).toEqual(note);
  });

  it("writes one markdown row per component with the verdict, slow metric and cause", () => {
    const rows = formatMarkdown([
      report({
        verdict: "fail",
        metrics: [metric("mount", 120, { fails: true }), metric("update", 4)],
        findings: [finding],
      }),
      report({
        file: "src/List.tsx",
        verdict: "fail",
        metrics: [metric("mount", 60, { before: 20, change: "slower", fails: true })],
        findings: [finding],
      }),
      report({ file: "src/Near.tsx", metrics: [metric("click <p>", 51)] }),
      report({ file: "src/Broken.tsx", verdict: "error", error: { message: "a | b\nis not a function" } }),
      ...["a.ts", "b.ts"].map((file) => report({ file, verdict: "skip", error: { message: "No component." } })),
    ]).split("\n");
    expect(rows).toEqual(
      expect.arrayContaining([
        "| ❌ FAIL | `src/Table.tsx` | mount 120 ms over budget (50 ms) | formatRow is slow (`src/rows.ts:12`) |",
        "| ❌ FAIL | `src/List.tsx` | mount 60 ms 3× slower than before (20 ms) | formatRow is slow (`src/rows.ts:12`) |",
        "| ⚠️ ERROR | `src/Broken.tsx` | a \\| b is not a function |  |",
        "| ✅ PASS | `src/Near.tsx` | click &lt;p> 51 ms barely over budget (50 ms) |  |",
        "| ➖ SKIP | `a.ts, b.ts` | No component. |  |",
      ]),
    );
  });
});

describe("the browser", () => {
  it.each([
    ["ps on Linux", "    1  688\n  123  1368\n  124  4212\n"],
    ["ps on macOS", "    1  22336\n  123   1368\n12345 432912\n"],
    [
      "tasklist in English",
      '"chrome.exe","1123","Console","1","5 K"\r\n"chrome.exe","123","Console","1","1,368 K"\r\n',
    ],
    [
      "tasklist in French",
      '"chrome.exe","123","Console","1","1\u202f368 K"\r\n"chrome.exe","124","Console","1","9 K"\r\n',
    ],
  ])("reads the memory of one process from %s", (_, rows) => {
    expect(bytesOf(123, rows)).toBe(1368 * 1024);
  });

  it("does not count the measuring itself as work", async () => {
    const { Device, Stage } = (await import("../dist/browser.js" as string)) as typeof import("../src/browser.js");
    const api = "{ ready: true, errors: [], settle: async () => {}, finishAnimations() {}, animate() {} }";
    const html = `<body><script>window.__fps = ${api};</script></body>`;
    const device = await Device.start();
    try {
      const stage = await Stage.open(device, { html, assets: new Map(), publicDir: "" } as unknown as Bundle);
      await stage.ready();
      const empty = [];
      for (let round = 0; round < 9; round++)
        empty.push((await stage.cost(() => stage.run(() => window.__fps.settle()))).total);
      // Times are those of the reference device: this one is now a thousand times slower than that.
      Object.defineProperty(device, "factor", { get: () => 1000 });
      const work = await stage.cost(() => stage.run(() => void Array.from({ length: 3e5 }, String).sort()));
      expect(empty.sort((a, b) => a - b)[4]).toBeLessThan(0.3);
      expect(work.total).toBeGreaterThan(5000);
    } finally {
      await device.browser.close();
    }
  });

  /** At most 300 MB, against a limit of 150 MB. */
  it.each([
    ["one timer at a time", "let left = 30; const add = () => { keep(); if (--left) setTimeout(add, 20); }; add();"],
    ["in one go", "for (let i = 0; i < 30; i++) keep(); const end = Date.now() + 5000; while (Date.now() < end);"],
  ])("stops a page that takes more and more memory %s, and goes on when it died", async (_, work) => {
    const { Device, Stage } = (await import("../dist/browser.js" as string)) as typeof import("../src/browser.js");
    const keep = "const keep = () => (window.kept ??= []).push(new Uint8Array(1e7).fill(1));";
    const html = `<body><script>${keep} window.start = () => { ${work} };</script></body>`;
    const bundle = { html, assets: new Map(), publicDir: "" } as unknown as Bundle;
    const device = await Device.start();
    try {
      const stage = await Stage.open(device, bundle, 1.5e8);
      const steps = [
        () => stage.run("() => void start()" as never),
        () => stage.run(() => new Promise((done) => setTimeout(done, 5000))),
      ];
      await expect(
        (async () => {
          for (const step of steps) await step();
        })(),
      ).rejects.toMatchObject({
        message: "It takes more than 0.15 GB of memory.",
        details: { kind: "render" },
      });
      await device.browser.close();
      expect(await (await Stage.open(device, bundle)).run(() => 1)).toBe(1);
    } finally {
      await device.browser.close();
    }
  });

  it("goes on when most of the memory is only garbage", async () => {
    const { Device, Stage } = (await import("../dist/browser.js" as string)) as typeof import("../src/browser.js");
    const device = await Device.start();
    try {
      const bundle = { html: "<body></body>", assets: new Map(), publicDir: "" } as unknown as Bundle;
      const stage = await Stage.open(device, bundle, 1.5e8);
      const work = () => Array.from({ length: 25 }, () => new Array(1e6).fill(0.5)).length;
      expect(await stage.run(work)).toBe(25);
      await new Promise((done) => setTimeout(done, 1500));
      expect(await stage.run(() => 1)).toBe(1);
    } finally {
      await device.browser.close();
    }
  });

  it.each([
    { crashes: 1, when: "loads", verdict: "pass", message: undefined },
    { crashes: 1, when: "is timed", verdict: "pass", message: undefined },
    { crashes: 2, when: "loads", verdict: "error", message: expect.stringMatching(/^The page crashed twice/) },
    { crashes: 2, when: "is clicked", verdict: "error", message: expect.stringMatching(/^The page crashed twice/) },
  ])("blames the component only when its page crashes twice: $crashes, when it $when", async (example) => {
    const { crashes, when, verdict, message } = example;
    const { Device } = (await import("../dist/browser.js" as string)) as typeof import("../src/browser.js");
    const { measure } = (await import("../dist/measure.js" as string)) as typeof import("../src/measure.js");
    const device = await Device.start();
    const newContext = device.newContext.bind(device);
    let left = crashes;
    device.newContext = async (options) => {
      const context = await newContext(options);
      if (left > 0 && when === "is timed") {
        const newSession = context.newCDPSession.bind(context);
        context.newCDPSession = async (page) => {
          const session = await newSession(page as Page);
          const send = session.send.bind(session) as (...call: unknown[]) => Promise<never>;
          session.send = async (method: string, ...rest: unknown[]) => {
            if (method === "Performance.getMetrics" && left-- > 0) {
              void send("Page.crash").catch(() => {});
              await (page as Page).waitForEvent("crash");
            }
            return send(method, ...rest);
          };
          return session;
        };
      } else if (left-- > 0)
        context.once("page", (page) => {
          const crash = async () => (await context.newCDPSession(page)).send("Page.crash");
          if (when === "loads") page.once("domcontentloaded", () => void crash().catch(() => {}));
          else
            page.mouse.up = async () => {
              void crash().catch(() => {});
              await page.waitForEvent("crash");
              // What an action says that was cut off, whatever the reason.
              throw new Error("mouse.up: Target page, context or browser has been closed");
            };
        });
      return context;
    };
    const file = path.join(import.meta.dirname, `fixtures/react/${when === "is clicked" ? "Freeze" : "Greeting"}.tsx`);
    try {
      const report = await measure(file, { device: Promise.resolve(device), budgets: {} });
      expect({ verdict: report.verdict, message: report.error?.message }).toEqual({ verdict, message });
    } finally {
      await device.browser.close();
    }
  });

  it("reports a component whose browser died twice, so that the next one gets its turn", async () => {
    const { measure } = (await import("../dist/measure.js" as string)) as typeof import("../src/measure.js");
    const newContext = () => Promise.reject(new Error("the browser is gone"));
    const isWarm = newContext();
    isWarm.catch(() => {});
    const device = { isWarm, newContext, closePages: async () => {} } as unknown as Device;
    const file = path.join(import.meta.dirname, "fixtures/react/Greeting.tsx");
    const report = await measure(file, { device: Promise.resolve(device), budgets: {} });
    expect(report).toMatchObject({
      verdict: "error",
      error: { message: expect.stringContaining("the browser is gone") },
    });
  });

  it("says what a build that fails did without", async () => {
    const manifest = JSON.stringify({ babel: { plugins: ["macros"] } });
    const root = tempDir({ "package.json": manifest, "Card.jsx": "export default () => <p>{</p>;\n" });
    const [card] = reportsOf(await run(root, ["Card.jsx", "--json"])).reports;
    expect(card).toMatchObject({
      verdict: "error",
      error: { kind: "build" },
      notes: ["Built without babel.plugins of package.json."],
    });
  });

  // Elsewhere it is found at a fixed path.
  it.runIf(process.platform === "win32")("that cannot be had is one short error with a way out", async () => {
    const root = tempDir({ "package.json": "{}", "Card.jsx": "export default () => <p>Card</p>;\n" });
    // Windows sets PROGRAMFILES anew from PROGRAMW6432 for every process.
    const programs = ["PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432"];
    const places = ["HOMEDRIVE", "LOCALAPPDATA", "PLAYWRIGHT_BROWSERS_PATH", ...programs];
    const env = { ...Object.fromEntries(places.map((name) => [name, root])), HTTPS_PROXY: "http://127.0.0.1:9" };
    const { code, stdout, stderr } = await run(root, ["Card.jsx"], { env: { ...env, CHROME_PATH: "C:/none.exe" } });
    const said = `${stdout}${stderr}`.replace(/^(Card\.jsx(: [\w ]+)?|No Chromium, Chrome or Edge found.*)…\n/gm, "");
    expect(said.replace(/(?<=start )\(.+?\)(?=\. connect)|\(120fps .*\)/g, "(…)")).toBe(
      "Could not start a browser: CHROME_PATH C:/none.exe did not start (…). connect ECONNREFUSED 127.0.0.1:9\n→ Set CHROME_PATH to a Chrome or Chromium you have, or HTTPS_PROXY to download one through your proxy.\nThis is about this machine or installation, not your component. If 120fps is wrong, report it: https://github.com/justinschmitz97/120fps/issues (…)\n",
    );
    expect(code).toBe(2);
  });
});

describe("what affects the numbers", () => {
  it("is named: another browser, fallback fonts, and a component that keeps rendering itself", async () => {
    const root = tempDir({
      "package.json": '{ "private": true, "dependencies": { "react": "*", "react-dom": "*" } }',
      "Ticker.tsx": `import { useEffect, useState } from "react";
Object.defineProperty(document.fonts, "ready", { get: () => new Promise(() => {}) });
export default function Ticker() {
  const [ticks, setTicks] = useState(0);
  useEffect(() => void setTimeout(setTicks, 10, ticks + 1), [ticks]);
  return <p>{ticks}</p>;
}
`,
    });
    const env = { CHROME_PATH: path.join(root, "no-chrome") };
    const [report] = reportsOf(await run(root, ["Ticker.tsx", "--json"], { env })).reports;
    expect(report!.environment).toMatchObject({ browserVersion: expect.stringMatching(/^\d+\./), build: "production" });
    expect(report!.notes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^CHROME_PATH .*no-chrome did not start \(.+\), so [\w ]+ [\d.]+ measured\.$/),
        "Fonts did not load within 2 s, so the numbers were taken with fallback fonts.",
      ]),
    );
    expect(report!.findings.map(({ id }) => id)).toContain("idle-work");
  });
});
