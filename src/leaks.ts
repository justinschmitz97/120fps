import { setTimeout as sleep } from "node:timers/promises";
import type { Stage } from "./browser.js";
import { LEAK_CYCLES } from "./limits.js";
import { locateStack } from "./locate.js";
import type { Finding, Location } from "./types.js";

/** Confetti and numbers that count up end by themselves until then. */
export const LONGEST_ANIMATION_MS = 5000;

const findFrequent = (starts: string[], mounts: number) =>
  [...Map.groupBy(starts, String)].filter(([, { length }]) => length >= mounts).map(([start]) => start);

/** What is due for so many mounts, by what started it, except what was due at the last look. */
async function findDue(stage: Stage, mounts: number): Promise<string[]> {
  const due = await stage.run(() => {
    const { timers } = window.__fps;
    const starts = Object.values(timers.due);
    timers.due = {};
    return starts;
  });
  return findFrequent(due, mounts);
}

export async function findLeaks(stage: Stage): Promise<Finding[]> {
  await stage.run(() => window.__fps.traceTimers());
  await stage.step("unmount");
  // Loops of the whole app, or of earlier mounts, which nobody saw starting.
  const old = await findDue(stage, 1);
  await stage.run(() => void (window.__fps.handles = new Map()));
  for (let cycle = 0; cycle < LEAK_CYCLES; cycle++) {
    await stage.step("render", stage.scene);
    await stage.step("unmount");
  }
  let loops = (await findDue(stage, LEAK_CYCLES)).filter((timer) => !old.includes(timer));
  await stage.animate(true);
  for (let waited = 0; loops.length && waited < LONGEST_ANIMATION_MS; waited += 1000) {
    await sleep(1000);
    const again = await findDue(stage, LEAK_CYCLES);
    loops = loops.filter((timer) => again.includes(timer));
  }
  const handles = await stage.run(() => [...(window.__fps.handles?.values() ?? [])]);
  await stage.animate(false);
  const kindOf = (leak: string) => leak.split(" Error", 1).join();
  return [
    ...findFrequent(handles, LEAK_CYCLES).flatMap((leak) => describeLeak(stage, leak, kindOf(leak))),
    ...loops.flatMap((leak) => describeLeak(stage, leak, `${kindOf(leak)} loop`)),
  ];
}

function describeLeak(stage: Stage, leak: string, kind: string): Finding[] {
  const at = locateStack(stage, leak);
  if (!at) return [];
  const end = /Interval/.test(kind) ? "clearInterval()" : "cancelAnimationFrame() or clearTimeout() with the latest id";
  const own = kind.endsWith("listener") ? "remove the very same listener with the same options" : `call ${end}`;
  const foreign =
    "end what this starts: call what it returns, or the destroy(), dispose() or unsubscribe() of that. If it has none, update that package";
  const place = stage.bundle.framework.id === "vue" ? "In onUnmounted, " : "Return a function from the effect to ";
  const fix = `${place}${startsHere(stage, at) ? own : foreign}.`;
  return [{ id: "leak", metric: "unmount", ms: 0, title: `Every mount leaves a ${kind} behind`, fix, at }];
}

/** Whether the project itself starts it on this line, and not something that is called there. */
export const startsHere = ({ bundle }: Stage, { file, line }: Location) =>
  /setInterval|setTimeout|requestAnimationFrame|addEventListener/.test(
    bundle.sourceOf(file).split("\n")[line - 1] ?? "",
  );
