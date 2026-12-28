import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import Annoyances from "./Annoyances.svelte";
import { call } from "./Call.svelte";
import { fingerAt, REST } from "./finger";
import { gallery } from "./Gallery.svelte";
import { photo } from "./Photo.svelte";
import { search } from "./Search.svelte";
import { tickets } from "./Tickets.svelte";

it("moves the finger smoothly to a spot and keeps it there until the next move", () => {
  const spots = { rest: { x: 0, y: 0 }, field: { x: 10, y: 20 } };
  const moves = [
    { at: 0, to: "rest", travel: 0 },
    { at: 1000, to: "field", travel: 400 },
    { at: 2000, to: "field", travel: 100, dx: 1, dy: -1 },
  ];
  expect([0, 500, 800, 1000, 1700, 2000, 9000].map((ms) => fingerAt(moves, spots, ms))).toEqual([
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 5, y: 10 },
    { x: 10, y: 20 },
    { x: 10, y: 20 },
    { x: 11, y: 19 },
    { x: 11, y: 19 },
  ]);
});

it.each(Object.entries({ search, photo, tickets, gallery, call }))(
  "gives the finger time for every move of %s and lets it rest at the end",
  (_, script) => {
    const { moves, lengthMs } = script;
    moves.slice(1).forEach(({ at, travel }, i) => expect(at - travel).toBeGreaterThanOrEqual(moves[i].at));
    expect([moves[0].to, moves[moves.length - 1].to]).toEqual([REST, REST]);
    expect(moves[moves.length - 1].at).toBeLessThan(lengthMs);
  },
);

it("can be paused and played again", () => {
  class Observer {
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  const examples = mount(Annoyances, { target: document.body });
  onTestFinished(() => unmount(examples));
  flushSync();
  const button = document.querySelector("button")!;

  button.click();
  flushSync();
  expect(button.ariaLabel).toBe("Play the examples");

  button.click();
  flushSync();
  expect(button.ariaLabel).toBe("Pause the examples");
});
