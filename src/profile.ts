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
  /** Share of all script time by where a function of the project starts, with everything it calls. */
  shares: Map<string, number>;
}

export const FRAMEWORK = /^(react|react-dom|scheduler|vue|@vue(\/.*)?)$/;
/** From this share on, one line or call stands for all the time of a function. */
export const CLEAR_SHARE = 0.4;
export const REACTIVITY = "@vue/reactivity";
const MAX_ROUNDS = 5;
const ENOUGH_MICROSECONDS = 60_000;
const MAX_GAP = 5000;

/** Charges every sample to the innermost function of the project, so a slow `Intl` or lodash call points at whoever makes it. */
export async function profile(
  stage: Stage,
  work: (stage: Stage) => Promise<unknown>,
  prepare: (stage: Stage) => Promise<unknown> = async () => {},
  limit = 0,
): Promise<Profiled> {
  const { cdp, bundle } = stage;
  const { factor } = stage.device;
  type Hot = Omit<HotFunction, "share" | "via" | "lines">;
  const hot = new Map<string, Hot & { time: number; via: Map<string, number>; lines: Map<number, number> }>();
  const packages = new Map<string, number>();
  const inclusive = new Map<string, number>();
  const importOf = (name: string) => (FRAMEWORK.test(name) ? name : (bundle.packages.get(name)?.through ?? name));
  const locate = (url: string, line: number, column?: number) =>
    URL.canParse(url) ? bundle.locate(new URL(url).pathname, line, column) : undefined;
  let total = 0;
  let rounds = 0;
  /** Close to `limit`, the share from which on a function counts, it takes more to be on the same side every time. */
  const patience = () =>
    rounds < 3 || [...hot.values()].some(({ time }) => time > (total * limit) / 2 && time < total * limit * 2) ? 4 : 1;
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
  for (; rounds < MAX_ROUNDS * patience() && total < ENOUGH_MICROSECONDS * patience(); rounds++) {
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
        const name = functionName.replace(/\$\d+$/, "");
        const head = locate(url, lineNumber, columnNumber);
        // Vue starts what it makes of <script setup> with one or two lines of its own.
        const lines = name === "setup" && head?.external ? [1, 2] : [];
        const body = lines.map((line) => locate(url, lineNumber + line)).find((at) => at && !at.external);
        stack.push({ name, at: body ?? head });
      }
      const own = stack.flatMap(({ at }) => (at && !at.external ? [placeOf(at)] : []));
      for (const place of new Set(own)) add(inclusive, place, time);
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
  const byImport = new Map([...packages].map(([name, time]) => [name, toMs(time)]));
  return { functions, ms: toMs(total), packages: byImport, shares: new Map(ranked(inclusive, total)) };
}

export const placeOf = ({ file, line }: Location) => `${file}:${line}`;

function add<Key>(times: Map<Key, number>, key: Key, time: number): void {
  times.set(key, (times.get(key) ?? 0) + time);
}

const ranked = <Key>(times: Map<Key, number>, whole: number) =>
  [...times].map(([key, time]): [Key, number] => [key, time / whole]).sort(([, a], [, b]) => b - a);

const isFramework = ({ at }: Frame) => at?.external !== REACTIVITY && FRAMEWORK.test(at?.external ?? "");

/** The innermost function of the project before the framework, for a stack that starts with the innermost call. */
function findCulprit(stack: Frame[], bundle: Stage["bundle"]): Omit<HotFunction, "share" | "lines"> | undefined {
  const own = stack.findIndex((frame) => isFramework(frame) || (frame.at && !frame.at.external));
  if (own < 0 || isFramework(stack[own]!)) return;
  const end = stack.findIndex((frame, index) => index > own && isFramework(frame));
  const callers = stack
    .slice(own, end < 0 ? undefined : end)
    .flatMap(({ name, at }) => (at && !at.external ? [describe(bundle, name, at)] : []));
  // A callback, like the one for map(), is part of the function around it.
  const { name, at } = callers.find(({ kind }) => kind !== CALLBACK) ?? callers[0]!;
  const library = stack.slice(0, own).findLast(({ at }) => at?.external)?.at?.external;
  return {
    name,
    at,
    via: own ? (library ?? stack[0]!.name) : undefined,
    hook: callers.find(({ kind }) => HOOKS.includes(kind ?? ""))?.kind ?? (end < 0 ? CALLBACK : undefined),
  };
}

/** "An effect in useCards.ts" for a function that has no name of its own. */
function describe(bundle: Stage["bundle"], name: string, at: Location): { name: string; at: Location; kind?: string } {
  const { base, ext } = path.parse(at.file);
  const lines = bundle.sourceOf(at.file).split("\n");
  const [before = "", text = ""] = ["", ...lines].slice(at.line - 1, at.line + 1);
  if (ext === ".vue" && name === "setup" && !/\bsetup\b/.test(text))
    return { name: `The setup of ${base}`, at, kind: "setup" };
  if (ext === ".vue" && !name && /^\s*</.test(text)) {
    const line = lines.findIndex((text) => text.startsWith("<template")) + 1;
    return { name: `The template of ${base}`, at: { ...at, line } };
  }
  const code = before.endsWith("(") ? before + text : text;
  const known = KINDS.find(([pattern]) => pattern.test(code))?.[1];
  // The callback of `watch(…, { immediate: true })` is called "watch.immediate".
  if (name && !name.startsWith("watch.")) return { name, at, kind: known };
  const kind = known ?? CALLBACK;
  return { name: `${/^[aeiou]/.test(kind) ? "An" : "A"} ${kind} in ${base}`, at, kind };
}

const CALLBACK = "callback";
const HOOKS = ["effect", "useMemo", "computed", "setup", "watcher"];
const KINDS: [RegExp, string][] = [
  [/use\w*Effect\(|onMounted\(|^ *mounted\(/, "effect"],
  [/^ *(setup|data|created)\(/, "setup"],
  [/\bwatch\w*\(/, "watcher"],
  [/useMemo\(/, "useMemo"],
  [/computed\(/, "computed"],
  [/\bon[A-Z]\w*[=:]/, "event handler"],
];
