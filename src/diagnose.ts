import path from "node:path";
import type { Sample, Stage } from "./browser.js";
import { findImport, findItem, findTag, functionAt, lineIn, locateCode } from "./locate.js";
import { CLEAR_SHARE, FRAMEWORK, placeOf, profile, REACTIVITY, type HotFunction, type Profiled } from "./profile.js";
import { findRenderProblems, READS_LAYOUT, type Component } from "./renders.js";
import type { Overview } from "./runtime/fibers.js";
import type { Finding } from "./types.js";

const MIN_SHARE = 0.05;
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
  // Nobody goes after less than 5 ms in a metric that passes.
  const needed = Math.max(fails ? 1 : 5, relevantMs, measured.total * MIN_SHARE);
  const profiled = await profile(stage, work, prepare, needed / (measured.total - measured.layout));
  // Chrome does not count promise callbacks as script, and Vue renders in one.
  const script = Math.min(measured.total - measured.layout, Math.max(measured.script, profiled.ms));
  const cost = { ...measured, script };
  const ownShare = profiled.functions.reduce((sum, { share }) => sum + share, 0);
  await prepare(stage);
  await stage.run(() => void (window.__fps.commits = []));
  await work(stage);
  const { commits, types, self, page } = await stage.run((scene) => {
    const { commits, types, scenes, measured } = window.__fps;
    window.__fps.commits = null;
    return {
      commits: commits!,
      types: types.map((type) => ({ name: type.name, code: type.toString() })),
      // The scene of a story or sidecar may hand it new props each time.
      self: scenes[scene]?.view ? -1 : types.indexOf(measured!),
      page: window.__fps.longestList() as Overview,
    };
  }, stage.scene);
  const components = types.map(({ name, code }) => {
    const at = locateCode(stage, code);
    // Inside of forwardRef() it has no name but that of its variable.
    const [, variable] = (at && functionAt(stage, at).match(/^.*(?:const|let|var)\s+(\w+)/)) ?? [];
    const scriptShare = at && profiled.shares.get(placeOf(at));
    return { name: name.replace(/\$\d+$/, "") || variable || "", at, scriptShare };
  });

  const candidates = [
    ...findSlowFunctions(stage, profiled.functions, cost, name),
    ...findRenderProblems(stage, commits, components, cost, ownShare).filter(({ at }) => at),
  ];
  // New rules restyle every node, which is no fault of the nodes.
  if (page.nodes > LARGE_DOM && !candidates.some(({ id }) => id === "style-injection"))
    candidates.push(describeLargeDom(stage, cost, page, [components[page.type]!, components[self]!]));
  const causes = candidates.filter(({ ms }) => ms >= needed);
  const unexplained = (found = causes) => found.reduce((left, { ms }) => left - ms, cost.total);
  const isUnexplained = (found = causes) => fails && unexplained(found) > cost.total / 2;
  const own = components[self];
  if (name === "update" && own?.at && isUnexplained()) {
    const title = `${own.name} renders again although its props are the same`;
    const fix = `Wrap ${own.name} in memo(), which skips it as long as its parent passes the same props.`;
    const ms = cost.script * (1 - ownShare + (own.scriptShare ?? 0));
    if (ms >= cost.total / 4) causes.push({ id: "wasted-renders", ms, title, fix, at: own.at });
  }
  if (isUnexplained()) causes.push(...findLargestParts(stage, page, profiled, { ...cost, total: unexplained() }));
  const split = `${causes.length ? "All of" : "No single cause for"} ${name}: ${breakDown(cost)}`;
  return {
    causes: causes.map((candidate) => ({ ...candidate, metric: name })),
    ...(isUnexplained(causes.filter(({ id }) => id !== "large-dom")) && { rest: split }),
  };
}

function describeLargeDom({ bundle }: Stage, cost: Sample, page: Overview, owners: Component[]): Candidate {
  const { nodes, tag, count } = page;
  const [owner, measured] = owners;
  const isList = count > LONG_LIST;
  const items = `; ${owner?.name || "The component"} renders ${count.toLocaleString("en-US")} <${tag}> side by side`;
  const title = `${nodes.toLocaleString("en-US")} DOM nodes${isList ? items : ""}`;
  const fix = isList
    ? "Render only the rows in view (virtualize) or a page of them; find in page then only reaches those."
    : "Render only what is in view or open, and the rest when somebody gets there.";
  // Painting, and one layout: that much is the price of the nodes themselves.
  const ms = cost.total - cost.script - cost.layout + cost.layout / Math.max(1, cost.layouts);
  const item = isList ? findItem(bundle, tag, owner?.at) : undefined;
  const at = [item, owner, findMainPart(bundle, page), measured].find((part) => part?.at)?.at;
  return { id: "large-dom", ms, title, fix, at };
}

function breakDown({ total, script, layout }: Sample): string {
  const parts: [ms: number, what: string, next: string][] = [
    [script, "JavaScript", "Render less at once, and what is closed or out of view later."],
    [layout, "style and layout", "Show less at once, or put content-visibility: auto on what is below the fold."],
    [total - script - layout, "painting and the rest", "Look for costly drawing: canvas, blur, shadows, large images."],
  ];
  parts.sort(([a], [b]) => b - a);
  return `${parts.map(([ms, what]) => `${Math.round(ms)} ms ${what}`).join(", ")}. ${parts[0]![2]}`;
}

export function findSlowFunctions(stage: Stage, functions: HotFunction[], cost: Sample, metric: string): Candidate[] {
  const thrashes = cost.layouts > 10 && cost.layout > cost.total * 0.15;
  return functions.map((hot) => {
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
    if (fix === STYLE_ADVICE && share > 0.1) {
      const title = `${name} adds style rules each time, and each one makes the browser restyle the page`;
      return { id: "style-injection", ms: cost.layout + share * cost.script, title, fix, at };
    }
    return { id: "hot-function", ms, title: `${name} is slow${via ? `, mostly in ${via}` : ""}`, fix, at };
  });
}

/** The innermost component that is much of the page and that the project writes. */
function findMainPart(bundle: Stage["bundle"], { parts, size }: Overview) {
  return Object.entries(parts)
    .filter(([name, weight]) => weight >= size * CLEAR_SHARE && weight <= size && /^[A-Z]\w*$/.test(name))
    .sort(([, a], [, b]) => a - b)
    .map(([name, weight]) => ({ tag: `<${name}>`, share: weight / size, at: findTag(bundle, name) }))
    .find(({ at }) => at);
}

/** Where the time goes that no function of the project explains: packages, or else the component that is most of it. */
function findLargestParts({ bundle }: Stage, page: Overview, profiled: Profiled, cost: Sample): Candidate[] {
  const part = findMainPart(bundle, page);
  const isPackage = (name: string) => bundle.packages.has(name) && !path.isAbsolute(name) && !FRAMEWORK.test(name);
  // The function that calls it is the better place.
  const isKnown = (name: string) => profiled.functions.slice(0, 3).some(({ via }) => via === name);
  const found = [...profiled.packages]
    .map(([name, ms]) => ({ name, ms: ms * (cost.script / profiled.ms), ...findImport(bundle, name), ...part }))
    .filter(({ name, ms }) => ms >= cost.total / 4 && isPackage(name) && !isKnown(name));
  if (part && !found.length) found.push({ ...part, name: "", ms: cost.total * part.share });
  return found.flatMap(({ name, ms, at, names, tag = names?.join(", "), share = 0 }) => {
    const title = name
      ? `${name} and what it loads take the time, not your own code`
      : `${tag} is the largest part: ${Math.round(share * 100)} % of all components and elements`;
    const fix = `Render less of ${tag} at once, and what is closed or out of view later.`;
    return at ? [{ id: "hot-function", ms, title, fix, at }] : [];
  });
}

/** What makes this function slow, judging by its code, and the line where to change it. */
export function adviseOn(stage: Stage, hot: HotFunction, metric = "mount") {
  const { at, lines, via } = hot;
  const source = functionAt(stage, at);
  const isLibrary = stage.bundle.packages.has(via ?? "");
  // The time in a package says nothing about the code around the call, unless that asks for something costly.
  const known = PATTERNS.slice(0, isLibrary ? ASKS_PACKAGE : undefined).flatMap(([pattern, advise]) =>
    (pattern instanceof RegExp ? [...source.matchAll(pattern)] : pattern(source)).map((match) => {
      const first = lineIn(at, source, match.index!);
      const last = lineIn(at, source, match.index! + match[0].length).line;
      const time = lines.reduce((sum, [line, share]) => sum + (first.line <= line && line <= last ? share : 0), 0);
      return { at: first, time, fix: advise(match) };
    }),
  );
  const [[line, share] = [at.line, 0]] = lines;
  const isClear = share > CLEAR_SHARE;
  // A loop and the search inside of it share the time, and which of them is ahead changes from run to run.
  const best = known.find(({ time }) => !isClear || time > CLEAR_SHARE / 2);
  const call = isLibrary ? source.search(new RegExp(`\\b${via!.split("/").at(-1)}\\b`, "i")) : -1;
  const fix = best?.fix ?? fallbackAdvice(stage, hot, metric);
  return {
    isKnown: !!best,
    fix: stage.bundle.framework === "vue" ? fix.replace("useMemo", "computed") : fix,
    at: best?.at ?? (isClear ? { ...at, line } : call >= 0 ? lineIn(at, source, call) : at),
  };
}

function fallbackAdvice(stage: Stage, { name, at, hook, via }: HotFunction, metric: string): string {
  const it = /^An? /.test(name) ? "it" : name;
  if (functionAt(stage, at).includes(`requestAnimationFrame(${name})`))
    return "It runs for every frame: draw less each time, and only when something has changed.";
  if (via === REACTIVITY)
    return "Vue watches every field it reads here: hold large data in a shallowRef() and replace it as a whole to change it.";
  if (name.startsWith("The template"))
    return "Compute this once in a computed, for all rows of a list: the template runs again on every update.";
  if (hook === "effect") return "It holds up the page right after rendering: do only what the part in view needs.";
  if (hook === "setup")
    return "It runs before the component shows: move what is the same for every instance to a module of its own, and what can wait into onMounted.";
  if (hook === "watcher")
    return "It runs for every change it watches: watch only the field it needs, or use a computed.";
  if (hook === "callback" || (!hook && metric !== "mount" && metric !== "update"))
    return `Call ${it} once and keep the result, give it less to do, or move it to a worker.`;
  if (hook && metric === "update")
    return `Its ${hook} runs again although nothing changed: keep what it depends on the same between renders.`;
  if (stage.bundle.framework === "vue" && !hook)
    return `The template calls ${it} on every render: use a computed in its place, for a list one for all rows.`;
  if (hook) return `It is in a ${hook} already, so make it do less, or prepare the result where the data is loaded.`;
  if (!IS_COMPONENT.test(name))
    return `Call ${it} once: at the top level of the module if its input never changes, else in a useMemo.`;
  return stage.bundle.packages.has(via ?? "")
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
  return [...source.matchAll(loops)].flatMap(({ index, 0: loop, 1: keyword }) => {
    const [item] = source.slice(index + loop.length).split(/=>| of |;|\) *\{/) as [string];
    const start = /^(for|while)$/.test(keyword!) ? source.indexOf("{", index) + 1 : index + loop.length;
    return [...source.matchAll(searches)].filter((match) => {
      let depth = 1;
      const stays = (char: string) => (depth += "({".includes(char) ? 1 : ")}".includes(char) ? -1 : 0) > 0;
      // The list of a single item cannot be looked up in one Map for all of them.
      const isOfItem = item.includes((match[1] ?? match[3])!.split(".")[0]!);
      return match.index >= start && !isOfItem && [...source.slice(start, match.index)].every(stays);
    });
  });
}
