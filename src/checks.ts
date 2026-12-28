import path from "node:path";
import { Device, SCREEN_FRAMES, Stage } from "./browser.js";
import { posix } from "./files.js";
import { findLeaks, startsHere } from "./leaks.js";
import {
  CLEAR_SHARE,
  HEAVY,
  IDLE_CHANGES,
  IDLE_LIMIT_MS,
  LOOP_SHARE,
  IDLE_WINDOW_MS,
  LONGEST_ANIMATION_MS,
  MAX_STOPPED,
  QUIET_SHARE,
  SECOND_LOOK_WINDOWS,
} from "./limits.js";
import { findImport, findTags, adviseLighterImport, locateCode, locateStack } from "./locate.js";
import { isCore, profile } from "./profile.js";
import { findNewKeys, STABLE_KEY } from "./renders.js";
import { median } from "./samples.js";
import { measureScaling } from "./scaling.js";
import type { Finding, Location, Scaling } from "./types.js";

interface Checks {
  scaling?: Scaling;
  /** What ended the search early; what it had found until then is true all the same. */
  failure?: unknown;
  findings: Finding[];
}

interface Asked {
  /** When it is known already or on its way. */
  heavy?: Promise<Finding[]>;
  /** All kinds when left out. */
  only?: Set<Finding["id"]>;
}

/** What no single render or interaction shows. A `strictness` below 1 also reports what is close to a limit, so noise does not look like a change. */
export async function runChecks(stage: Stage, strictness = 1, { heavy, only }: Asked = {}): Promise<Checks> {
  const findings: Finding[] = [];
  const isAsked = (id: Finding["id"]) => !only || only.has(id);
  if (isAsked("heavy-import")) heavy ??= findHeavyImports(stage, strictness);
  // Whoever waits for it gets to know, unless something else ends the search before that.
  heavy?.catch(() => {});
  try {
    if (isAsked("remount")) findings.push(...(await findBadKeys(stage)));
    // On two pages, so that one does not have to wait for the other.
    const checks = [isAsked("idle-work") ? findIdleWork(stage, strictness) : [], heavy ?? []];
    findings.push(...(await Promise.all(checks)).flat());
    const scaled = isAsked("superlinear") ? await measureScaling(stage, strictness) : undefined;
    // Last, since what it leaves running and how it looks at timers would disturb the others.
    findings.push(...(scaled?.findings ?? []), ...(isAsked("leak") ? await findLeaks(stage) : []));
    return { ...scaled, findings };
  } catch (failure) {
    return { findings, failure };
  }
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
  return [...missing, ...(await findRebuilt(stage))].map((found) => ({ ...found, metric: "update" }));
}

/** Keys that look new each time may be made only once, like in a useMemo. */
async function findRebuilt(stage: Stage) {
  const found = findNewKeys(stage, 0);
  if (!found.length) return [];
  await stage.run(() => window.__fps.startRecording());
  await stage.step("update");
  const { rebuilt } = await stage.run((scene) => window.__fps.stopRecording(scene), stage.scene);
  return rebuilt ? found : [];
}

/** The CPU time of cheap re-rendering is above its limit in one run and below it in the next; how often is not. */
async function watchIdle(stage: Stage, strictness: number, windows = 1, isBrief = false) {
  const costs: number[] = [];
  let perSecond = 0;
  let isDrawnAnew = false;
  for (let window = 0; window < windows; window++) {
    let seen = { seconds: 1, perSecond: 0, isDrawnAnew: false };
    const { total } = await stage.cost(async () => (seen = await waitIdly(stage, isBrief)));
    costs.push(total / seen.seconds);
    perSecond += seen.perSecond / windows;
    isDrawnAnew ||= seen.isDrawnAnew;
  }
  const ms = median(costs);
  const [isSlow, isOften] = [ms > IDLE_LIMIT_MS * strictness, perSecond > IDLE_CHANGES * strictness];
  return { ms, perSecond, isDrawnAnew, isSlow, isOften, isBusy: isSlow || isOften };
}
type Idle = Awaited<ReturnType<typeof watchIdle>>;

const waitIdly = (stage: Stage, isBrief = false) =>
  stage.run(({ ms, loopShare, isBrief }) => window.__fps.watchChanges(ms, loopShare, isBrief), {
    ms: IDLE_WINDOW_MS,
    loopShare: LOOP_SHARE,
    isBrief,
  });

async function findIdleWork(stage: Stage, strictness: number): Promise<Finding[]> {
  await stage.step("render", stage.scene);
  await stage.animate(true);
  // Otherwise the garbage of all earlier steps gets collected now.
  await stage.cdp.send("HeapProfiler.collectGarbage");
  // Images and fonts may still arrive in the first moments.
  // So may a stray task in a brief look, which is why only a whole one counts.
  const isBusy = (await watchIdle(stage, strictness, 1, true)).isBusy && (await watchIdle(stage, strictness)).isBusy;
  await stage.animate(false);
  await stage.step("unmount");
  if (!isBusy) return [];
  // It may just be fading in, or drawing more often than any screen would show.
  const calm = await stage.copyTo(await Device.start(SCREEN_FRAMES));
  await calm.run(() => window.__fps.traceTimers());
  await calm.step("render", calm.scene);
  await calm.animate(true);
  const deadline = Date.now() + LONGEST_ANIMATION_MS;
  let idle = await watchIdle(calm, strictness);
  let quiet = idle.isBusy ? 0 : 1;
  // Quiet once may only mean that a busy machine came late to the next piece of work.
  while (quiet < 2 && Date.now() < deadline) {
    idle = await watchIdle(calm, strictness);
    quiet = idle.isBusy ? 0 : quiet + 1;
  }
  await calm.run(() => void (window.__fps.timers.runs = {}));
  if (quiet < 2) idle = await watchIdle(calm, strictness, SECOND_LOOK_WINDOWS);
  const cause = idle.isBusy ? await causeOfUnrest(calm, idle, strictness) : undefined;
  await calm.device.browser.close();
  return cause ? [describeUnrest(stage, idle, cause)] : [];
}

async function causeOfUnrest(calm: Stage, idle: Idle, strictness: number) {
  const { functions } = await profile(calm, (calm) => waitIdly(calm));
  const runs = Object.entries(await calm.run(() => window.__fps.timers.runs)).sort(([, a], [, b]) => b - a);
  const starts = Map.groupBy(runs, ([stack]) => JSON.stringify(locateStack(calm, stack)));
  // The page gets quiet once the culprit no longer runs, even when all of its cost is in React.
  for (const group of [...starts.values()].slice(0, MAX_STOPPED)) {
    const stacks = group.map(([stack]) => stack);
    await calm.run((stacks) => void window.__fps.timers.stopped.push(...stacks), stacks);
    const rest = await watchIdle(calm, strictness);
    if (idle.isSlow ? rest.ms > idle.ms * QUIET_SHARE : rest.perSecond > idle.perSecond * QUIET_SHARE) continue;
    const at = locateStack(calm, stacks[0] ?? "");
    if (at) return { at, hasScript: true };
    break;
  }
  return { at: functions.find(({ share }) => share > CLEAR_SHARE)?.at, hasScript: runs.length > 0 };
}

function describeUnrest(stage: Stage, idle: Idle, { at, hasScript }: { at?: Location; hasScript: boolean }): Finding {
  // A slow machine squeezes more than a second of the reference device into one of its own.
  const ms = Math.min(1000, idle.ms);
  const isPausing = at && /IntersectionObserver|visibilitychange/.test(stage.bundle.sourceOf(at.file));
  const [, loop] =
    /(?:requestAnimationFrame|setInterval|setTimeout)\(\s*([a-z]\w*)\s*[,)]/.exec(
      (at && stage.bundle.sourceOf(at.file).split("\n")[at.line - 1]) ?? "",
    ) ?? [];
  const fix = at
    ? `${startsHere(stage, at) ? "Do" : "What is called here keeps running: have it do"} less${loop ? ` in ${loop}()` : ""} each time, or run it less often${isPausing ? "" : ", and stop it while it is out of view"}.`
    : idle.isOften
      ? "Update the page less often, and only when there is something new to show."
      : hasScript
        ? "No line of yours starts it by itself: leave out the packages in here one after the other until the page gets quiet."
        : "No JavaScript runs, but an animation has the page drawn anew for every frame: animate only transform or opacity.";
  const title = `${idle.isSlow ? `Keeps the main thread busy for ${Math.round(ms)} ms` : `Changes the page ${Math.round(idle.perSecond)} times`} per second while nobody touches it`;
  // An animation that only writes styles or attributes, as CSS and GSAP do. Without its milliseconds it does not fail.
  const isCheap = !idle.isSlow && !idle.isDrawnAnew;
  const cheap = isCheap && { ms: 0, fix: "It costs little, so it does not fail. Stop it while it is out of view." };
  return { id: "idle-work", metric: "idle", ms, title, fix, at, ...cheap };
}

export async function findHeavyImports({ bundle, device }: Stage, strictness: number): Promise<Finding[]> {
  const heavy = [...bundle.packages].filter(
    ([name, { bytes }]) => bytes >= HEAVY.bytes * strictness && !isCore(name) && name !== posix(bundle.files[0] ?? ""),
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
    if (ms < HEAVY.ms * strictness && !path.isAbsolute(name)) return [];
    const statement = findImport(bundle, through);
    // Nobody can load later what the build brings in by itself.
    if (!statement && !path.isAbsolute(name)) return [];
    const label = path.isAbsolute(name) ? path.basename(name) : name;
    const via = path.isAbsolute(name) || through === name ? "" : ` through ${through}`;
    const title = `Pulls in ${sizeOf(bytes)} of ${label} (unminified)${via}`;
    return [
      { id: "heavy-import", metric: "load", ms, title, fix: adviseLighterImport(statement, bundle), at: statement?.at },
    ];
  });
}

/** Three digits say all that matters. */
const sizeOf = (bytes: number) =>
  bytes < 999_500 ? `${Math.round(bytes / 1000)} kB` : `${(bytes / 1e6).toPrecision(3)} MB`;
