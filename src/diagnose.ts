import { adviseOn, STYLE_ADVICE } from "./advice.js";
import type { Stage } from "./browser.js";
import { describeLargeDom, findPackages, withLongList } from "./heavy-parts.js";
import {
  ALWAYS_FAILS,
  LARGE_DOM,
  limitOf,
  NOTABLE_SHARE,
  STYLES_SHARE,
  THRASHING,
  UNEXPLAINED,
  type Costly,
} from "./limits.js";
import { findCode, functionAt, lineIn, locateFrame } from "./locate.js";
import { functionAround, placeOf, profile, type HotFunction, type Named, type Profiled } from "./profile.js";
import { findRenderProblems, findRowProblems, IN_PLACE, READS_LAYOUT, type Component } from "./renders.js";
import type { StyleTimes } from "./runtime/styles.js";
import type { Candidate, Location, Sample } from "./types.js";

export interface Work {
  name: string;
  /** Puts the page into the state right before the measured work. */
  prepare(stage: Stage): Promise<unknown>;
  work(stage: Stage): Promise<unknown>;
}

/** `isClose`: within its budget, but the next run may be over it. */
type Subject = Work & Costly & { isClose: boolean };

export async function diagnose(stage: Stage, subject: Subject, strictness = 1) {
  const { name, cost: measured, fails, isClose, prepare, work } = subject;
  const needed = limitOf(subject) * strictness;
  // Names what a run over the budget would name, as far as it is seen without looking longer.
  const listed = isClose ? limitOf({ ...subject, fails: true, relevantMs: 1 }) : needed;
  // Packages are only looked at in a metric that fails, and their share takes several rounds to be the same each time.
  const limit = needed / (measured.total - measured.layout);
  const profiled = await profile(stage, work, prepare, limit, fails ? undefined : 1);
  // Chrome does not count promise callbacks as script, and Vue renders in one.
  const script = Math.min(measured.total - measured.layout, Math.max(measured.script, profiled.ms));
  const cost = { ...measured, script };
  await prepare(stage);
  const recording = await stage.cost(async () => {
    await stage.run(() => window.__fps.startRecording());
    await work(stage);
  });
  const recorded = await stage.run((scene) => window.__fps.stopRecording(scene), stage.scene);
  const { commits, self, page, list } = recorded;
  const recordedMs = recording.script / (recording.factor ?? 1) - recorded.recordingMs;
  const components = recorded.types.map((type) => describeComponent(stage, type, profiled));
  const reactMs = measured.script * profiled.rendering;
  const rebuilt = name === "mount" ? 0 : recorded.rebuilt;
  const renders = commits.flatMap(({ renders }) => renders);
  // Whatever renders for nothing is slow for that reason, which is a cause of its own.
  const wasted = new Set(renders.map(({ type, wasted }) => wasted && placeIn(components[type]?.at)));
  const functions = profiled.functions.filter(({ at }) => !wasted.has(placeIn(at)));
  const adding = findStyleWork(stage, recorded.styles, functions, cost, wasted);
  const added = adding.map(({ subject }) => subject);
  const candidates = [
    ...adding,
    ...findSlowFunctions(stage, functions, cost, name).filter(({ subject }) => !added.includes(subject)),
    ...findRowProblems(stage, page, script, cost.total * rebuilt),
    ...findRenderProblems(stage, commits, components, {
      ...{ ...cost, reactMs, rebuilt, restMs: measured.total - measured.script },
      layouts: Math.max(cost.layouts, recording.layouts),
      // Chrome counts in ticks, so a short round may seem to take no time at all.
      msOf: (ms) => (measured.script * ms) / Math.max(ms, recordedMs, 0.1),
    }).filter(({ at }) => at),
  ];
  // New rules restyle every node, which is no fault of the nodes.
  if (page.nodes > LARGE_DOM && !candidates.some(({ id }) => id === "style-injection")) {
    const building = name === "mount" ? (reactMs * page.weight) / page.size : 0;
    const drawing = { ...cost, total: cost.total + building };
    const after = name === "mount" ? "" : ` after ${name}`;
    candidates.push(describeLargeDom(stage, drawing, page, [components[page.type], components[self]], after));
  }
  // What fails a run by itself has to be as much as in any other metric that passes.
  let causes = candidates.filter(({ id, ms }) => ms >= (ALWAYS_FAILS.includes(id) ? needed : listed));
  const unexplained = (found = causes) => found.reduce((left, { ms }) => left - ms, cost.total);
  const isUnexplained = (found = causes) => (fails || isClose) && unexplained(found) > cost.total * UNEXPLAINED;
  // What the props do not change also runs without a render: frames, timers. And a memo() that holds has none.
  const isRendered = renders.some(({ type, isMemo }) => type === self && !isMemo);
  if (name === "update" && isRendered && isUnexplained()) {
    const shown = new Map(renders.map(({ type }) => [components[type]?.place, components[type]?.scriptShare ?? 0]));
    const share = [...shown.values()].reduce((sum, one) => sum + one, 0);
    const same = findSameProps(components[self], reactMs + share * script, cost);
    // What renders in there for nothing is part of it, unless it is much by itself.
    if (same.length)
      causes = causes.filter(({ id, ms }) => id !== "wasted-renders" || ms >= cost.total * NOTABLE_SHARE);
    causes.push(...same);
  }
  if (isUnexplained() && list)
    causes = withLongList(stage, causes, list, profiled, cost, [components[list.type], components[self]]);
  if (isUnexplained()) causes.push(...findPackages(stage, page, profiled, { ...cost, total: unexplained() }, name));
  const split = `${causes.length ? "All of" : "No single cause for"} ${name}: ${breakDown(cost)}`;
  return {
    // One function may call another, so what both take can add up to more than there is.
    causes: causes.map((candidate) => ({ ...candidate, ms: Math.min(candidate.ms, cost.total), metric: name })),
    ...(fails && isUnexplained(causes.filter(({ id }) => id !== "large-dom")) && { rest: split }),
  };
}

const placeIn = (at?: Location) => at && `${at.file},${at.line}`;

function describeComponent(stage: Stage, { name, code }: { name: string; code: string }, { shares }: Profiled) {
  const { asset = "", line = 0, at: found } = findCode(stage, code, name) ?? {};
  const at = found?.external ? undefined : found;
  // Inside of forwardRef() it has no name but that of its variable.
  const [, variable = ""] = (at && functionAt(stage, at).match(/^.*(?:const|let|var)\s+(\w+)/)) ?? [];
  // React calls the render() of a class, somewhere below its first line.
  const [before = ""] = code.startsWith("class") ? code.split(/^\s*render\(/m) : [];
  const placeAt = (above: string) => placeOf(asset, line + above.split("\n").length - 1);
  const place = placeAt(before);
  const { updates } = stage.bundle.framework;
  const others = updates && before ? [...code.matchAll(updates)].map(({ index }) => placeAt(code.slice(0, index))) : [];
  const scriptShare = [place, ...others].reduce((sum, one) => sum + (shares.get(one) ?? 0), 0);
  return { name: name.replace(/\$\d+$/, "") || variable, at, place, scriptShare };
}

function findSameProps(own: Component | undefined, ms: number, cost: Sample): Candidate[] {
  if (!own?.at || ms < cost.total * NOTABLE_SHARE) return [];
  const title = `${own.name} renders again although its props are the same`;
  const fix = `Wrap ${own.name} in memo(), which skips it as long as its parent passes the same props. ${IN_PLACE}`;
  return [{ id: "wasted-renders", ms, title, fix, at: own.at }];
}

function breakDown({ total, script, layout }: Sample): string {
  const parts: [ms: number, what: string, next: string][] = [
    [script, "JavaScript", "Render less at once, and what is closed or out of view later."],
    [layout, "style and layout", "Show less at once, or put content-visibility: auto on what is below the fold."],
    [total - script - layout, "painting and the rest", "Look for costly drawing: canvas, blur, shadows, large images."],
  ];
  parts.sort(([a], [b]) => b - a);
  return `${parts.map(([ms, what]) => `${Math.floor(ms)} ms ${what}`).join(", ")}. ${parts[0]?.[2]}`;
}

function findSlowFunctions(stage: Stage, functions: HotFunction[], cost: Sample, metric: string): Candidate[] {
  const thrashes = cost.layouts > THRASHING.layouts && cost.layout > cost.total * THRASHING.share;
  return functions.map((hot) => {
    const { name, share, via } = hot;
    const ms = share * (cost.script + (thrashes ? cost.layout : 0));
    const source = functionAt(stage, hot.at, name);
    const reads = thrashes ? [...source.matchAll(READS_LAYOUT)] : [];
    if (reads[0]) {
      const names = [...new Set(reads.map(([read]) => read))].join(" and ");
      const title = `${name} forces the browser to lay out the page ${Math.round(cost.layouts)}×`;
      const fix = `Read what no write changes before the first write, and what a write changes (check ${names}) once after it, for all elements together.`;
      return { id: "layout-thrash", ms, title, fix, at: lineIn(hot.at, source, reads[0].index) };
    }
    const { fix, at } = adviseOn(stage, hot, metric);
    const title = `${name} is slow${via ? `, mostly in ${via}` : ""}`;
    return { id: "hot-function", ms, title, fix, at, subject: subjectOf(hot) };
  });
}

const subjectOf = ({ name, at }: Named) => `${at.file}:${at.line} ${name}`;

/** The page times what adds rules, since a slow machine takes too few samples to see it. */
function findStyleWork(
  stage: Stage,
  styles: StyleTimes,
  functions: HotFunction[],
  cost: Sample,
  wasted: Set<unknown>,
): Candidate[] {
  const lines = Object.entries(styles).flatMap(([frame, spent]) => {
    const at = locateFrame(stage.bundle, frame);
    // What a package adds is not for the project to change.
    return at && !at.external ? [{ ...spent, at, by: functionAround(stage.bundle, at) }] : [];
  });
  return [...Map.groupBy(lines, ({ by }) => placeIn(by.at))].flatMap(([place, own]) => {
    if (wasted.has(place)) return [];
    const { by, at } = own.reduce((a, b) => (b.ms > a.ms ? b : a));
    // One call says nothing: it may be a single sheet, or the machine held it up.
    const ms = own.reduce((sum, one) => sum + one.ms, 0) - Math.max(...own.map(({ longest }) => longest));
    const timed = (ms * stage.device.factor) / (cost.total - cost.layout);
    if (timed <= STYLES_SHARE) return [];
    const hot = functions.find((one) => placeIn(one.at) === place);
    // Of many rounds, and with what else it does for them, like making the element.
    const share = hot && hot.share > STYLES_SHARE ? hot.share : Math.min(1, timed);
    const title = `${(hot ?? by).name} adds style rules each time, and each one makes the browser restyle the page`;
    const found = { id: "style-injection" as const, ms: cost.layout + share * cost.script, title, fix: STYLE_ADVICE };
    return [{ ...found, at, subject: subjectOf(hot ?? by) }];
  });
}
