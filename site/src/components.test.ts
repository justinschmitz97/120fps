import { createRawSnippet, flushSync, mount, unmount, type Component } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import Button from "./Button.svelte";
import Checkbox from "./Checkbox.svelte";
import CodeBlock from "./CodeBlock.svelte";
import CopyLine from "./CopyLine.svelte";
import { columnsOf } from "./patterns";
import RadioGroup from "./RadioGroup.svelte";

const children = createRawSnippet(() => ({ render: () => "<b>Run</b>" }));
const find = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

let mounted: object | undefined;
function render<P extends Record<string, unknown>>(component: Component<P, object, string>, props: P) {
  mounted = mount(component, { target: document.body, props });
  flushSync();
}

afterEach(async () => {
  if (mounted) await unmount(mounted);
  mounted = undefined;
});

it("turns a drawing into one path per column and leaves out empty columns", () => {
  expect(columnsOf(["#..", "#.#"])).toEqual(["M0.5 0.5h0M0.5 1.5h0", "M2.5 1.5h0"]);
});

it.each([
  { status: "idle", calls: 1, announced: "" },
  { status: "busy", calls: 0, announced: "Measuring" },
  { status: "done", calls: 1, announced: "Fast" },
] as const)("passes on $calls clicks and announces '$announced' while $status", ({ status, calls, announced }) => {
  const onclick = vi.fn();
  render(Button, { children, status, busyLabel: "Measuring", doneLabel: "Fast", onclick });
  const click = new MouseEvent("click", { cancelable: true, bubbles: true });
  find("button").dispatchEvent(click);
  expect(onclick).toHaveBeenCalledTimes(calls);
  expect(click.defaultPrevented).toBe(calls === 0);
  expect(find("[role=status]").textContent).toBe(announced);
});

it("links description and error to the checkbox", () => {
  render(Checkbox, { children, description: "Read it first.", error: "Accept it." });
  const input = find("input");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe(
    "Read it first. Accept it.",
  );
});

it("shows a change without its signs and keeps the indent", () => {
  render(CodeBlock, { title: "a.ts", kind: "diff", code: "-  old();\n+  if (a)\n+    fresh();" });
  const lines = [...document.querySelectorAll<HTMLElement>(".line")].map(
    (line) => `${line.localName} ${line.style.getPropertyValue("--indent")} ${line.textContent}`,
  );
  expect(lines).toEqual(["del 2 old();", "ins 2 if (a)", "ins 4 fresh();"]);
});

it("points out the slow place and the verdicts in console output", () => {
  render(CodeBlock, {
    title: "npx 120fps",
    kind: "output",
    code: "FAIL src/a.tsx\n  click  300 ms  over budget (100 ms)\n     src/a.tsx:9  ~290 ms",
  });
  expect([...document.querySelectorAll("pre b")].map((part) => part.textContent)).toEqual(["FAIL", "over budget"]);
  expect(find("mark").textContent).toBe("src/a.tsx:9  ~290 ms");
});

it("copies a snippet as it was written", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const code = "- run: npm ci\n  with:\n    depth: 0";
  render(CodeBlock, { title: "Steps", code });

  find<HTMLButtonElement>("button[aria-label='Copy Steps']").click();
  await vi.waitFor(() => expect(find("[role=status]").textContent).toBe("Copied"));
  expect(writeText).toHaveBeenCalledWith(code);
});

it("copies a command and says so", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  render(CopyLine, { text: "npx 120fps" });

  find<HTMLButtonElement>("button").click();

  await vi.waitFor(() => expect(find("[role=status]").textContent).toBe("Copied"));
  expect(writeText).toHaveBeenCalledWith("npx 120fps");
});

it("sends the light from the old radio to the new one, down and back up", () => {
  const options = ["a", "b", "c", "d"].map((value) => ({ value, label: value }));
  render(RadioGroup, { legend: "Letters", options, value: "a" });
  const rails = () =>
    [...document.querySelectorAll<HTMLElement>(".rail")].map(
      (rail) => rail.dataset.direction && `${rail.dataset.direction} ${rail.style.getPropertyValue("--order")}`,
    );
  const pick = (value: string) => {
    find<HTMLInputElement>(`input[value=${value}]`).click();
    flushSync();
  };

  expect(rails()).toEqual([undefined, undefined, undefined]);
  pick("c");
  expect(rails()).toEqual(["down 0", "down 1", undefined]);
  pick("d");
  expect(rails()).toEqual([undefined, undefined, "down 0"]);
  pick("b");
  expect(rails()).toEqual([undefined, "up 1", "up 0"]);
});
