import { adviseOn, STYLE_ADVICE } from "./advice.js";
import type { Stage } from "./browser.js";
import { costOfList, describeLargeDom, findPackages } from "./heavy-parts.js";
import { CAUSE, LARGE_DOM, NOTABLE_SHARE, STYLES_SHARE, THRASHING, UNEXPLAINED } from "./limits.js";
import { findCode, functionAt, lineIn } from "./locate.js";
import { placeOf, profile, type HotFunction, type Profiled } from "./profile.js";
import { findRenderProblems, findRowProblems, IN_PLACE, READS_LAYOUT, type Component } from "./renders.js";
import type { Candidate, Location, Sample } from "./types.js";

export interface Work {
  name: string;
  /** Puts the page into the state right before the measured work. */
  prepare(stage: Stage): Promise<unknown>;
  work(stage: Stage): Promise<unknown>;
}

interface Subject extends Work {
  cost: Sample;
  fails: boolean;
  relevantMs: number;
}

export const limitOf = ({ cost, fails, relevantMs }: Omit<Subject, "prepare" | "work">) =>
  Math.max(fails ? CAUSE.failing : CAUSE.passing, relevantMs, cost.total * CAUSE.share);

export async function diagnose(stage: Stage, subject: Subject, strictness = 1) {
  const { name, cost: measured, fails, prepare, work } = subject;
  const needed = limitOf(subject) * strictness;
  // Packages are only looked at in a metric that fails, and their share takes several rounds to be the same each time.
  const limit = needed / (measured.total - measured.layout);
  const profiled = await profile(stage, work, prepare, limit, fails ? undefined : 1);
  // Chrome does not count promise callbacks as script, and Vue renders in one.
  const script = Math.min(measured.total - measured.layout, Math.max(measured.script, profiled.ms));
  const cost = { ...measured, script };
  await prepare(stage);
  await stage.run(() => window.__fps.startRecording());
  await work(stage);
  const recorded = await stage.run((scene) => window.__fps.stopRecording(scene), stage.scene);
  const { commits, self, page, list } = recorded;
  const components = recorded.types.map((type) => describeComponent(stage, type, profiled));
  const reactMs = measured.script * profiled.rendering;
  const rebuilt = name === "mount" ? 0 : recorded.rebuilt;
  const renders = commits.flatMap(({ renders }) => renders);
  // Whatever renders for nothing is slow for that reason, which is a cause of its own.
  const wasted = new Set(renders.map(({ type, wasted }) => wasted && placeIn(components[type]?.at)));
  const functions = profiled.functions.filter(({ at }) => !wasted.has(placeIn(at)));
  const candidates = [
    ...findSlowFunctions(stage, functions, cost, name),
    ...findRowProblems(stage, page, script, cost.total * rebuilt),
    ...findRenderProblems(stage, commits, components, { ...cost, reactMs, rebuilt }).filter(({ at }) => at),
  ];
  // New rules restyle every node, which is no fault of the nodes.
  if (page.nodes > LARGE_DOM && !candidates.some(({ id }) => id === "style-injection")) {
    const building = name === "mount" ? (reactMs * page.weight) / page.size : 0;
    const drawing = { ...cost, total: cost.total + building };
    candidates.push(describeLargeDom(stage, drawing, page, [components[page.type], components[self]]));
  }
  let causes = candidates.filter(({ ms }) => ms >= needed);
  const unexplained = (found = causes) => found.reduce((left, { ms }) => left - ms, cost.total);
  const isUnexplained = (found = causes) => fails && unexplained(found) > cost.total * UNEXPLAINED;
  // What the props do not change also runs without a render: frames, timers. And a memo() that holds has none.
  const isRendered = renders.some(({ type, isMemo }) => type === self && !isMemo);
  if (name === "update" && isRendered && isUnexplained()) {
    const shown = [...new Set(renders.map(({ type }) => type))];
    const share = shown.reduce((sum, type) => sum + (components[type]?.scriptShare ?? 0), 0);
    causes.push(...findSameProps(components[self], reactMs + share * script, cost));
  }
  const listMs = isUnexplained() && list ? costOfList(stage, list, profiled, cost) : 0;
  if (list && listMs) {
    const described = describeLargeDom(stage, cost, list, [components[list.type], components[self]]);
    causes = [...causes.filter(({ id }) => id !== "large-dom"), { ...described, ms: listMs }];
  }
  if (isUnexplained()) causes.push(...findPackages(stage, page, profiled, { ...cost, total: unexplained() }, name));
  const split = `${causes.length ? "All of" : "No single cause for"} ${name}: ${breakDown(cost)}`;
  return {
    causes: causes.map((candidate) => ({ ...candidate, metric: name })),
    ...(!listMs && isUnexplained(causes.filter(({ id }) => id !== "large-dom")) && { rest: split }),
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
  const scriptShare = shares.get(placeOf(asset, line + before.split("\n").length - 1));
  return { name: name.replace(/\$\d+$/, "") || variable, at, scriptShare };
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
  return `${parts.map(([ms, what]) => `${Math.round(ms)} ms ${what}`).join(", ")}. ${parts[0]?.[2]}`;
}

export function findSlowFunctions(stage: Stage, functions: HotFunction[], cost: Sample, metric: string): Candidate[] {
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
    if (fix === STYLE_ADVICE && share > STYLES_SHARE) {
      const title = `${name} adds style rules each time, and each one makes the browser restyle the page`;
      return { id: "style-injection", ms: cost.layout + share * cost.script, title, fix, at };
    }
    const title = `${name} is slow${via ? `, mostly in ${via}` : ""}`;
    return { id: "hot-function", ms, title, fix, at, subject: `${hot.at.file}:${hot.at.line} ${name}` };
  });
}
