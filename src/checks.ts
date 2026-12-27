import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Device, median, SCREEN_FRAMES, Stage, type Sample } from "./browser.js";
import { adviseOn } from "./diagnose.js";
import { findImport, findTags, loadLess, locateCode, locateStack } from "./locate.js";
import { CLEAR_SHARE, FRAMEWORK, profile } from "./profile.js";
import { posix } from "./project.js";
import { findNewKeys, STABLE_KEY } from "./renders.js";
import type { Page } from "./runtime/page.js";
import type { Finding, Location, Scaling } from "./types.js";

const SCALE_COUNTS = [50, 200, 800];
/** Four times the items can take sixteen times as long, so stop well before it feels frozen. */
const SCALE_LIMIT_MS = 500;
const LEAK_CYCLES = 4;
const IDLE_WINDOW_MS = 250;
/** Confetti and numbers that count up end by themselves until then. */
const LONGEST_ANIMATION_MS = 5000;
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
    findings.push(...(await findBadKeys(stage)));
    // On two pages, so that one does not have to wait for the other.
    const checks = [findIdleWork(stage, strictness), findHeavyImports(stage, strictness)];
    findings.push(...(await Promise.all(checks)).flat());
    const scaled = await measureScaling(stage, strictness);
    // Last, since what it leaves running and how it looks at timers would disturb the others.
    findings.push(...(scaled?.findings ?? []), ...(await findLeaks(stage)));
    return { ...scaled, findings };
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
  const { functions } = await profile(stage, render(last.count), () => stage.step("unmount"));
  const unexpected = last.ms - (previous.ms * last.count) / previous.count;
  const hot = functions.find(({ share }) => share * scripts.at(-1)!.ms >= unexpected / 2);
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
  const { lists } = await stage.run(() => window.__fps.longestList());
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
  const findFrequent = (starts: string[], mounts: number) =>
    [...Map.groupBy(starts, String)].filter(([, { length }]) => length >= mounts).map(([start]) => start);
  /** What is due for so many mounts, by what started it, except what was due at the last look. */
  const findDue = async (mounts: number) => {
    const due = await stage.run(() => Object.values(window.__fps.timers!.due));
    await stage.run(() => void (window.__fps.timers!.due = {}));
    return findFrequent(due, mounts);
  };
  await stage.run(traceTimers);
  await stage.step("unmount");
  // Loops of the whole app, or of earlier mounts, which nobody saw starting.
  const old = await findDue(1);
  await stage.run(() => void (window.__fps.handles = new Map()));
  for (let cycle = 0; cycle < LEAK_CYCLES; cycle++) {
    await stage.step("render", stage.scene);
    await stage.step("unmount");
  }
  let loops = (await findDue(LEAK_CYCLES)).filter((timer) => !old.includes(timer));
  await stage.animate(true);
  for (let waited = 0; loops.length && waited < LONGEST_ANIMATION_MS; waited += 1000) {
    await sleep(1000);
    const again = await findDue(LEAK_CYCLES);
    loops = loops.filter((timer) => again.includes(timer));
  }
  const handles = await stage.run(() => [...window.__fps.handles!.values()]);
  await stage.animate(false);
  return [...findFrequent(handles, LEAK_CYCLES), ...loops].flatMap((leak) => {
    const at = locateStack(stage, leak);
    if (!at) return [];
    const kind = `${leak.split(" Error", 1)[0]}${loops.includes(leak) ? " loop" : ""}`;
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

/** Runs in the page: keeps what is due and counts how often it runs, by the stack that started it first, and can stop it. */
function traceTimers(): void {
  const timers: NonNullable<Page["timers"]> = { runs: {}, stopped: [], due: {} };
  window.__fps.timers = timers;
  let running: string | undefined;
  Error.stackTraceLimit = 50;
  for (const name of ["setTimeout", "setInterval", "requestAnimationFrame"] as const) {
    const end = name.replace("set", "clear").replace("request", "cancel") as "clearTimeout";
    const start = window[name] as (...args: unknown[]) => number;
    const stop = window[end];
    const traced = (callback: (...values: unknown[]) => void, ...others: unknown[]) => {
      // What goes on by itself leads back to the call that started it.
      const timer = running ?? `${name} ${new Error().stack}`;
      // The clock of this very check comes from no file.
      if (!timer.includes("://")) return start(callback, ...others);
      const run = (...values: unknown[]) => {
        delete timers.due[name + id];
        if (timers.stopped.includes(timer)) return;
        timers.runs[timer] = (timers.runs[timer] ?? 0) + 1;
        running = timer;
        queueMicrotask(() => (running = undefined));
        callback(...values);
      };
      const id = start(run, ...others);
      timers.due[name + id] = timer;
      return id;
    };
    const ended = (id: number) => (delete timers.due[name + id], stop(id));
    Object.assign(window, { [name]: traced, [end]: ended });
  }
}

async function findIdleWork(stage: Stage, strictness: number): Promise<Finding[]> {
  const limit = IDLE_LIMIT_MS * strictness;
  /** Waits for some frames, which a starved machine draws late, and counts the tasks that changed the page meanwhile. */
  const wait = (stage: Stage) =>
    stage.run(async (duration) => {
      let [changes, place, asked, drawn] = [0, 0, 0, 0];
      const { requestAnimationFrame: start } = window;
      window.requestAnimationFrame = (callback) => {
        const next = place + 1;
        asked = Math.max(asked, next);
        return start((time) => {
          place = drawn = next;
          callback(time);
          place = 0;
        });
      };
      const observer = new MutationObserver(() => changes++);
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      const from = performance.now();
      const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const drawFrames = async () => {
        for (let frame = 0; frame < 3; frame++) await new Promise(start);
      };
      await Promise.all([pause(duration), Promise.race([drawFrames(), pause(duration * 10)])]);
      const seconds = (performance.now() - from) / 1000;
      observer.disconnect();
      window.requestAnimationFrame = start;
      // A loop that changes every frame it gets: a starved machine draws few, any other one 60 per second.
      const isLoop = drawn && asked > drawn && changes > drawn * 0.9;
      return { seconds, perSecond: Math.max(changes / seconds, isLoop ? 60 : 0) };
    }, IDLE_WINDOW_MS);
  /** The CPU time of cheap re-rendering is above its limit in one run and below it in the next; how often is not. */
  const measure = async (stage: Stage, windows: number) => {
    const costs: number[] = [];
    let perSecond = 0;
    for (let window = 0; window < windows; window++) {
      let seen = { seconds: 1, perSecond: 0 };
      const { total } = await stage.cost(async () => (seen = await wait(stage)));
      costs.push(total / seen.seconds);
      perSecond += seen.perSecond / windows;
    }
    const ms = median(costs);
    return { ms, perSecond, isBusy: ms > limit || perSecond > IDLE_CHANGES * strictness };
  };
  await stage.step("render", stage.scene);
  await stage.animate(true);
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
  await calm.step("render", calm.scene);
  await calm.animate(true);
  const deadline = Date.now() + LONGEST_ANIMATION_MS;
  let idle = await measure(calm, 1);
  while (idle.isBusy && Date.now() < deadline) idle = await measure(calm, 1);
  await calm.run(() => void (window.__fps.timers!.runs = {}));
  if (idle.isBusy) idle = await measure(calm, 3);
  // An animation that only writes styles or attributes, as CSS and GSAP do.
  const isCheap =
    idle.ms <= limit &&
    (await calm.run(async (duration) => {
      let isCheap = true;
      const observer = new MutationObserver(() => (isCheap = false));
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      return new Promise<boolean>((done) => setTimeout(() => done(isCheap), duration));
    }, IDLE_WINDOW_MS));
  let at = idle.isBusy ? (await profile(calm, wait)).functions.find(({ share }) => share > CLEAR_SHARE)?.at : undefined;
  const runs = Object.entries(await calm.run(() => window.__fps.timers!.runs)).sort(([, a], [, b]) => b - a);
  const starts = Map.groupBy(runs, ([stack]) => JSON.stringify(locateStack(calm, stack)));
  // The page gets quiet once the culprit no longer runs, even when all of its cost is in React.
  for (const group of idle.isBusy ? [...starts.values()].slice(0, MAX_STOPPED) : []) {
    const stacks = group.map(([stack]) => stack);
    await calm.run((stacks) => void window.__fps.timers!.stopped.push(...stacks), stacks);
    const rest = await measure(calm, 1);
    if (idle.ms > limit ? rest.ms > idle.ms / 2 : rest.perSecond > idle.perSecond / 2) continue;
    at = locateStack(calm, stacks[0]!) ?? at;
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
  const title = `${ms > limit ? `Keeps the main thread busy for ${Math.round(ms)} ms` : `Changes the page ${Math.round(perSecond)} times`} per second while nobody touches it`;
  // Without its milliseconds it does not fail.
  const cheap = isCheap && { ms: 0, fix: "It costs little, so it does not fail. Stop it while it is out of view." };
  return [{ id: "idle-work", metric: "idle", ms, title, fix, at, ...cheap }];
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
  // Only the time counts here: what the code throws, the page that measures the component reports.
  const load = () =>
    empty.run(async (round) => void (await import(`/entry.js?${round}` as string).catch(() => {})), round++);
  const { packages } = await profile(empty, load);
  await empty.close();
  return heavy.flatMap(([name, { bytes, through }]) => {
    const ms = packages.get(through) ?? 0;
    // A file of the project is often data, which costs its size and not time.
    if (ms < HEAVY_MS * strictness && !path.isAbsolute(name)) return [];
    const statement = findImport(bundle, through);
    // Nobody can load later what the build brings in by itself.
    if (!statement && !path.isAbsolute(name)) return [];
    const label = path.isAbsolute(name) ? path.basename(name) : name;
    const via = path.isAbsolute(name) || through === name ? "" : ` through ${through}`;
    const title = `Pulls in ${Math.round(bytes / 1000)} kB of ${label} (unminified)${via}`;
    return [{ id: "heavy-import", metric: "load", ms, title, fix: loadLess(statement, bundle), at: statement?.at }];
  });
}
