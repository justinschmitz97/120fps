import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Device, median, SCREEN_FRAMES, Stage, type Sample } from "./browser.js";
import { adviseOn } from "./diagnose.js";
import { findImport, findTags, loadLess, locateCode, locateStack } from "./locate.js";
import { CLEAR_SHARE, FRAMEWORK, profile } from "./profile.js";
import { posix } from "./project.js";
import { findNewKeys, STABLE_KEY } from "./renders.js";
import type { Overview } from "./runtime/fibers.js";
import type { Finding, Location, Scaling } from "./types.js";

const SCALE_COUNTS = [50, 200, 800];
/** Four times the items can take sixteen times as long, so stop well before it feels frozen. */
const SCALE_LIMIT_MS = 500;
const LEAK_CYCLES = 4;
const IDLE_WINDOW_MS = 250;
const ENTRY_ANIMATION_MS = 2000;
const IDLE_LIMIT_MS = 100;
/** Changes of the page per second: half of what a screen shows, far above clocks and tickers. */
const IDLE_CHANGES = 30;
/** Of what runs most often, so many are stopped to see whether the page gets quiet. */
const MAX_STOPPED = 4;
const HEAVY_BYTES = 300_000;
const HEAVY_MS = 5;

interface Checks {
  scaling?: Scaling;
  /** What ended the search early; what it had found until then is true all the same. */
  failure?: unknown;
  findings: Finding[];
}

type Point = Scaling["points"][number];

/** What no single render or interaction shows. A `strictness` below 1 also reports what is close to a limit, so noise does not look like a change. */
export async function runChecks(stage: Stage, strictness = 1): Promise<Checks> {
  const findings: Finding[] = [];
  try {
    for (const check of [findBadKeys, findLeaks, findIdleWork, findHeavyImports])
      findings.push(...(await check(stage, strictness)));
    const scaled = await measureScaling(stage, strictness);
    return { ...scaled, findings: [...findings, ...(scaled?.findings ?? [])] };
  } catch (failure) {
    return { findings, failure };
  }
}

async function measureScaling(stage: Stage, strictness: number): Promise<Checks | undefined> {
  const prop = await stage.run((scene) => window.__fps.adapter.scaleKey(scene), stage.scene);
  if (!prop) return;
  await stage.takeErrors();
  const totals: Point[] = [];
  /** Hidden in the total when drawing the items, which grows evenly, takes longer. */
  const scripts: Point[] = [];
  const render = (count: number) => () => stage.step("render", stage.scene, { key: prop, count });
  for (const count of SCALE_COUNTS) {
    const costs: Sample[] = [];
    // One long render says enough.
    for (let spent = 0; costs.length < 3 && spent < 300; spent += costs.at(-1)!.total) {
      await stage.step("unmount");
      costs.push(await stage.cost(render(count)));
    }
    if ((await stage.takeErrors()).length) return;
    totals.push({ count, ms: median(costs.map(({ total }) => total)) });
    scripts.push({ count, ms: median(costs.map(({ script }) => script)) });
    if (totals.at(-1)!.ms > SCALE_LIMIT_MS) break;
  }
  const exponent = (from: Point, to: Point) => Math.log(to.ms / from.ms) / Math.log(to.count / from.count);
  const isFlat = totals.length > 1 && exponent(totals[0]!, totals.at(-1)!) < 0.2;
  const scaling: Scaling = { prop, points: totals, growth: isFlat ? "flat" : "linear" };
  const grown = [totals, scripts].find((points) => {
    const [previous, last] = points.slice(-2);
    return last && exponent(previous!, last) >= 1 + 0.35 * strictness && last.ms >= 20 * strictness;
  });
  if (!grown) return { scaling, findings: [] };
  const [previous, last] = grown.slice(-2) as [Point, Point];
  const { functions, ms } = await profile(stage, render(last.count), () => stage.step("unmount"));
  const unexpected = last.ms - (previous.ms * last.count) / previous.count;
  const hot = functions.find(({ share }) => share * ms >= unexpected / 2);
  // JavaScript that no function of the project explains is React or garbage collection.
  if (grown === scripts && !hot) return { scaling, findings: [] };
  const advice = hot && adviseOn(stage, hot);
  const metric = `mount with ${last.count} ${prop}`;
  const times = `${Math.round(last.ms / previous.ms)}× ${grown === totals ? "as long" : "the JavaScript time"}`;
  const title = `Cost grows faster than \`${prop}\`: ${last.count / previous.count}× the items take ${times}${hot ? `, mostly in ${hot.name}` : ""}`;
  const fix = advice?.isKnown
    ? advice.fix
    : hot
      ? `Look for what ${hot.name} does with the whole list for every item, and do that once for all of them.`
      : "No function of yours explains that, so it is React, style or layout: render only the rows in view.";
  return {
    scaling: { ...scaling, growth: "superlinear" },
    findings: [{ id: "superlinear", metric, ms: totals.at(-1)!.ms, title, fix, at: advice?.at }],
  };
}

/** React complains about missing keys only in development, and Vue never about a key that is new each time. */
async function findBadKeys(stage: Stage): Promise<Finding[]> {
  await stage.step("render", stage.scene);
  const { lists } = await stage.run(() => window.__fps.longestList() as Overview);
  const missing = lists.flatMap(({ tag, code, isKeyless }) => {
    const items = isKeyless ? findTags(stage.bundle, tag, locateCode(stage, code)) : [];
    const title = `<${tag}> in this list has no key, so one more at its start changes all of them`;
    return items
      .filter(({ isItem, hasKey }) => isItem && !hasKey)
      .map(({ at }) => ({ id: "remount" as const, ms: 0, title, fix: STABLE_KEY, at }));
  });
  return [...missing, ...findNewKeys(stage, 0)].map((found) => ({ ...found, metric: "update" }));
}

async function findLeaks(stage: Stage): Promise<Finding[]> {
  await stage.run(traceTimers);
  await stage.step("unmount");
  await stage.run(() => {
    // Loops that earlier mounts left behind would starve this page, and nobody saw where they started.
    window.__fpsTimers.stopped.push(...Object.keys(window.__fpsTimers.runs));
    window.__fps.handles = new Map();
  });
  for (let cycle = 0; cycle < LEAK_CYCLES; cycle++) {
    await stage.step("render", stage.scene);
    await stage.step("unmount");
  }
  const handles = await stage.run(() => {
    const left = [...window.__fps.handles!.values()];
    window.__fps.handles = null;
    return left;
  });
  /** What asks for one frame after the other although its component is gone. */
  const findLoops = async () => {
    await stage.run(() => void (window.__fpsTimers.runs = {}));
    await stage.step("unmount");
    const runs = Object.entries(await stage.run(() => window.__fpsTimers.runs));
    // An interval is a handle already.
    const loops = runs.filter(([timer, count]) => count >= 2 * LEAK_CYCLES && !timer.startsWith("setInterval"));
    return loops
      .map(([timer]) => timer.split(/ ([^]*)/))
      .map(([name, stack = ""]) => ({ kind: `${name} loop`, stack }));
  };
  let loops = await findLoops();
  // An animation that nobody stopped may still come to its end.
  if (loops.length) loops = await sleep(ENTRY_ANIMATION_MS).then(findLoops);
  await stage.run(() => void Object.assign(window, window.__fpsTimers.originals));
  const groups = Map.groupBy(handles, ({ kind, stack }) => `${kind} ${stack}`);
  const left = [...groups.values()].filter(({ length }) => length >= LEAK_CYCLES).map(([leak]) => leak!);
  return [...left, ...loops].flatMap(({ kind, stack }) => {
    const at = locateStack(stage, stack);
    if (!at) return [];
    const end = /Interval/.test(kind)
      ? "clearInterval()"
      : "cancelAnimationFrame() or clearTimeout() with the latest id";
    const own = kind.endsWith("listener") ? "remove the very same listener with the same options" : `call ${end}`;
    const foreign =
      "end what this starts: call what it returns, or the destroy(), dispose() or unsubscribe() of that. If it has none, update that package";
    const place = stage.bundle.framework === "vue" ? "In onUnmounted, " : "Return a function from the effect to ";
    const fix = `${place}${startsHere(stage, at) ? own : foreign}.`;
    return [{ id: "leak", metric: "unmount", ms: 0, title: `Every mount leaves a ${kind} behind`, fix, at }];
  });
}

/** Whether the project itself starts it on this line, and not something that is called there. */
const startsHere = ({ bundle }: Stage, { file, line }: Location) =>
  /setInterval|setTimeout|requestAnimationFrame|addEventListener/.test(bundle.sourceOf(file).split("\n")[line - 1]!);

/** Runs in the page: counts how often what somebody started runs, by the stack that did it first, and can stop it. */
function traceTimers(): void {
  const names = ["setTimeout", "setInterval", "requestAnimationFrame"] as const;
  const originals = Object.fromEntries(names.map((name) => [name, window[name]]));
  const timers: Timers = { runs: {}, stopped: [], originals };
  let running: string | undefined;
  Error.stackTraceLimit = 50;
  for (const name of names) {
    const start = window[name] as (...args: unknown[]) => number;
    const traced = (callback: (...values: unknown[]) => void, ...others: unknown[]) => {
      // What goes on by itself leads back to the call that started it.
      const timer = running ?? `${name} ${new Error().stack}`;
      // The clock of this very check comes from no file.
      if (!timer.includes("://")) return start(callback, ...others);
      const run = (...values: unknown[]) => {
        if (timers.stopped.includes(timer)) return;
        timers.runs[timer] = (timers.runs[timer] ?? 0) + 1;
        running = timer;
        queueMicrotask(() => (running = undefined));
        callback(...values);
      };
      return start(run, ...others);
    };
    Object.assign(window, { [name]: traced, __fpsTimers: timers });
  }
}

type Timers = { runs: Record<string, number>; stopped: string[]; originals: object };
declare global {
  interface Window {
    __fpsTimers: Timers;
  }
}

async function findIdleWork(stage: Stage, strictness: number): Promise<Finding[]> {
  const limit = IDLE_LIMIT_MS * strictness;
  /** Waits and counts the tasks that changed the page meanwhile. */
  const wait = (stage: Stage) =>
    stage.run(
      (duration) =>
        new Promise<number>((done) => {
          let changes = 0;
          const observer = new MutationObserver(() => changes++);
          const everything = { subtree: true, childList: true, attributes: true, characterData: true };
          observer.observe(document.body, everything);
          setTimeout(() => {
            observer.disconnect();
            done(changes);
          }, duration);
        }),
      IDLE_WINDOW_MS,
    );
  /** The CPU time of cheap re-rendering is above its limit in one run and below it in the next; how often is not. */
  const measure = async (stage: Stage, windows: number) => {
    const totals: number[] = [];
    let changes = 0;
    for (let window = 0; window < windows; window++)
      totals.push((await stage.cost(async () => (changes += await wait(stage)))).total);
    const ms = (median(totals) * 1000) / IDLE_WINDOW_MS;
    const perSecond = (changes * 1000) / IDLE_WINDOW_MS / windows;
    return { ms, perSecond, isBusy: ms > limit || perSecond > IDLE_CHANGES * strictness };
  };
  /** While frames follow each other without a pause, no step would ever come to its end. */
  const renderLive = async (stage: Stage) => {
    await stage.step("render", stage.scene);
    await stage.run(() => window.__fps.finishAnimations());
    await stage.cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
    await stage.run(() => {
      window.__fps.isLive = true;
      void window.__fps.settle();
    });
  };
  await renderLive(stage);
  // Otherwise the garbage of all earlier steps gets collected now.
  await stage.cdp.send("HeapProfiler.collectGarbage");
  // Images and fonts may still arrive in the first moments.
  const isBusy = (await measure(stage, 1)).isBusy && (await measure(stage, 1)).isBusy;
  await stage.animate(false);
  await stage.step("unmount");
  if (!isBusy) return [];
  // It may just be fading in, or drawing more often than any screen would show.
  const calm = await stage.copyTo(await Device.start(SCREEN_FRAMES));
  await calm.run(traceTimers);
  await renderLive(calm);
  const deadline = Date.now() + ENTRY_ANIMATION_MS;
  let idle = await measure(calm, 1);
  while (idle.isBusy && Date.now() < deadline) idle = await measure(calm, 1);
  await calm.run(() => void (window.__fpsTimers.runs = {}));
  if (idle.isBusy) idle = await measure(calm, 3);
  let at = idle.isBusy ? (await profile(calm, wait)).functions.find(({ share }) => share > CLEAR_SHARE)?.at : undefined;
  const runs = Object.entries(await calm.run(() => window.__fpsTimers.runs)).sort(([, a], [, b]) => b - a);
  const starts = Map.groupBy(runs, ([stack]) => JSON.stringify(locateStack(calm, stack)));
  // The page gets quiet once the culprit no longer runs, even when all of its cost is in React.
  for (const group of idle.isBusy ? [...starts.values()].slice(0, MAX_STOPPED) : []) {
    const stacks = group.map(([stack]) => stack);
    await calm.run((stacks) => void window.__fpsTimers.stopped.push(...stacks), stacks);
    const rest = await measure(calm, 1);
    if (idle.ms > limit ? rest.ms > idle.ms / 2 : rest.perSecond > idle.perSecond / 2) continue;
    at = locateStack(calm, stacks[0]!);
    break;
  }
  await calm.device.browser.close();
  if (!idle.isBusy) return [];
  // A slow machine squeezes more than a second of the reference device into one of its own.
  const { ms, perSecond } = { ...idle, ms: Math.min(1000, idle.ms) };
  const isPausing = at && /IntersectionObserver|visibilitychange/.test(stage.bundle.sourceOf(at.file));
  const fix = at
    ? `${startsHere(stage, at) ? "Do" : "What is called here keeps running: have it do"} less each time, or run it less often${isPausing ? "" : ", and stop it while it is out of view"}.`
    : perSecond > IDLE_CHANGES * strictness
      ? "Update the page less often, and only when there is something new to show."
      : runs.length
        ? "No line of yours starts it by itself: leave out the packages in here one after the other until the page gets quiet."
        : "No JavaScript runs, but an animation has the page drawn anew for every frame: animate only transform or opacity.";
  const work =
    ms > limit
      ? `Keeps the main thread busy for ${Math.round(ms)} ms`
      : `Changes the page ${Math.round(perSecond)} times`;
  const title = `${work} per second while nobody touches it`;
  return [{ id: "idle-work", metric: "idle", ms, title, fix, at }];
}

async function findHeavyImports({ bundle, device }: Stage, strictness: number): Promise<Finding[]> {
  const heavy = [...bundle.packages].filter(
    ([name, { bytes }]) =>
      bytes >= HEAVY_BYTES * strictness && !FRAMEWORK.test(name) && name !== posix(bundle.files[0]!),
  );
  if (!heavy.length) return [];
  const empty = await Stage.open(device, { ...bundle, html: bundle.html.replace(/<script.*<\/script>/, "") });
  let round = 0;
  // Under another address it is evaluated once more, which the code of an app may not expect.
  const load = () =>
    empty.run(
      (round) =>
        import(`/entry.js?${round}` as string).then(
          () => {},
          () => {},
        ),
      round++,
    );
  const { packages } = await profile(empty, load);
  await empty.close();
  return heavy.flatMap(([name, { bytes, through }]) => {
    const ms = packages.get(through) ?? 0;
    // A file of the project is often data, which costs its size and not time.
    if (ms < HEAVY_MS * strictness && !path.isAbsolute(name)) return [];
    const statement = findImport(bundle, through);
    const label = path.isAbsolute(name) ? path.basename(name) : name;
    const via = path.isAbsolute(name) || through === name ? "" : ` through ${through}`;
    const title = `Pulls in ${Math.round(bytes / 1000)} kB of ${label} (unminified)${via}`;
    return [{ id: "heavy-import", metric: "load", ms, title, fix: loadLess(statement, bundle), at: statement?.at }];
  });
}
