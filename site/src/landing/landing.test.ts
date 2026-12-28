import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import { demos } from "./content";
import { recordLag } from "./lag";
import OneKeystroke from "./OneKeystroke.svelte";
import { COLUMNS, createTrail, ROWS } from "./trail";

// jsdom has no layout and no animations, so every motion is over at once
Element.prototype.getAnimations = () => [];
const animate = vi.fn<Element["animate"]>();
Element.prototype.animate = animate;
class Observer {
  observe(_: Element) {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", Observer);
const arrivals = new Map<Element, () => void>();
vi.stubGlobal(
  "IntersectionObserver",
  class extends Observer {
    constructor(private report: (entries: { isIntersecting: boolean }[]) => void) {
      super();
    }
    observe(element: Element) {
      arrivals.set(element, () => this.report([{ isIntersecting: true }]));
    }
  },
);
const scrollToSamples = () => arrivals.get(document.querySelector(".samples:has(> .sample)")!)!();
vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));

function openPage() {
  const page = mount(OneKeystroke, { target: document.body });
  onTestFinished(() => unmount(page));
  flushSync();
}

it("flips every letter of the headline once, and again under the pointer", () => {
  animate.mockClear();
  openPage();
  const letters = document.querySelectorAll("h1 .letter");
  expect(animate.mock.contexts).toEqual([...letters]);

  letters[0].parentElement!.dispatchEvent(new Event("pointerenter"));
  expect(animate.mock.contexts.slice(letters.length)).toEqual([letters[0]]);
});

it("reads the time of the interaction out of each recorded scan", () => {
  expect(demos.map(({ before, after }) => [before.ms, after.ms])).toEqual([
    [333, 21],
    [415, 5.3],
    [363, 22],
    [228, 17],
    [171, 7.1],
    [166, 72],
  ]);
});

it("shows a fast component under the hand and a slow one where the hand was when the work began", () => {
  const start = { x: 0.1, y: 0.5 };
  const end = { x: 0.9, y: 0.5 };
  const isLit = ({ dots }: ReturnType<typeof createTrail>, { x, y }: typeof start) =>
    dots[Math.floor(y * ROWS) * COLUMNS + Math.floor(x * COLUMNS)] > 0.9;
  const fast = createTrail(0);
  const slow = createTrail(300);
  for (const trail of [fast, slow]) trail.follow(start, 0);

  expect(fast.follow(end, 100)).toBe(true);
  expect(isLit(fast, end)).toBe(true);
  expect(slow.follow(end, 100)).toBe(false);

  slow.follow(end, 300);
  expect(isLit(slow, end)).toBe(false);
  slow.follow(end, 600);
  expect(isLit(slow, end)).toBe(true);
});

it("reports one lag for the click and input events of a single tap", () => {
  vi.useFakeTimers();
  const report = vi.fn();
  const box = document.createElement("input");
  box.type = "checkbox";
  document.body.append(box);
  const stop = recordLag(report)(box);

  box.click();
  vi.advanceTimersByTime(100);
  expect(report).toHaveBeenCalledTimes(1);

  stop();
  box.click();
  vi.advanceTimersByTime(100);
  expect(report).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

it("runs the slow gallery first, once somebody comes near, and the fixed one after the switch", async () => {
  openPage();
  const slider = () => document.querySelector("[aria-label='Zoom']");
  await import("../demos");
  expect(slider()).toBeNull();
  scrollToSamples();
  await vi.waitFor(() => expect(slider()).not.toBeNull());
  const slow = slider();

  document.querySelector<HTMLInputElement>("input[value=after]")!.click();
  flushSync();
  await vi.waitFor(() => {
    expect(slider()).not.toBeNull();
    expect(slider()).not.toBe(slow);
  });
});

it("starts with the first sample, opens one at a time and closes it with a second click", async () => {
  openPage();
  const rows = [...document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")];
  const opened = () => rows.filter((row) => row.ariaExpanded === "true").map((row) => row.firstChild!.textContent);
  const search = rows.find((row) => row.textContent.includes("Search"))!;
  const slider = () => document.querySelector("[aria-label='Zoom']");
  const field = () => document.querySelector("[aria-label='Search customers']");
  scrollToSamples();
  await vi.waitFor(() => expect(slider()).not.toBeNull());
  expect(opened()).toEqual(["Gallery"]);
  expect(field()).toBeNull();

  search.click();
  await vi.waitFor(() => expect(field()).not.toBeNull());
  expect(opened()).toEqual(["Search"]);
  expect(slider()).toBeNull();

  search.click();
  await vi.waitFor(() => expect(field()).toBeNull());
  expect(opened()).toEqual([]);
});

it("puts each benefit next to the lines of the report that prove it", () => {
  openPage();
  const brightBeside = (benefit: string) => {
    const note = [...document.querySelectorAll("li")].find(
      (item) => item.querySelector("h3")?.textContent === benefit,
    )!;
    return [...note.querySelectorAll("pre b")].map((piece) => piece.textContent);
  };

  expect(brightBeside("Nothing to set up")).toEqual([
    "npx 120fps src/ui/CustomerSearch.tsx",
    "FAIL",
    ...Array(3).fill("over budget"),
  ]);
  expect(brightBeside("A line to change")).toEqual([
    "src/ui/CustomerSearch.tsx:9",
    "~348 ms",
    expect.stringMatching(/^→ /),
  ]);
  expect(brightBeside("Phone times on a laptop")).toEqual(["production build", "times of a mid-range phone"]);
  expect(brightBeside("Proof that the fix worked")).toEqual([
    "npx 120fps src/ui/CustomerSearch.tsx --vs HEAD",
    "PASS",
    ...Array(3).fill(expect.stringContaining("faster than before")),
  ]);
});
