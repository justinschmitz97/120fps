import path from "node:path";
import ts = require("typescript");
import type { Sample, Stage } from "./browser.js";
import { attributesOf, findCode, findImport, findTags, functionAt, lineIn } from "./locate.js";
import { CLEAR_SHARE, FRAMEWORK, placeOf, profile, REACTIVITY, type HotFunction, type Profiled } from "./profile.js";
import { findRenderProblems, findRowProblems, IN_PLACE, READS_LAYOUT, RUNS_ALWAYS, type Component } from "./renders.js";
import type { Overview } from "./runtime/fibers.js";
import { declares, functionNode, lineOf, loopsAround, nodesIn, parse, runsAlways } from "./syntax.js";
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

/** What a cause has to cost to be listed: nobody goes after less than 5 ms in a metric that passes. */
export const limitOf = ({ cost, fails, relevantMs }: Omit<Subject, "prepare" | "work">) =>
  Math.max(fails ? 1 : 5, relevantMs, cost.total * MIN_SHARE);

export async function diagnose(stage: Stage, subject: Subject, strictness = 1) {
  const { name, cost: measured, fails, prepare, work } = subject;
  const needed = limitOf(subject) * strictness;
  const profiled = await profile(stage, work, prepare, needed / (measured.total - measured.layout));
  // Chrome does not count promise callbacks as script, and Vue renders in one.
  const script = Math.min(measured.total - measured.layout, Math.max(measured.script, profiled.ms));
  const cost = { ...measured, script };
  await prepare(stage);
  await stage.run(() => {
    window.__fps.commits = [];
    window.__fps.longestList();
    for (const element of document.querySelectorAll("#root *")) Reflect.set(element, "__fpsOld", true);
  });
  await work(stage);
  const { commits, types, self, page, rebuilt } = await stage.run((scene) => {
    const { commits, types, scenes, measured } = window.__fps;
    window.__fps.commits = null;
    const elements = [...document.querySelectorAll("#root *")];
    return {
      rebuilt: elements.filter((element) => !Reflect.has(element, "__fpsOld")).length / Math.max(1, elements.length),
      commits: commits!,
      types: types.map((type) => ({ name: type.name, code: type.toString() })),
      // The scene of a story or sidecar may hand it new props each time.
      self: scenes[scene]?.view ? -1 : types.indexOf(measured!),
      page: window.__fps.longestList(),
    };
  }, stage.scene);
  const components = types.map(({ name, code }) => {
    const { asset = "", line = 0, at: found } = findCode(stage, code, name) ?? {};
    const at = found?.external ? undefined : found;
    // Inside of forwardRef() it has no name but that of its variable.
    const [, variable] = (at && functionAt(stage, at).match(/^.*(?:const|let|var)\s+(\w+)/)) ?? [];
    // React calls the render() of a class, somewhere below its first line.
    const [before] = code.startsWith("class") ? code.split(/^\s*render\(/m) : [""];
    const scriptShare = profiled.shares.get(placeOf(asset, line + before!.split("\n").length - 1));
    return { name: name.replace(/\$\d+$/, "") || variable || "", at, scriptShare };
  });

  const reactMs = measured.script * profiled.rendering;
  const renders = commits.flatMap(({ renders }) => renders);
  // Whatever renders for nothing is slow for that reason, which is a cause of its own.
  const isWasted = ({ at }: HotFunction) =>
    renders.some(
      ({ type, wasted }) => wasted && String(Object.values(components[type]?.at ?? {})) === `${at.file},${at.line}`,
    );
  const functions = profiled.functions.filter((hot) => !isWasted(hot));
  const again = name === "mount" ? 0 : rebuilt;
  const candidates = [
    ...findSlowFunctions(stage, functions, cost, name),
    ...findRowProblems(stage, page, cost.script, cost.total * again),
    ...findRenderProblems(stage, commits, components, cost, reactMs, again).filter(({ at }) => at),
  ];
  // New rules restyle every node, which is no fault of the nodes.
  if (page.nodes > LARGE_DOM && !candidates.some(({ id }) => id === "style-injection")) {
    const building = name === "mount" ? (reactMs * page.weight) / page.size : 0;
    candidates.push(describeLargeDom(stage, cost, page, [components[page.type]!, components[self]!], building));
  }
  const causes = candidates.filter(({ ms }) => ms >= needed);
  const unexplained = (found = causes) => found.reduce((left, { ms }) => left - ms, cost.total);
  const isUnexplained = (found = causes) => fails && unexplained(found) > cost.total / 2;
  const own = components[self];
  // What the props do not change also runs without a render: frames, timers. And a memo() that holds has none.
  const isRendered = renders.some(({ type, isMemo }) => type === self && !isMemo);
  if (name === "update" && own?.at && isRendered && isUnexplained()) {
    const title = `${own.name} renders again although its props are the same`;
    const fix = `Wrap ${own.name} in memo(), which skips it as long as its parent passes the same props. ${IN_PLACE}`;
    const shares = [...new Set(renders.map(({ type }) => type))].map((type) => components[type]?.scriptShare ?? 0);
    const ms = reactMs + shares.reduce((sum, share) => sum + share, 0) * cost.script;
    if (ms >= cost.total / 4) causes.push({ id: "wasted-renders", ms, title, fix, at: own.at });
  }
  if (isUnexplained()) causes.push(...findLargestParts(stage, page, profiled, cost, unexplained()));
  const split = `${causes.length ? "All of" : "No single cause for"} ${name}: ${breakDown(cost)}`;
  return {
    causes: causes.map((candidate) => ({ ...candidate, metric: name })),
    ...(isUnexplained(causes.filter(({ id }) => id !== "large-dom")) && { rest: split }),
  };
}

function describeLargeDom({ bundle }: Stage, cost: Sample, page: Overview, owners: Component[], building: number) {
  const { nodes, tag, count } = page;
  const [owner, measured] = owners;
  const isList = count > LONG_LIST;
  const items = `; ${owner?.name || "The component"} renders ${count.toLocaleString("en-US")} <${tag}>`;
  const title = `${nodes.toLocaleString("en-US")} DOM nodes${isList ? items : ""}`;
  const fix = isList
    ? "Render only the rows in view (virtualize), a page of them, or for options the first matches of a search; find in page then only reaches those."
    : "Render only what is in view or open, and the rest when somebody gets there.";
  // Building them, painting, and one layout: that much is the price of the nodes themselves.
  const ms = building + cost.total - cost.script - cost.layout + cost.layout / Math.max(1, cost.layouts);
  // The code does not tell which of several is the long one.
  const found = isList ? findTags(bundle, tag, owner?.at).filter(({ isItem }) => isItem) : [];
  const props = page.props.split(",");
  const isLongOne = ({ text }: { text: string }) => attributesOf(text).every((name) => props.includes(name));
  const [item, another] = found.length > 1 ? found.filter(isLongOne) : found;
  const at = [another ? undefined : item, owner, findMainPart(bundle, page), findUse(bundle, page), measured].find(
    (part) => part?.at,
  )?.at;
  return { id: "large-dom" as const, ms, title, fix, at };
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
    const source = functionAt(stage, hot.at, name);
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
    const title = `${name} is slow${via ? `, mostly in ${via}` : ""}`;
    return { id: "hot-function", ms, title, fix, at, subject: `${hot.at.file}:${hot.at.line} ${name}` };
  });
}

/** Vue's own components only hold what others render. */
const IS_VISIBLE = /^(?!Teleport$|Suspense$|KeepAlive$|Transition)[A-Z]\w*$/;

/** The innermost component that is much of the page and that the project writes. */
function findMainPart(bundle: Stage["bundle"], { parts, size }: Overview) {
  return Object.entries(parts)
    .filter(([name]) => IS_VISIBLE.test(name))
    .filter(([, weight]) => weight >= size * CLEAR_SHARE && weight <= size)
    .sort(([, a], [, b]) => a - b)
    .map(([name, weight]) => ({ tag: name, share: weight / size, at: findTags(bundle, name)[0]?.at }))
    .find(({ at }) => at);
}

/** Which of these the page has the most of, or the outermost, and its line: in the measured file, or else in another one. */
function findUse(
  bundle: Stage["bundle"],
  { parts }: Overview,
  names = Object.keys(parts).filter((name) => IS_VISIBLE.test(name)),
) {
  const own = { ...bundle, files: bundle.files.slice(0, 1) };
  const find = (names: string[] = [], where = own) =>
    names
      .flatMap((name) => findTags(where, name).map(({ at }) => ({ name, at })))
      .sort((a, b) => (parts[b.name] ?? 0) - (parts[a.name] ?? 0) || a.at.line - b.at.line)[0];
  const use = find(names) ?? find(names, bundle);
  // A shared button is no place to render fewer of them.
  return (use && find(findImport(own, use.at.file)?.names)) ?? use;
}

const renderLess = ({ counts }: Overview, name: string) =>
  counts[name]! > 1
    ? `Render fewer than these ${counts[name]} <${name}> at once: only what is in view or open, and the rest when somebody gets there.`
    : `Render <${name}> only once it is in view or open, or give it less to show at once.`;

/** Where the time goes that no function of the project explains: packages, or else the component that is most of it. */
function findLargestParts(stage: Stage, page: Overview, profiled: Profiled, cost: Sample, left: number) {
  const { bundle } = stage;
  const isPackage = (name: string) => bundle.packages.has(name) && !path.isAbsolute(name) && !FRAMEWORK.test(name);
  // The function that calls it is the better place.
  const isKnown = (name: string) => profiled.functions.slice(0, 3).some(({ via }) => via === name);
  const found = [...profiled.packages]
    .map(([name, ms]) => ({ name, ms: ms * (cost.script / profiled.ms), ...findImport(bundle, name) }))
    .filter(({ name, ms }) => ms >= left / 4 && isPackage(name) && !isKnown(name))
    .flatMap(({ name, ms, at, names }): Candidate[] => {
      const title = `${name} and what it loads take the time, not your own code`;
      // Without an import it is a component that the build makes known everywhere.
      const use = findUse(bundle, page, names);
      const fix = use ? renderLess(page, use.name) : `Call ${names?.join(", ")} less often, or with less to work on.`;
      return use || at ? [{ id: "hot-function", ms, title, fix, at: use?.at ?? at, subject: name }] : [];
    });
  const { tag = "", share = 0, at } = findMainPart(bundle, page) ?? {};
  const title = `<${tag}> is the largest part: ${Math.round(share * 100)} % of all components and elements`;
  // What functions of the project or of packages take does not grow with the number of elements.
  const ms = share * (cost.script * profiled.rendering + cost.total - cost.script);
  if (found.length || !at || ms < left / 4) return found;
  return [{ id: "hot-function" as const, ms, title, fix: renderLess(page, tag), at }];
}

/** What makes this function slow, judging by its code, and the line where to change it. */
export function adviseOn(stage: Stage, hot: HotFunction, metric = "mount") {
  const { at, name, lines, calls, via = "", hook, hookAt } = hot;
  const source = functionAt(stage, at, name);
  if (hook === "effect" && hookAt && runsAlways(stage.bundle, hookAt) && source.search(ADDS_STYLES) < 0)
    return { isKnown: true, fix: RUNS_ALWAYS, at: hookAt };
  const isLibrary = stage.bundle.packages.has(via);
  const patterns = PATTERNS.flatMap(([pattern, advise]) =>
    [...source.matchAll(pattern)].map((match) => {
      const { line } = lineIn(at, source, match.index);
      // Chrome counts most of a call into its own code for the statement after it.
      const [, call = "", next = ""] = /^(.*?[;)]\n\s*)(\w[^\n]*)/s.exec(source.slice(match.index)) ?? [];
      const isFast = /clone|JSON/i.test(match[0]) || !/\b(for|while)\b|=>/.test(next);
      return { line, text: match[0], fix: advise(match), after: isFast ? line + call.split("\n").length - 1 : 0 };
    }),
  );
  // The time in a package says nothing about the code around the call, unless that asks for something costly.
  const known = isLibrary
    ? patterns.filter(({ text }) => text === "cloneDeep")
    : [...patterns, ...findListWork(stage, hot)];
  const timeOf = (one: { line: number; text: string; after?: number }) => {
    const inText = (line: number) => one.line <= line && line < one.line + one.text.split("\n").length;
    const inLines = lines.filter(([line]) => inText(line) || line === one.after);
    const inCalls = calls.filter(([call]) => (isLibrary ? call === via : one.text.split(/[^\w$]+/).includes(call)));
    return [...inLines, ...inCalls].reduce((sum, [, share]) => sum + share, 0);
  };
  // A loop and the search inside of it share the time, and which of them is ahead changes from run to run.
  // The time of new style rules is the browser's, wherever they get added.
  const best = known
    .filter((one) => one.fix === STYLE_ADVICE || timeOf(one) > CLEAR_SHARE / 2)
    .sort((a, b) => timeOf(b) - timeOf(a))[0];
  const [[slowest, share] = [at.line, 0]] = lines;
  const names = [...(findImport(stage.bundle, via)?.names ?? []), /\w*$/.exec(via)![0]].filter(Boolean);
  const call = names.length ? source.search(new RegExp(`\\b(${names.join("|")})\\b`)) : -1;
  const line = share > CLEAR_SHARE ? slowest : call >= 0 ? lineIn(at, source, call).line : at.line;
  const fix = best?.fix ?? fallbackAdvice(stage, hot, metric, source.split("\n")[line - at.line] ?? "");
  return {
    isKnown: !!best,
    fix: stage.bundle.framework === "vue" ? fix.replace(MEMO, "computed") : fix,
    at: { ...at, line: best?.line ?? line },
  };
}

function fallbackAdvice(stage: Stage, hot: HotFunction, metric: string, line: string): string {
  const { name, at, hook, via } = hot;
  const source = functionAt(stage, at, name);
  const it = /^An? /.test(name) ? "it" : name;
  if (source.includes(`requestAnimationFrame(${name})`))
    return "It runs for every frame: draw less each time, and only when something has changed.";
  if (/^\w+$/.test(name) && new RegExp(`\\.(sort|toSorted)\\(.*\\b${name}\\b`).test(stage.bundle.sourceOf(at.file)))
    return `It compares two items for a sort, so sort once: in a ${MEMO}, or where the data is loaded.`;
  if (hook === "deep watcher")
    return "Each change has it read everything below what it watches: watch only the part that changes, like () => state.open.length, or hold the large data in a shallowRef() and replace it as a whole.";
  if (via === REACTIVITY)
    return "Vue watches every field it reads here: hold large data in a shallowRef() and replace it as a whole to change it.";
  if (name.startsWith("The template"))
    return "Compute this once in a computed, for all rows of a list: the template runs again on every update.";
  if (hook === "effect") return "It holds up the page right after rendering: do only what the part in view needs.";
  if (hook === "setup")
    return "It runs before the component shows: move what is the same for every instance to a module of its own, and what can wait into onMounted.";
  if (hook === "watcher")
    return "It runs for every change it watches: watch only the field it needs, or use a computed if it only derives a value.";
  if (name.endsWith(".render"))
    return `Keep its last result with the input on the instance and do this again only for another input, or move it out of the class if it never changes.`;
  const isComponent = IS_COMPONENT.test(name) && !hook && stage.bundle.framework !== "vue";
  const isStep = metric !== "mount" && metric !== "update";
  const [, called] = /\b(use(?!Memo\b|Callback\b)[A-Z]\w*)\(/.exec(line) ?? [];
  if (isComponent && called)
    return `The time is in ${called}(), and a useMemo cannot hold a hook: have fewer ${name} on the page at once, or give it less to work on.`;
  const isStepCode = hook === "callback" || (!hook && !isComponent && isStep);
  if (!isComponent && (isStepCode || !hook) && !(GIVES_BACK.test(source) && !HAS_EFFECT.test(source)))
    return `${via ? `Give ${via.split(" ")[0]} less to do here` : "Do less on this line, or move the calculation to a worker"}: ${it} also changes something or waits for it, so it has to run each time.`;
  if (isStepCode)
    return `Call ${it} once for the same input and keep the result, give it less to do, or move it to a worker.`;
  if (hook && metric === "update")
    return `Its ${hook} runs again although nothing changed: keep what it depends on the same between renders.`;
  if (stage.bundle.framework === "vue" && !hook)
    return `The template calls ${it} on every render: use a computed in its place, for a list one for all rows.`;
  if (hook) return `It is in a ${hook} already, so make it do less, or prepare the result where the data is loaded.`;
  if (!isComponent)
    return `Call ${it} once: at the top level of the module if its input never changes, else in a ${MEMO}, for a list one for all rows.`;
  return stage.bundle.packages.has(via ?? "")
    ? `Have ${via} do this only when its input has changed, in a ${MEMO}, or for fewer rows at once.`
    : `Move the slow part of ${name} into a ${MEMO}, or out of the component if it never changes.${isStep ? " What this step itself changes is computed again all the same: prepare all that stays the same before." : ""}`;
}

const MEMO = "useMemo that depends on all it reads";
const ADDS_STYLES = /insertRule|createElement\(["']style/g;
const GIVES_BACK = /\breturn\s+[^;\s]|=>\s*[^\s{]/;
/** It waits, calls a hook, or changes something: sets state, writes to a field or calls something without taking its answer. */
const HAS_EFFECT =
  /\bawait\b|(?<!\.)\b(use|set)[A-Z]\w*\(|\w\.\w+ [-+*/]?= |^\s+(?!.*\.(push|forEach)\()[\w.?]+\(.*\);?$/m;
const IS_COMPONENT = /^(use)?[A-Z]\w*$/;
const STYLE_ADVICE =
  "Reuse one class per distinct style (cache it by its declarations), or use static CSS with variables for what changes.";

/** What slow functions usually contain, and the fix that goes with it. */
const PATTERNS: [RegExp, advise: (match: RegExpMatchArray) => string][] = [
  [
    /JSON\.parse\(\s*JSON\.stringify|structuredClone|cloneDeep/g,
    () =>
      "Copy only what is edited afterwards, like { ...row, price } at every level down to it, instead of a deep clone.",
  ],
  [
    // Without options localeCompare() is as fast as a Collator, with them it makes a new one each time.
    /new (Intl\.\w+)\(|\.(toLocale\w*String)\(|\.localeCompare\([^(),]+,[^(),]+,/g,
    ([, type, method]) =>
      `Create ${method ? `one Intl formatter that gives the same text as ${method}()` : type ? `the ${type}` : "one Intl.Collator to compare with"} at the top level of the module, one per locale and options, and reuse it.`,
  ],
  [ADDS_STYLES, () => STYLE_ADVICE],
];

/** Sorts, and searches in a list that is the same for all items of a loop. */
function findListWork({ bundle }: Stage, { at, name, hook }: HotFunction) {
  const scope = name.startsWith("The setup") ? parse(bundle, at.file) : functionNode(bundle, at, name);
  if (!scope) return [];
  return nodesIn(scope, ts.isCallExpression).flatMap((call) => {
    const [, list = "", method = ""] =
      /(\w[\w.]*)?\]?(?:\.slice\(\))?\s*\.(\w+)$/.exec(call.expression.getText()) ?? [];
    const loops = loopsAround(call);
    const [root = ""] = list.split(".");
    const isAlone = !loops.length;
    const isShared = !!list && !(isAlone ? hook || declares(scope, root) : loops.some((loop) => declares(loop, root)));
    const found = { line: lineOf(call), text: call.getText() };
    if (/^(sort|toSorted)$/.test(method)) {
      const kept = /useMemo|computed/.test(hook ?? "") ? "outside of the component, " : `in a ${MEMO}, or `;
      const fix = `Sort ${list || "it"} once: ${isShared && !isAlone ? "before the loop, " : ""}${kept}where the data is loaded.`;
      return [{ ...found, fix }];
    }
    const [question, , before, after] = EQUALS.exec(call.arguments[0]?.getText() ?? "") ?? [];
    const key = before ?? after;
    // A text has includes() and indexOf() as well.
    const [last] = /\w+(?=(\.value)?$)/.exec(list) ?? [];
    const isList = `\\b${last}\\b(\\??: [^,;)=]*\\[\\]| = (\\[|Array|.*\\.(map|filter|slice)\\()|\\.(value\\.)?(map|filter|forEach|push|some)\\()`;
    const canLookUp = /^(includes|indexOf)$/.test(method)
      ? new RegExp(isList).test(bundle.sourceOf(at.file))
      : /^(find|findIndex|filter|some)$/.test(method) && question;
    // One pass over a list is cheap: such a search is only slow when somebody asks for item after item.
    if (!isShared || !canLookUp || (isAlone && method === "filter")) return [];
    const by = key ? (method === "filter" ? ` with all of each ${key}` : ` by ${key}, keeping the first of each,`) : "";
    // What the function is given may be short and another one for each call.
    const isUnsure = isAlone ? `${name} runs for many items` : declares(scope, root) && `${list} is long`;
    const start = isUnsure ? `If ${isUnsure}, build` : "Build";
    const what = loops.some((loop) => loop.getText().includes(`${list}.push(`))
      ? `Keep a Map or Set${by} next to ${list}, filled along with it,`
      : `${start} a Map or Set from ${list}${by} once ${isAlone ? "for all of them" : "before the loop"}`;
    return [{ ...found, fix: `${what} and look up in it, instead of calling ${method}() for every item.` }];
  });
}

/** `(row) => row.id === id` or the other way round: only for equal values a Map does the same. */
const EQUALS =
  /^\(?(\w+)(?::[^)]*)?\)?\s*=>\s*(?:\1(?:\.([\w.]+))?\s*===\s*(?!\1\b)[\w.[\]]+|(?!\1\b)[\w.[\]]+\s*===\s*\1(?:\.([\w.]+))?)$/;
