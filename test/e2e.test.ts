import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { causes, lineOf, measure, tempDir, write } from "./files.js";
import { commitAll } from "./git.js";

const REACT = path.join(import.meta.dirname, "fixtures/react");
const VUE = path.join(import.meta.dirname, "fixtures/vue");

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
    ["an exception in one of several controls", REACT, "Toolbar.tsx", "error", "throw new"],
    ["a slow computed in Vue", VUE, "Total.vue", "hot-function", "while ("],
    ["a slow click on a plain element in Vue", VUE, "Picker.vue", "hot-function", "while ("],
  ])("fails %s and points at its line", async (_, cwd, file, id, text) => {
    const { code, reports } = await measure(cwd, file);
    expect(reports[0]!.verdict).toBe("fail");
    expect(causes(reports[0]!)).toContain(`${id} ${file}:${lineOf(path.join(cwd, file), text)}`);
    expect(code).toBe(1);
  });

  it("uses fields and keys like a person and names what it leaves out", async () => {
    const { reports } = await measure(REACT, "Controls.tsx");
    const { metrics, notes, given } = reports[0]!;
    expect(metrics.slice(2).map(({ name }) => name)).toEqual([
      'type "Filter"',
      'press ArrowUp in "Day"',
      'click "Open"',
      'click "Row"',
      'press Enter in "Filter"',
      'press Escape in "Filter"',
    ]);
    // A busy machine adds that a number varies.
    expect(notes.filter((note) => !note.includes("varies by"))).toEqual([
      'Not tried: 10 more controls (drag Card, Row, click "Covered" (covered)).',
    ]);
    expect(given).toEqual({ title: "Title" });
  });

  it("measures 8 controls and what a click reveals, and names the rest", async () => {
    const { reports } = await measure(REACT, "Menu.tsx");
    const { metrics, notes } = reports[0]!;
    const first = ["File", "Edit", "View", "Insert", "Format", "Tools", "Window", "Help"];
    expect(metrics.slice(2).map(({ name }) => name)).toEqual([
      ...first.map((name) => `click "${name}"`),
      'click "File" → click "Delete"',
    ]);
    expect(notes).toContain('Not tried: 1 more control (click "Close").');
  });

  it("reports a component that throws and still measures the next one", async () => {
    const { code, reports } = await measure(REACT, "Crash.tsx", "Greeting.tsx");
    expect(reports.map(({ verdict }) => verdict)).toEqual(["error", "pass"]);
    expect(reports[0]!.error).toMatchObject({
      message: "price list is missing",
      at: { line: lineOf(path.join(REACT, "Crash.tsx"), "throw new Error") },
    });
    expect(code).toBe(2);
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
      expect(code).toBe(1);
    });
  });
});
