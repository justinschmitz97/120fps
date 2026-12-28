import { setTimeout as sleep } from "node:timers/promises";
import type { Stage } from "./browser.js";
import { LEAK_CYCLES, LONGEST_ANIMATION_MS, LEAK_LOOK_MS } from "./limits.js";
import { locateFrame, locateStack } from "./locate.js";
import { isCore } from "./profile.js";
import type { Finding, Location } from "./types.js";

/** Without the framework, which starts the same effect from elsewhere when it was held up. */
const withoutFramework = ({ bundle }: Stage, stack: string) =>
  stack
    .split("\n")
    .filter((line) => !isCore(locateFrame(bundle, line)?.external ?? ""))
    .join("\n");

const findFrequent = (stage: Stage, starts: string[], mounts: number) =>
  [...Map.groupBy(starts, (start) => withoutFramework(stage, start))]
    .filter(([, { length }]) => length >= mounts)
    .map(([start]) => start);

/** What is due for so many mounts, by what started it, except what was due at the last look. */
async function findDue(stage: Stage, mounts: number): Promise<string[]> {
  const due = await stage.run(() => {
    const { timers } = window.__fps;
    const starts = Object.values(timers.due);
    timers.due = {};
    return starts;
  });
  return findFrequent(stage, due, mounts);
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
  for (let waited = 0; loops.length && waited < LONGEST_ANIMATION_MS; waited += LEAK_LOOK_MS) {
    await sleep(LEAK_LOOK_MS);
    const again = await findDue(stage, LEAK_CYCLES);
    loops = loops.filter((timer) => again.includes(timer));
  }
  const handles = await stage.run(() => [...(window.__fps.handles?.values() ?? [])]);
  await stage.animate(false);
  const kindOf = (leak: string) => leak.split(" Error", 1).join();
  return [
    ...findFrequent(stage, handles, LEAK_CYCLES).flatMap((leak) => describeLeak(stage, leak, kindOf(leak))),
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
  const fix = `${stage.bundle.framework.words.cleanup} ${startsHere(stage, at) ? own : foreign}.`;
  return [{ id: "leak", metric: "unmount", ms: 0, title: `Every mount leaves a ${kind} behind`, fix, at }];
}

/** Whether the project itself starts it on this line, and not something that is called there. */
export const startsHere = ({ bundle }: Stage, { file, line }: Location) =>
  /setInterval|setTimeout|requestAnimationFrame|addEventListener/.test(
    bundle.sourceOf(file).split("\n")[line - 1] ?? "",
  );
