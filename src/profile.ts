import path from "node:path";
import ts = require("typescript");
import type { Stage } from "./browser.js";
import { isMarkup } from "./component-files.js";
import { posix } from "./files.js";
import { FACTS } from "./frameworks/facts.js";
import { CLEAR_SHARE, MAX_SAMPLE_GAP_US, PROFILE_LIMIT_MS } from "./limits.js";
import { functionNode, isFunction, lineOf, nodesIn, once, parse, rolesOf } from "./syntax.js";
import type { Framework } from "./frameworks/index.js";
import type { Location } from "./types.js";

export interface HotFunction {
  name: string;
  at: Location;
  lines: [line: number, share: number][];
  /** Share of all script time spent in this function and the library or browser calls it makes itself. */
  share: number;
  /** The packages and browser functions it called, the slowest first. */
  calls: [name: string, share: number][];
  /** The one that took most of that time. */
  via?: string;
  /** The hook it runs in, or `callback` when the browser called and not the framework. */
  hook?: string;
  hookAt?: Location;
}

type Culprit = Omit<HotFunction, "share" | "lines" | "calls">;

interface Frame {
  name: string;
  at?: ReturnType<Stage["bundle"]["locate"]>;
  /** Where it starts in the output. */
  place: string;
}

export interface Profiled {
  functions: HotFunction[];
  /** Time in JavaScript for one round, on the reference device. */
  ms: number;
  /** The part of it that runs in each project file and in what a package imported there brings along. */
  packages: Map<string, number>;
  /** Share of all script time by the line of the output where a function starts, with everything it calls. */
  shares: Map<string, number>;
  /** Share of the framework itself, so not of the project, packages or the browser. */
  rendering: number;
}

export const isCore = (name: string) => FACTS.some(({ core }) => core.test(name));
export const REACTIVITY = "@vue/reactivity";
const USUAL_ROUNDS = 3;
const MAX_ROUNDS = 5;
const ENOUGH_MICROSECONDS = 60_000;
const SAMPLE_MICROSECONDS = 100;

type Step = (stage: Stage) => Promise<unknown>;
type CpuProfile = Awaited<ReturnType<typeof runProfiler>>;
type Node = CpuProfile["nodes"][number];
type Entry = Culprit & { time: number; calls: Map<string, number>; lines: Map<number, number> };

/** Charges every sample to the innermost function of the project, so a slow `Intl` or lodash call points at whoever makes it. `limit`: the share from which on a function counts; after the `least` rounds others only follow when one comes near it. */
export async function profile(
  stage: Stage,
  work: Step,
  prepare: Step = async () => {},
  limit = 0,
  least = USUAL_ROUNDS,
): Promise<Profiled> {
  const { cdp } = stage;
  const { factor } = stage.device;
  const seen = new Seen(stage.bundle, limit);
  let rounds = 0;
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: SAMPLE_MICROSECONDS });
  const deadline = Date.now() + PROFILE_LIMIT_MS;
  for (; needsMore(); rounds++) {
    await prepare(stage);
    seen.add(await runProfiler(stage, () => work(stage)));
  }
  function needsMore(): boolean {
    // A slow or busy machine takes a sample per round or none, so what counts there is how many it has.
    if (!rounds || (seen.isFew && Date.now() < deadline)) return true;
    const isOpen = rounds < least || (rounds < USUAL_ROUNDS && seen.hasSlow(limit / 2));
    const patience = isOpen || seen.isFew || seen.isClose ? 4 : Number(seen.hasSlow(limit));
    return rounds < MAX_ROUNDS * patience && seen.total < ENOUGH_MICROSECONDS * patience;
  }
  await cdp.send("Profiler.disable");
  return seen.result((time) => (time / rounds / 1000) * factor);
}

async function runProfiler({ cdp }: Stage, work: () => Promise<unknown>) {
  // Coverage throws optimized code away. The profiler blames the caller for code that was optimized before it started.
  await cdp.send("Profiler.startPreciseCoverage", { callCount: true });
  await cdp.send("Profiler.stopPreciseCoverage");
  await cdp.send("Profiler.start");
  await work();
  return (await cdp.send("Profiler.stop")).profile;
}

class Seen {
  total = 0;
  private readonly rounds: Round[] = [];
  private samples = 0;
  private readonly hot = new Map<string, Entry>();
  private readonly packages = new Map<string, number>();
  private readonly inclusive = new Map<string, number>();

  constructor(
    private readonly bundle: Stage["bundle"],
    private readonly limit: number,
  ) {}

  /** Nine of a function at the limit are expected after enough samples, so it cannot have been missed. None can reach a limit above the whole. */
  get isFew(): boolean {
    return this.limit > 0 && this.limit < 1 && this.samples < 9 / this.limit;
  }

  /** Close to the limit it takes more to be on the same side every time: within three standard deviations of what so many samples see. */
  get isClose(): boolean {
    const limit = this.total * this.limit;
    // The fewer there are, the more time each one stands for.
    const deviation = Math.sqrt((limit * this.total) / this.samples);
    return [...this.hot.values()].some(({ time }) => Math.abs(time - limit) < 3 * deviation);
  }

  hasSlow(limit: number): boolean {
    return [...this.hot.values()].some(({ time }) => time >= this.total * limit);
  }

  add({ nodes, samples = [], timeDeltas = [] }: CpuProfile): void {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const parents = new Map(nodes.flatMap((node) => (node.children ?? []).map((child) => [child, node])));
    const times = new Map<Node | undefined, number>();
    const round = { rendering: 0, total: 0 };
    this.rounds.push(round);
    // A longer gap is the profiler itself getting started, not what this one sample saw.
    samples.forEach((id, index) =>
      add(times, byId.get(id), Math.max(0, Math.min(MAX_SAMPLE_GAP_US, timeDeltas[index] ?? 0))),
    );
    for (const [node, time] of times)
      if (node && !/^\((idle|program|root)\)$/.test(node.callFrame.functionName))
        this.charge(node, time, parents, round);
  }

  private charge(node: Node, time: number, parents: Map<number, Node>, round: Round): void {
    const { bundle, packages, hot } = this;
    const { callFrame, positionTicks = [] } = node;
    this.total += time;
    round.total += time;
    const ticked = positionTicks.reduce((sum, { ticks }) => sum + ticks, 0);
    this.samples += ticked;
    const spent = positionTicks.map(({ line, ticks }) => ({
      at: this.locate(callFrame.url, line - 1),
      time: (time * ticks) / (ticked || 1),
    }));
    const importOf = (name: string) => (isCore(name) ? name : (bundle.packages.get(name)?.through ?? name));
    // By line, since the top level of all packages is a single function of the bundle.
    for (const { at, time } of spent) if (at) add(packages, importOf(at.external ?? posix(at.file)), time);

    const whole: Frame[] = [];
    for (let one: Node | undefined = node; one; one = parents.get(one.id)) whole.push(this.frameOf(one));
    const stack = fromReader(whole, bundle.framework);
    const isFramework = frameworkIn(bundle.framework);
    const ours = stack.filter((frame) => frame.at && !isFramework(frame));
    for (const place of new Set(ours.map(({ place }) => place))) add(this.inclusive, place, time);
    const innermost = stack.find((frame) => frame.at) ?? stack[0];
    if (innermost && isFramework(innermost)) round.rendering += time;
    const culprit = findCulprit(stack, bundle);
    if (!culprit) return;
    const { name, at, via } = culprit;
    const key = `${at.file}:${at.line}:${name}`;
    const entry = hot.get(key) ?? { ...culprit, time: 0, calls: new Map(), lines: new Map() };
    hot.set(key, entry);
    entry.time += time;
    if (via !== undefined) add(entry.calls, via, time);
    else for (const line of spent) if (line.at?.file === at.file) add(entry.lines, line.at.line, line.time);
  }

  private locate = (url: string, line: number, column?: number) =>
    once(this.bundle, `${url}:${line}:${column}`, () =>
      URL.canParse(url) ? this.bundle.locate(new URL(url).pathname, line, column) : undefined,
    );

  private frameOf({ callFrame: { functionName, url, lineNumber, columnNumber } }: Node): Frame {
    const place = URL.canParse(url) ? placeOf(new URL(url).pathname, lineNumber) : "";
    const name = functionName.replace(/\$\d+$/, "");
    const head = this.locate(url, lineNumber, columnNumber);
    // Vue starts what it makes of <script setup> and of a template with one or two lines of its own.
    const isOwnMarkup = (at: Frame["at"]) => !!at && !at.external && isMarkup(at.file);
    // Those of a setup can pass for the component before it.
    const lines = name === "setup" || (!name && !isOwnMarkup(head)) ? [1, 2] : [];
    const body = lines.map((line) => this.locate(url, lineNumber + line)).find(isOwnMarkup);
    return { name, place, at: body && body.file !== head?.file ? body : head };
  }

  /** Chrome may build a function into its caller, and then counts a part of its time to the line that calls it. */
  private returnToCalled(): void {
    const { bundle, hot, limit, total } = this;
    const slow = [...hot.values()]
      .filter(({ name, time }) => limit && time >= total * limit && /^[\w.]+$/.test(name))
      .sort((a, b) => b.time - a.time)
      .map((entry) => ({ entry, call: new RegExp(`\\b${entry.name.split(".").at(-1)}\\(`) }));
    for (const caller of slow.length ? hot.values() : [])
      for (const [line, time] of caller.lines) {
        const text = bundle.sourceOf(caller.at.file).split("\n")[line - 1] ?? "";
        const called = slow.find(({ entry, call }) => entry !== caller && call.test(text))?.entry;
        if (!called) continue;
        caller.lines.delete(line);
        caller.time -= time;
        called.time += time;
      }
  }

  result(toMs: (time: number) => number): Profiled {
    const { total } = this;
    this.returnToCalled();
    const functions = [...this.hot.values()]
      .sort((a, b) => b.time - a.time)
      .map(({ time, ...entry }) => {
        const calls = ranked(entry.calls, time);
        const [via] = calls.find(([, share]) => share > CLEAR_SHARE) ?? [];
        return { ...entry, share: time / total, lines: ranked(entry.lines, time), calls, via };
      });
    const packages = new Map(Array.from(this.packages, ([name, time]) => [name, toMs(time)]));
    const shares = new Map(ranked(this.inclusive, total));
    return { functions, ms: toMs(total), packages, shares, rendering: shareOfFramework(this.rounds) };
  }
}

interface Round {
  rendering: number;
  total: number;
}

/** It does the same in each round, so the one with the most of it was held up by the machine. */
export function shareOfFramework(rounds: Round[]): number {
  const falling = rounds.toSorted((a, b) => b.rendering * a.total - a.rendering * b.total);
  const calm = falling.slice(Number(rounds.length > 1));
  const sum = (part: keyof Round) => calm.reduce((left, round) => left + round[part], 0);
  // A slow function would have been seen, so what is left is the framework.
  return sum("total") ? sum("rendering") / sum("total") : 1;
}

export const placeOf = (asset: string, offset: number) => `${asset}:${offset}`;

function add<Key>(times: Map<Key, number>, key: Key, time: number): void {
  times.set(key, (times.get(key) ?? 0) + time);
}

const ranked = <Key>(times: Map<Key, number>, whole: number) =>
  [...times].map(([key, time]): [Key, number] => [key, time / whole]).sort(([, a], [, b]) => b - a);

const frameworkIn =
  ({ reads }: Framework) =>
  ({ at }: Frame) =>
    isCore(at?.external ?? "") && !reads?.test(at?.file ?? "");

/** Vue goes through all fields of a value that a deep watcher watches. */
const isTraversal = ({ name, at }: Frame) => name === "traverse" && at?.external === REACTIVITY;

/** Without what reading a reactive value calls, since that time counts to the function that reads. */
function fromReader(stack: Frame[], { reads }: Framework): Frame[] {
  const own = stack.findIndex(({ at }) => at && !at.external);
  const before = stack.slice(0, Math.max(0, own)).findLastIndex(({ at }) => at);
  const isRead = !!reads?.test(stack[before]?.at?.file ?? "") && !stack.some(isTraversal);
  return isRead ? stack.slice(before) : stack;
}

/** The innermost function of the project before the framework, for a stack that starts with the innermost call. */
function findCulprit(stack: Frame[], bundle: Stage["bundle"]): Culprit | undefined {
  const isFramework = frameworkIn(bundle.framework);
  const own = stack.findIndex((frame) => isFramework(frame) || (frame.at && !frame.at.external));
  const innermost = stack[own];
  if (!innermost || isFramework(innermost)) {
    const at = stack.some(isTraversal) && once(bundle, "deep watcher", () => deepWatcher(bundle));
    return at ? { name: `The deep watcher in ${path.parse(at.file).base}`, at, hook: "deep watcher" } : undefined;
  }
  const end = stack.findIndex((frame, index) => index > own && isFramework(frame));
  const callers = stack
    .slice(own, end < 0 ? undefined : end)
    .flatMap(({ name, at, place }) =>
      at && !at.external ? [once(bundle, place + name, () => describe(bundle, name, at, place))] : [],
    );
  // A callback, like the one for map(), is part of the function around it.
  const culprit = callers.find(({ kind }) => kind !== CALLBACK) ?? callers[0];
  if (!culprit) return;
  const { name, at } = culprit;
  const library = stack.slice(0, own).findLast(({ at }) => at?.external)?.at?.external;
  const hook = callers.find(({ kind = CALLBACK }) => ![CALLBACK, HANDLER].includes(kind));
  return {
    name,
    at,
    hookAt: hook?.at,
    via: own ? (library ?? stack[0]?.name) : undefined,
    hook: hook?.kind ?? (end < 0 ? CALLBACK : undefined),
  };
}

/** What makes a watcher a deep one, and a package that hands on what it is asked for may do so; or a whole reactive(). */
const DEEP =
  /\bdeep\b(?=\s*[:=,}])(?!\s*[:=]\s*(?:false|!1))|\bwatch(?:\$\d+)?\((\w+),(?!(?:(?!\bwatch(?:\$\d+)?\()[^])*\bdeep\b)/g;
/** The only one in the whole output; of several nobody knows which one took the time. */
function deepWatcher({ assets, locate }: Stage["bundle"]): Location | undefined {
  const [found, another] = [...assets].flatMap(([asset, content]) => {
    const text = asset.endsWith(".js") ? content.toString() : "";
    return [...text.matchAll(DEEP)]
      .filter(([, source]) => !source || new RegExp(`\\b${source} = .*\\breactive(\\$\\d+)?\\(`).test(text))
      .map(({ index }) => text.slice(0, index).split("\n"))
      .map((lines) => locate(asset, lines.length - 1, lines.at(-1)?.length))
      .filter((at) => at && !isCore(at.external ?? ""));
  });
  return another || found?.external ? undefined : found;
}

export interface Named {
  name: string;
  at: Location;
  kind?: string;
}

/** The function around a line of the project, called as in a profile. */
export function functionAround(bundle: Stage["bundle"], { file, line }: Location): Named {
  const around = nodesIn(parse(bundle, file), isFunction)
    .filter((node) => lineOf(node) <= line && line <= lineOf(node, node.end))
    .map((node) => describe(bundle, node.name?.getText() ?? "", { file, line: lineOf(node) }, ""))
    .reverse();
  // A callback, like the one for map(), is part of the function around it.
  return around.find(({ kind }) => kind !== CALLBACK) ?? around[0] ?? { name: path.basename(file), at: { file, line } };
}

/** "An effect in useCards.ts" for a function that has no name of its own. */
function describe(bundle: Stage["bundle"], run: string, at: Location, place: string): Named {
  const { base } = path.parse(at.file);
  // React Compiler moves a function into a variable of its own, `t1`, which nobody wrote.
  const name = /^t\d+$/.test(run) && !new RegExp(`\\b${run}\\b`).test(bundle.sourceOf(at.file)) ? "" : run;
  const compiled = bundle.framework.describe?.(name, at, bundle, place);
  if (compiled) return compiled;
  const node = functionNode(bundle, at, name);
  const known = node && kindOf(node, bundle);
  const owner = node && ts.isClassLike(node.parent) && node.parent.name;
  // The callback of `watch(…, { immediate: true })` is called "watch.immediate".
  if (name && !name.startsWith("watch.")) return { name: owner ? `${owner.text}.${name}` : name, at, kind: known };
  // Inside of memo() or in a file that shares its names with another it has only that of its variable.
  const [, , variable] = (!known && node && KEPT_IN.exec(textBefore(node))) || [];
  if (variable) return { name: variable, at, kind: known };
  const kind = known ?? CALLBACK;
  return { name: `${/^(?!use)[aeiou]/.test(kind) ? "An" : "A"} ${kind} in ${base}`, at, kind };
}

function kindOf(node: ts.Node, { framework }: Stage["bundle"]): string | undefined {
  const roles = rolesOf(node);
  const kinds = [...(framework.kinds ?? []), ...KINDS];
  return kinds.find(([pattern]) => roles.some((role) => pattern.test(role)))?.[1];
}

const KEPT_IN = /^(export )?const (\w+(?=[^=]* =$)|[A-Z]\w*(?=[^=]* = [\w.<>(]+\($))/;
/** Its statement up to it. */
const textBefore = (node: ts.Node) =>
  node.getSourceFile().text.slice(ts.findAncestor(node, ts.isStatement)?.getStart(), node.getStart()).trimEnd();

const CALLBACK = "callback";
const HANDLER = "event handler";
const KINDS: [RegExp, string][] = [
  [/^use\w*Effect$/, "effect"],
  [/^useMemo$/, "useMemo"],
  [/^on[A-Z]/, HANDLER],
];
