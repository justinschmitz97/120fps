import path from "node:path";
import type { Sample, Stage } from "./browser.js";
import { findImport, functionAt, lineIn, locateCode } from "./locate.js";
import { CLEAR_SHARE, FRAMEWORK, profile, type HotFunction, type Profiled } from "./profile.js";
import { findRenderProblems, READS_LAYOUT, type Component } from "./renders.js";
import type { Finding } from "./types.js";

const MIN_SHARE = 0.1;
const LARGE_DOM = 1500;
const LONG_LIST = 100;

export interface Work {
  name: string;
  /** Puts the page into the state right before the measured work. */
  prepare(stage: Stage): Promise<unknown>;
  work(stage: Stage): Promise<unknown>;
}

interface Subject extends Work {
  cost: Sample;
  fails: boolean;
  /** Below this a fix would not be noticeable. */
  relevantMs: number;
}

/** A finding before it is known whether it matters; without a place it is nothing the reader can change. */
export type Candidate = Omit<Finding, "metric">;

/** Explains where the time of one metric goes. */
export async function diagnose(
  stage: Stage,
  { name, cost: measured, fails, relevantMs, prepare, work }: Subject,
): Promise<{ causes: Finding[]; rest?: string }> {
  const profiled = await profile(stage, work, prepare);
  // Chrome does not count promise callbacks as script, and Vue renders in one.
  const script = Math.min(measured.total - measured.layout, Math.max(measured.script, profiled.ms));
  const cost = { ...measured, script };
  await prepare(stage);
  await stage.run(() => void (window.__fps.commits = []));
  await work(stage);
  const { commits, types, self, list, nodes } = await stage.run((scene) => {
    const { commits, types, scenes, measured } = window.__fps;
    window.__fps.commits = null;
    return {
      commits: commits!,
      types: types.map((type) => ({ name: type.name, code: type.toString() })),
      // The scene of a story or sidecar may hand it new props each time.
      self: scenes[scene]?.view ? -1 : types.indexOf(measured!),
      list: window.__fps.longestList(),
      nodes: window.__fps.domNodes(),
    };
  }, stage.scene);
  const components = types.map(({ name, code }) => {
    const at = locateCode(stage, code);
    // Inside of forwardRef() it has no name but that of its variable.
    const [, variable] = (at && functionAt(stage, at).match(/^.*(?:const|let|var)\s+(\w+)/)) ?? [];
    return { name: name.replace(/\$\d+$/, "") || variable || "", at };
  });

  const candidates = [
    ...findSlowFunctions(stage, profiled.functions, cost, name),
    ...findRenderProblems(stage, commits, components, cost).filter(({ at }) => at),
  ];
  // New rules restyle every node, which is no fault of the nodes.
  if (nodes > LARGE_DOM && !candidates.some(({ id }) => id === "style-injection"))
    candidates.push(describeLargeDom(nodes, cost, list.count, components[list.type]));
  const causes = candidates.filter(({ ms }) => ms >= relevantMs && ms >= cost.total * MIN_SHARE);
  const isUnexplained = () => fails && causes.reduce((sum, { ms }) => sum + ms, 0) < cost.total / 2;
  const own = components[self];
  if (name === "update" && own?.at && isUnexplained()) {
    const title = `${own.name} renders again although its props are the same`;
    const fix = `Wrap ${own.name} in memo(), which skips it as long as its parent passes the same props.`;
    causes.push({ id: "wasted-renders", ms: cost.total, title, fix, at: own.at });
  }
  if (isUnexplained()) causes.push(...findSlowPackage(stage.bundle, profiled, cost));
  return {
    causes: causes.map((candidate) => ({ ...candidate, metric: name })),
    ...(isUnexplained() && { rest: `${causes.length ? "All of" : "No single cause for"} ${name}: ${breakDown(cost)}` }),
  };
}

function describeLargeDom(nodes: number, cost: Sample, siblings: number, owner?: Component): Candidate {
  const isList = siblings > LONG_LIST;
  const list = isList ? `; ${owner?.name || "The component"} renders ${siblings.toLocaleString("en-US")} siblings` : "";
  const title = `${nodes.toLocaleString("en-US")} DOM nodes${list}`;
  const fix = isList
    ? "Render only the rows in view (virtualize) or a page of them; find in page then only reaches those."
    : "Render only what is in view or open, and the rest when somebody gets there.";
  // Painting, and one layout: that much is the price of the nodes themselves.
  const ms = cost.total - cost.script - cost.layout + cost.layout / Math.max(1, cost.layouts);
  return { id: "large-dom", ms, title, fix, at: owner?.at };
}

function breakDown({ total, script, layout }: Sample): string {
  const parts: [ms: number, what: string, next: string][] = [
    [script, "JavaScript", "Render less at once, and what is closed or out of view later."],
    [
      layout,
      "style and layout",
      "Show fewer elements at once, or put content-visibility: auto on what is below the fold.",
    ],
    [
      total - script - layout,
      "painting and other work of the browser",
      "Look for what is costly to draw: canvas, blur, shadows, large images.",
    ],
  ];
  parts.sort(([a], [b]) => b - a);
  return `${parts.map(([ms, what]) => `${Math.round(ms)} ms ${what}`).join(", ")}. ${parts[0]![2]}`;
}

export function findSlowFunctions(stage: Stage, functions: HotFunction[], cost: Sample, metric: string): Candidate[] {
  const thrashes = cost.layouts > 10 && cost.layout > cost.total * 0.15;
  return functions.slice(0, 3).map((hot) => {
    const { name, share, via } = hot;
    const ms = share * (cost.script + (thrashes ? cost.layout : 0));
    const source = functionAt(stage, hot.at);
    const reads = thrashes ? [...source.matchAll(READS_LAYOUT)] : [];
    if (reads[0]) {
      const names = [...new Set(reads.map(([read]) => read))].join(" and ");
      const title = `${name} forces the browser to lay out the page ${Math.round(cost.layouts)}×`;
      const fix = `Read what no write changes before the first write, and what a write changes (check ${names}) once after it, for all elements together.`;
      return { id: "layout-thrash", ms, title, fix, at: lineIn(hot.at, source, reads[0].index) };
    }
    const { fix, at } = adviseOn(stage, hot, metric);
    if (fix === STYLE_ADVICE && share > MIN_SHARE) {
      const title = `${name} adds style rules each time, and each one makes the browser restyle the page`;
      return { id: "style-injection", ms: cost.layout + share * cost.script, title, fix, at };
    }
    return { id: "hot-function", ms, title: `${name} is slow${via ? `, mostly in ${via}` : ""}`, fix, at };
  });
}

/** The import whose packages take the most time, when that is a large part. */
function findSlowPackage(bundle: Stage["bundle"], profiled: Profiled, { total, script }: Sample): Candidate[] {
  const [[name, profiledMs] = ["", 0]] = [...profiled.packages]
    .filter(([name]) => bundle.packages.has(name) && !path.isAbsolute(name) && !FRAMEWORK.test(name))
    .sort(([, a], [, b]) => b - a);
  const ms = profiledMs * (script / profiled.ms);
  // The function that calls it is the better place.
  if (ms < total / 4 || profiled.functions.slice(0, 3).some(({ via }) => via === name)) return [];
  const statement = findImport(bundle, name);
  const parts =
    (statement?.from === name && statement.names.filter((part) => /^[A-Z]/.test(part)).join(", ")) || "its parts";
  const title = `${name} and what it loads take the time, not your own code`;
  const fix = `Render fewer of ${parts} at once, and later what is closed or out of view.`;
  return [{ id: "hot-function", ms, title, fix, at: statement?.at }];
}

/** What makes this function slow, judging by its code, and the line where to change it. */
export function adviseOn(stage: Stage, hot: HotFunction, metric = "mount") {
  const { at, lines, via } = hot;
  const source = functionAt(stage, at);
  const isLibrary = stage.bundle.packages.has(via ?? "");
  // The time in a package says nothing about the code around the call, unless that asks for something costly.
  const known = PATTERNS.slice(0, isLibrary ? ASKS_PACKAGE : undefined).flatMap(([pattern, advise]) =>
    (pattern instanceof RegExp ? [...source.matchAll(pattern)] : pattern(source)).map((match) => ({
      at: lineIn(at, source, match.index!),
      last: lineIn(at, source, match.index! + match[0].length).line,
      fix: advise(match),
    })),
  );
  const [[line, share] = [at.line, 0]] = lines;
  const isClear = share > CLEAR_SHARE;
  const best = isClear ? known.find(({ at, last }) => at.line <= line && line <= last) : known[0];
  const call = isLibrary ? source.search(new RegExp(`\\b${via!.split("/").at(-1)}\\b`, "i")) : -1;
  const fix = best?.fix ?? fallbackAdvice(hot, metric, isLibrary);
  return {
    isKnown: !!best,
    fix: stage.bundle.framework === "vue" ? fix.replace("useMemo", "computed") : fix,
    at: isClear ? { ...at, line } : (best?.at ?? (call >= 0 ? lineIn(at, source, call) : at)),
  };
}

function fallbackAdvice({ name, hook, via }: HotFunction, metric: string, isLibrary: boolean): string {
  const it = /^An? /.test(name) ? "it" : name;
  if (name.startsWith("The template"))
    return "Compute this once in a computed, for all rows of a list: the template runs again on every update.";
  if (hook === "effect") return "It holds up the page right after rendering: do only what the part in view needs.";
  if (hook === "callback" || (!hook && metric !== "mount" && metric !== "update"))
    return `Call ${it} once and keep the result, give it less to do, or move it to a worker.`;
  if (hook && metric === "update")
    return `Its ${hook} runs again although nothing changed: keep what it depends on the same between renders.`;
  if (hook) return `It is in a ${hook} already, so make it do less, or prepare the result where the data is loaded.`;
  if (!IS_COMPONENT.test(name))
    return `Call ${it} once: at the top level of the module if its input never changes, else in a useMemo.`;
  return isLibrary
    ? `Render fewer of them at once: each one runs code of ${via}.`
    : `Move the slow part of ${name} into a useMemo, or out of the component if it never changes.`;
}

const IS_COMPONENT = /^(use)?[A-Z](?!n? )/;
const STYLE_ADVICE =
  "Reuse one class per distinct style (cache it by its declarations), or use static CSS with variables for what changes.";
/** The first patterns ask a package for something costly; the others are code of the function itself. */
const ASKS_PACKAGE = 2;

/** What slow functions usually contain, and the fix that goes with it. */
const PATTERNS: [RegExp | typeof findNestedSearches, advise: (match: RegExpMatchArray) => string][] = [
  [
    /JSON\.parse\(\s*JSON\.stringify|structuredClone|cloneDeep/g,
    () =>
      "Copy only what changes, like [...list], instead of a deep clone; the items are then shared, so do not edit them.",
  ],
  [
    /(?<!function )\b(styled|css|withStyles|makeStyles)\b\s*[.(`<]/g,
    ([, call]) => `Move the ${call} call to the top level of the module: in here every render makes new styles.`,
  ],
  [
    /new (Intl\.\w+)\(|\.(toLocale\w*String)\(/g,
    ([, type, method]) =>
      `Create ${type ? `the ${type}` : `one Intl formatter instead of calling ${method}()`} at the top level of the module, one per locale and options, and reuse it.`,
  ],
  [/insertRule|createElement\(["']style/g, () => STYLE_ADVICE],
  [
    /(?:\.{3})?([\w.]*)\]?\s*\.(?:sort|toSorted)\(/g,
    ([, list]) => `Sort ${list || "it"} once: before the loop, in a useMemo, or where the data is loaded.`,
  ],
  [
    findNestedSearches,
    ([, list, search, plural, lookup]) =>
      `Build a Map or Set from ${list ?? plural} once before the loop and look up in it, instead of calling ${search ?? lookup}() for every item.`,
  ],
];

/** A search through a list inside of a loop. */
function findNestedSearches(source: string): RegExpMatchArray[] {
  const loops = /\b(for|while|map|filter|forEach|reduce|some|every|find|findIndex|flatMap)\s*\(/g;
  // A string has includes() and indexOf() as well, so these count for what sounds like a list.
  const searches = /([\w.]+)\.(find|findIndex|filter|some)\(|(\w*(?:s|[lL]ist))\.(includes|indexOf)\(/g;
  return [...source.matchAll(loops)].flatMap(({ index, 0: loop }) =>
    [...source.matchAll(searches)].filter((match) => {
      const between = source.slice(index + loop.length, match.index);
      const isInside = between.split(/[({]/).length >= between.split(/[)}]/).length;
      return match.index >= index + loop.length && isInside;
    }),
  );
}
