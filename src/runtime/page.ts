// The last of the scripts: what node and the harness call in the page.
import { HELD_MS, LAZY_PARTS_MS } from "../limits.js";
import { aim, choose, dropPoint, effect, watch } from "./actions.js";
import { finishAnimations, idle, isSettled, isWaiting, now, postTask, settle, startTimer } from "./clock.js";
import { startRecording, stopRecording } from "./commits.js";
import { findControls } from "./controls.js";
import { report } from "./errors.js";
import { reportCaught } from "./fibers.js";
import { longestList } from "./lists.js";
import { domNodes, labelOf, lacks, stillShows, unknownTags } from "./look.js";
import { elementsIn, textOf } from "./shadow.js";
import { fps, type Adapter, type Size, type State } from "./state.js";
import { traceTimers, watchChanges } from "./unrest.js";

declare global {
  const scheduler: { postTask(task: () => void, options?: { priority: "background" }): Promise<void> };
  interface Window {
    __fps: State & typeof api;
  }
}

/** Everything thrown since the last call, including what an error boundary has caught. */
function takeErrors(): State["errors"] {
  reportCaught();
  fps.calledAction = false;
  return fps.errors.splice(0);
}

export type Action = keyof Pick<Adapter, "render" | "update" | "unmount">;

async function step(action: Action, scene = 0, size?: Size): Promise<void> {
  await run(action, scene, size);
  await settle();
  await arrive();
}

/** Until what awaits in it is there, nothing else shows either: soon it goes on without. */
async function arrive(isStill = false): Promise<void> {
  const { adapter } = fps;
  if (!adapter.isHeld?.()) return;
  const deadline = performance.now() + HELD_MS;
  while (adapter.isHeld() && performance.now() < deadline) await new Promise((done) => startTimer(done, 10));
  adapter.letGo?.();
  await settle(isStill);
}

/** Until there is something to see, as long as more may come. */
async function awaitContent(): Promise<void> {
  const start = now();
  const mayCome = () => {
    const passed = now() - start;
    const loaded = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    // Without a timer or a request it can only be a chunk or a database, and they are quick.
    const isQuiet = now() - Math.max(start, ...loaded.map(({ responseEnd }) => responseEnd)) > 500;
    return passed < LAZY_PARTS_MS && (!isQuiet || isWaiting(LAZY_PARTS_MS - passed));
  };
  while ((/^(nothing|a loading state)$/.test(lacks() ?? "") || stillShows()) && mayCome())
    await new Promise((done) => startTimer(done, 50));
}

/** Mounts it anew for what is measured next. Nobody looks at the empty page in between. */
async function remount(scene: number): Promise<boolean> {
  await run("unmount", scene);
  // What the old one still has to clean up must not hit the new one.
  if (!isSettled()) await settle();
  await run("render", scene);
  await settle(true);
  await arrive(true);
  return fps.adapter.hasUpdate?.() ?? true;
}

async function run(action: Action, scene: number, size?: Size): Promise<void> {
  fps.left = undefined;
  const act = () => {
    // Before React 18, what a component throws comes out of this call.
    fps.isLate &&= action === "unmount";
    fps.adapter[action](scene, size);
    fps.isLate = action === "unmount";
  };
  // Chrome only counts script time that starts from a task, not what runs inside page.evaluate.
  await postTask(act).catch(report);
  // React removes the elements first and cleans up a moment later. A frame in between would draw on nothing.
  if (action === "unmount") await idle().then(dropRepeatedStyles);
}

const knownStyles = new Set<Element>();
/** Each copy makes the next round slower. A library goes on using its tags, which have attributes or no text. */
function dropRepeatedStyles(): void {
  const textOf = ({ textContent }: Element) => textContent.replace(/\d+/g, "");
  const texts = new Set(Array.from(knownStyles, textOf));
  for (const style of document.querySelectorAll("style"))
    if (style.textContent && !style.attributes.length && !knownStyles.has(style))
      texts.has(textOf(style)) ? style.remove() : knownStyles.add(style);
}

const { getContext } = HTMLCanvasElement.prototype;
const GPU_NOTE = "It draws with WebGL or WebGPU. Only main-thread time is counted, not what the graphics card does.";
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: unknown) {
  if (/^webg(l|pu)/.test(type) && !fps.notes.includes(GPU_NOTE)) fps.notes.push(GPU_NOTE);
  return getContext.call(this, type, options);
} as typeof getContext;

const api = {
  aim,
  awaitContent,
  choose,
  domNodes,
  dropPoint,
  effect,
  elementsIn,
  findControls,
  finishAnimations,
  labelOf,
  lacks,
  longestList,
  remount,
  report,
  settle,
  startRecording,
  step,
  stillShows,
  stopRecording,
  takeErrors,
  textOf,
  traceTimers,
  unknownTags,
  watch,
  watchChanges,
};
window.__fps = Object.assign(fps, api);
