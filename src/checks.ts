import path from "node:path";
import { Device, median, SCREEN_FRAMES, Stage, type Sample } from "./browser.js";
import { adviseOn } from "./diagnose.js";
import { findImport, loadLess, locateStack } from "./locate.js";
import { FRAMEWORK, profile } from "./profile.js";
import { posix } from "./project.js";
import type { Finding, Scaling } from "./types.js";

const SCALE_COUNTS = [50, 200, 800];
/** Four times the items can take sixteen times as long, so stop well before it feels frozen. */
const SCALE_LIMIT_MS = 500;
const LEAK_CYCLES = 4;
const IDLE_WINDOW_MS = 250;
const ENTRY_ANIMATION_MS = 2000;
const IDLE_LIMIT_MS = 100;
/** Changes of the page per second: half of what a screen shows, far above clocks and tickers. */
const IDLE_CHANGES = 30;
const HEAVY_BYTES = 300_000;
const HEAVY_MS = 2;

interface Checks {
  scaling?: Scaling;
  findings: Finding[];
}

type Point = Scaling["points"][number];

/** What no single render or interaction shows. A `strictness` below 1 also reports what is close to a limit, so noise does not look like a change. */
export async function runChecks(stage: Stage, strictness = 1): Promise<Checks> {
  const findings = [
    ...(await findLeaks(stage)),
    ...(await findIdleWork(stage, strictness)),
    ...(await findHeavyImports(stage, strictness)),
  ];
  const scaled = await measureScaling(stage, strictness);
  return { ...scaled, findings: [...findings, ...(scaled?.findings ?? [])] };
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
  const [hot] = functions;
  const unexpected = last.ms - (previous.ms * last.count) / previous.count;
  // JavaScript that no function of the project explains is React or garbage collection.
  if (grown === scripts && (hot?.share ?? 0) * ms < unexpected / 2) return { scaling, findings: [] };
  const advice = hot && adviseOn(stage, hot);
  const metric = `mount with ${last.count} ${prop}`;
  const times = `${Math.round(last.ms / previous.ms)}× ${grown === totals ? "as long" : "the JavaScript time"}`;
  const title = `Cost grows faster than \`${prop}\`: ${last.count / previous.count}× the items take ${times}${hot ? `, mostly in ${hot.name}` : ""}`;
  const fix = advice?.isKnown
    ? advice.fix
    : hot?.via
      ? `Every item calls ${hot.via}, which takes longer the more there are: call it once for the whole list.`
      : "Something walks the whole list for every item: look for a loop or a search inside another one.";
  return {
    scaling: { ...scaling, growth: "superlinear" },
    findings: [{ id: "superlinear", metric, ms: last.ms, title, fix, at: advice?.at }],
  };
}

async function findLeaks(stage: Stage): Promise<Finding[]> {
  await stage.step("unmount");
  await stage.run(() => void (window.__fps.handles = new Map()));
  for (let cycle = 0; cycle < LEAK_CYCLES; cycle++) {
    await stage.step("render", stage.scene);
    await stage.step("unmount");
  }
  const handles = await stage.run(() => {
    const left = [...window.__fps.handles!.values()];
    window.__fps.handles = null;
    return left;
  });
  const groups = Map.groupBy(handles, ({ kind, stack }) => `${kind} ${stack}`);
  return [...groups.values()].flatMap(({ length, 0: leak }) => {
    const { kind, stack } = leak!;
    const at = locateStack(stage, stack);
    if (!at || length < LEAK_CYCLES) return [];
    const undo = kind === "setInterval" ? "call clearInterval" : "remove the listener";
    const fix =
      stage.bundle.framework === "vue" ? `In onUnmounted, ${undo}.` : `Return a function from the effect to ${undo}.`;
    return [{ id: "leak", metric: "unmount", ms: 0, title: `Every mount leaves a ${kind} behind`, fix, at }];
  });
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
  await stage.animate(true);
  await stage.step("render", stage.scene);
  // Otherwise the garbage of all earlier steps gets collected now.
  await stage.cdp.send("HeapProfiler.collectGarbage");
  // Images and fonts may still arrive in the first moments.
  const isBusy = (await measure(stage, 1)).isBusy && (await measure(stage, 1)).isBusy;
  await stage.step("unmount");
  await stage.animate(false);
  if (!isBusy) return [];
  // It may just be fading in, or drawing more often than any screen would show.
  const calm = await stage.copyTo(await Device.start(SCREEN_FRAMES));
  await calm.animate(true);
  await calm.step("render", stage.scene);
  const deadline = Date.now() + ENTRY_ANIMATION_MS;
  let idle = await measure(calm, 1);
  while (idle.isBusy && Date.now() < deadline) idle = await measure(calm, 1);
  if (idle.isBusy) idle = await measure(calm, 3);
  const [hot] = idle.isBusy ? (await profile(calm, wait)).functions : [];
  await calm.device.browser.close();
  if (!idle.isBusy) return [];
  const { ms, perSecond } = idle;
  const isPausing = hot && /IntersectionObserver|visibilitychange/.test(stage.bundle.sourceOf(hot.origin.file));
  const fix = hot
    ? `Do less each time, or run it less often${isPausing ? "" : ", and stop it while it is out of view"}.`
    : perSecond > IDLE_CHANGES * strictness
      ? "Update the page less often, and only when there is something new to show."
      : "No JavaScript runs, but an animation has the page drawn anew for every frame: animate only transform or opacity.";
  const work =
    ms > limit
      ? `Keeps the main thread busy for ${Math.round(ms)} ms`
      : `Changes the page ${Math.round(perSecond)} times`;
  const title = `${work} per second while nobody touches it`;
  return [{ id: "idle-work", metric: "idle", ms, title, fix, at: hot?.origin }];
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
    if (ms < HEAVY_MS * strictness) return [];
    const statement = findImport(bundle, through);
    const label = path.isAbsolute(name) ? path.basename(name) : name;
    const via = path.isAbsolute(name) || through === name ? "" : ` through ${through}`;
    const title = `Pulls in ${Math.round(bytes / 1000)} kB of ${label} (unminified)${via}`;
    return [{ id: "heavy-import", metric: "load", ms, title, fix: loadLess(statement, bundle), at: statement?.at }];
  });
}
