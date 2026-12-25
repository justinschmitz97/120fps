import path from "node:path";
import type { Stage } from "./browser.js";
import { posix } from "./project.js";
import type { Location } from "./types.js";

export interface HotFunction {
  name: string;
  at: Location;
  /** Time by line, the slowest first. */
  lines: [line: number, share: number][];
  /** Share of all script time spent in this function and the library or browser calls it makes itself. */
  share: number;
  /** What it called that took most of that time. */
  via?: string;
  /** The hook it runs in, or `callback` when the browser called and not the framework. */
  hook?: string;
  /** What the browser or the framework called to get here. */
  origin: Location;
}

interface Frame {
  name: string;
  at?: ReturnType<Stage["bundle"]["locate"]>;
}

export interface Profiled {
  /** The slowest first. */
  functions: HotFunction[];
  /** Time in JavaScript for one round, on the reference device. */
  ms: number;
  /** The part of it that runs in each project file and in what a package imported there brings along. */
  packages: Map<string, number>;
}

export const FRAMEWORK = /^(react|react-dom|scheduler|vue|@vue(\/.*)?)$/;
/** From this share on, one line or call stands for all the time of a function. */
export const CLEAR_SHARE = 0.4;
const MAX_ROUNDS = 5;
const ENOUGH_MICROSECONDS = 60_000;
const MAX_GAP = 5000;

/** Charges every sample to the innermost function of the project, so a slow `Intl` or lodash call points at whoever makes it. */
export async function profile(
  stage: Stage,
  work: (stage: Stage) => Promise<unknown>,
  prepare: (stage: Stage) => Promise<unknown> = async () => {},
): Promise<Profiled> {
  const { cdp, bundle } = stage;
  const { factor } = stage.device;
  type Hot = Omit<HotFunction, "share" | "via" | "lines">;
  const hot = new Map<string, Hot & { time: number; via: Map<string, number>; lines: Map<number, number> }>();
  const packages = new Map<string, number>();
  const importOf = (name: string) => (FRAMEWORK.test(name) ? name : (bundle.packages.get(name)?.through ?? name));
  const locate = (url: string, line: number, column?: number) =>
    URL.canParse(url) ? bundle.locate(new URL(url).pathname, line, column) : undefined;
  let total = 0;
  let rounds = 0;
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
  for (; rounds < MAX_ROUNDS && total < ENOUGH_MICROSECONDS; rounds++) {
    await prepare(stage);
    // Coverage throws optimized code away. The profiler blames the caller for code that was optimized before it started.
    await cdp.send("Profiler.startPreciseCoverage", { callCount: true });
    await cdp.send("Profiler.stopPreciseCoverage");
    await cdp.send("Profiler.start");
    await work(stage);
    const { nodes, samples = [], timeDeltas = [] } = (await cdp.send("Profiler.stop")).profile;
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const parents = new Map(nodes.flatMap(({ id, children = [] }) => children.map((child) => [child, id])));
    const times = new Map<number, number>();
    // A longer gap is the profiler itself getting started, not what this one sample saw.
    samples.forEach((id, index) => add(times, id, Math.max(0, Math.min(MAX_GAP, timeDeltas[index]!))));
    for (const [id, time] of times) {
      const { callFrame, positionTicks = [] } = nodeById.get(id)!;
      if (/^\((idle|program|root)\)$/.test(callFrame.functionName)) continue;
      total += time;
      const ticked = positionTicks.reduce((sum, { ticks }) => sum + ticks, 0);
      const spent = positionTicks.map(({ line, ticks }) => ({
        at: locate(callFrame.url, line - 1),
        time: (time * ticks) / ticked,
      }));
      // By line, since the top level of all packages is a single function of the bundle.
      for (const { at, time } of spent) if (at) add(packages, importOf(at.external ?? posix(at.file)), time);

      const stack: Frame[] = [];
      for (let node = nodeById.get(id); node; node = nodeById.get(parents.get(node.id)!)) {
        const { functionName, url, lineNumber, columnNumber } = node.callFrame;
        stack.push({ name: functionName.replace(/\$\d+$/, ""), at: locate(url, lineNumber, columnNumber) });
      }
      const culprit = findCulprit(stack, bundle);
      if (!culprit) continue;
      const { name, at, via } = culprit;
      const key = `${at.file}:${at.line}:${name}`;
      const entry = hot.get(key) ?? { ...culprit, time: 0, via: new Map(), lines: new Map() };
      hot.set(key, entry);
      entry.time += time;
      if (via !== undefined) add(entry.via, via, time);
      else for (const line of spent) if (line.at?.file === at.file) add(entry.lines, line.at.line, line.time);
    }
  }
  await cdp.send("Profiler.disable");
  const functions = [...hot.values()]
    .sort((a, b) => b.time - a.time)
    .map(({ time, via, lines, ...entry }) => {
      const [[name, share] = ["", 0]] = ranked(via, time);
      return { ...entry, share: time / total, lines: ranked(lines, time), ...(share > CLEAR_SHARE && { via: name }) };
    });
  const toMs = (time: number) => (time / rounds / 1000) * factor;
  return { functions, ms: toMs(total), packages: new Map([...packages].map(([name, time]) => [name, toMs(time)])) };
}

function add<Key>(times: Map<Key, number>, key: Key, time: number): void {
  times.set(key, (times.get(key) ?? 0) + time);
}

const ranked = <Key>(times: Map<Key, number>, whole: number) =>
  [...times].map(([key, time]): [Key, number] => [key, time / whole]).sort(([, a], [, b]) => b - a);

const isFramework = ({ at }: Frame) => FRAMEWORK.test(at?.external ?? "");

/** The innermost function of the project before the framework, for a stack that starts with the innermost call. */
function findCulprit(stack: Frame[], bundle: Stage["bundle"]): Omit<HotFunction, "share" | "lines"> | undefined {
  const own = stack.findIndex((frame) => isFramework(frame) || (frame.at && !frame.at.external));
  if (own < 0 || isFramework(stack[own]!)) return;
  const end = stack.findIndex((frame, index) => index > own && isFramework(frame));
  const callers = stack
    .slice(own, end < 0 ? undefined : end)
    .flatMap(({ name, at }) => (at && !at.external ? [name ? { name, at } : describeNameless(bundle, at)] : []));
  // A callback, like the one for map(), is part of the function around it.
  const { name, at } = callers.find(({ kind }) => kind !== CALLBACK) ?? callers[0]!;
  const library = stack.slice(0, own).findLast(({ at }) => at?.external)?.at?.external;
  return {
    name,
    at,
    via: own ? (library ?? stack[0]!.name) : undefined,
    hook: callers.find(({ kind }) => HOOKS.includes(kind ?? ""))?.kind ?? (end < 0 ? CALLBACK : undefined),
    origin: callers.at(-1)!.at,
  };
}

/** "An effect in useCards.ts" for a function that has no name of its own. */
function describeNameless(bundle: Stage["bundle"], at: Location): { name: string; at: Location; kind?: string } {
  const { base, ext } = path.parse(at.file);
  const lines = bundle.sourceOf(at.file).split("\n");
  const [before = "", text = ""] = ["", ...lines].slice(at.line - 1, at.line + 1);
  if (ext === ".vue" && /^\s*</.test(text)) {
    const line = lines.findIndex((text) => text.startsWith("<template")) + 1;
    return { name: `The template of ${base}`, at: { ...at, line } };
  }
  const code = before.endsWith("(") ? before + text : text;
  const kind = KINDS.find(([pattern]) => pattern.test(code))?.[1] ?? CALLBACK;
  return { name: `${/^[aeiou]/.test(kind) ? "An" : "A"} ${kind} in ${base}`, at, kind };
}

const CALLBACK = "callback";
const HOOKS = ["effect", "useMemo", "computed"];
const KINDS: [RegExp, string][] = [
  [/use\w*Effect\(|watch\w*\(|onMounted\(/, "effect"],
  [/useMemo\(/, "useMemo"],
  [/computed\(/, "computed"],
  [/\bon[A-Z]\w*[=:]/, "event handler"],
];
