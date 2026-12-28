import ts = require("typescript");
import type { Stage } from "./browser.js";
import { CLEAR_SHARE } from "./limits.js";
import { findImport, functionAt, lineIn } from "./locate.js";
import type { HotFunction } from "./profile.js";
import { RUNS_ALWAYS } from "./renders.js";
import { declares, functionNode, lineOf, loopsAround, nodesIn, parse, runsAlways } from "./syntax.js";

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
      const [, made = ""] = /(\w+) = [^\n]*$/.exec(source.slice(0, match.index)) ?? [];
      // Of a statement that calls something else nobody knows which of the two took the time.
      const isAboutIt = !next.includes("(") || (made && new RegExp(`\\b${made}\\b`).test(next));
      const isFast = /clone|JSON/i.test(match[0]) || (isAboutIt && !/\b(for|while)\b|=>/.test(next));
      return { line, text: match[0], fix: advise(match), after: isFast ? line + call.split("\n").length - 1 : 0 };
    }),
  );
  // The time in a package says nothing about the code around the call, unless that asks for something costly.
  const known = isLibrary
    ? patterns.filter(({ text }) => text === "cloneDeep")
    : [...patterns, ...findListWork(stage, hot)];
  const timeOf = (one: { line: number; text: string; after?: number; loop?: number }) => {
    const inText = (line: number) => one.line <= line && line < one.line + one.text.split("\n").length;
    const inLines = lines.filter(([line]) => inText(line) || line === one.after || line === one.loop);
    const inCalls = calls.filter(([call]) => (isLibrary ? call === via : one.text.split(/[^\w$]+/).includes(call)));
    return [...inLines, ...inCalls].reduce((sum, [, share]) => sum + share, 0);
  };
  // A loop and the search inside of it share the time, and which of them is ahead changes from run to run.
  // The time of new style rules is the browser's, wherever they get added.
  const best = known
    .filter((one) => one.fix === STYLE_ADVICE || timeOf(one) > CLEAR_SHARE / 2)
    .sort((a, b) => timeOf(b) - timeOf(a))[0];
  const [[slowest, share] = [at.line, 0]] = lines;
  const names = [...(findImport(stage.bundle, via)?.names ?? []), ...(/\w+$/.exec(via) ?? [])].filter(Boolean);
  const call = names.length ? source.search(new RegExp(`\\b(${names.join("|")})\\b`)) : -1;
  const line = share > CLEAR_SHARE ? slowest : call >= 0 ? lineIn(at, source, call).line : at.line;
  const fix = best?.fix ?? fallbackAdvice(stage, hot, metric, source, source.split("\n")[line - at.line] ?? "");
  return {
    isKnown: !!best,
    fix: fix.replace(MEMO, () => stage.bundle.framework.words.memo),
    at: { ...at, line: best?.line ?? line },
  };
}

/** What `hook` holds up, in Vue and React, when nothing in its code stands out. */
const BY_HOOK: Record<string, string> = {
  "deep watcher":
    "Each change has it read everything below what it watches: watch only the part that changes, like () => state.open.length, or hold the large data in a shallowRef() and replace it as a whole.",
  effect: "It holds up the page right after rendering: do only what the part in view needs.",
  setup:
    "It runs before the component shows: move what is the same for every instance to a module of its own, and what can wait into onMounted.",
  watcher:
    "It runs for every change it watches: watch only the field it needs, or use a computed if it only derives a value.",
};

function fallbackAdvice(stage: Stage, hot: HotFunction, metric: string, source: string, line: string): string {
  const { name, at, hook = "" } = hot;
  if (source.includes(`requestAnimationFrame(${name})`))
    return "It runs for every frame: draw less each time, and only when something has changed.";
  if (/^\w+$/.test(name) && new RegExp(`\\.(sort|toSorted)\\(.*\\b${name}\\b`).test(stage.bundle.sourceOf(at.file)))
    return `It compares two items for a sort, so sort once: in a ${MEMO}, or where the data is loaded.`;
  const own = stage.bundle.framework.advise?.(stage, hot, metric, line);
  if (own) return own;
  if (BY_HOOK[hook]) return BY_HOOK[hook];
  if (name.endsWith(".render"))
    return `Keep its last result with the input on the instance and do this again only for another input, or move it out of the class if it never changes.`;
  return adviseFunction(stage, hot, metric, source);
}

export const isStep = (metric: string) => metric !== "mount" && metric !== "update";

function adviseFunction(stage: Stage, { name, hook, via }: HotFunction, metric: string, source: string): string {
  const it = /^An? /.test(name) ? "it" : name;
  const isStepCode = hook === "callback" || (!hook && isStep(metric));
  if ((isStepCode || !hook) && !(GIVES_BACK.test(source) && !HAS_EFFECT.test(source)))
    return `${via ? `Give ${via.split(" ")[0]} less to do here` : "Do less on this line, or move the calculation to a worker"}: ${it} also changes something or waits for it, so it has to run each time.`;
  if (isStepCode)
    return `Call ${it} once for the same input and keep the result, give it less to do, or move it to a worker.`;
  if (hook && metric === "update" && !stage.bundle.framework.words.update)
    return `Its ${hook} runs again although nothing changed: keep what it depends on the same between renders.`;
  if (hook) return `It is in a ${hook} already, so make it do less, or prepare the result where the data is loaded.`;
  return stage.bundle.framework.words.once(it);
}

/** Stands for the words of the framework. */
const MEMO = "{memo}";
/** Also writing the whole text of a sheet: `textContent = ".box { color: red }"`. */
const ADDS_STYLES =
  /insertRule|createElement\(["']style|\.append(?:Child)?\((?<=createElement\(["']style[^]*)|\.(?:textContent|innerHTML) = [`"'][^\n]*\{[^\n]*:/g;
const GIVES_BACK = /\breturn\s+[^;\s]|=>\s*[^\s{]/;

/** It waits, calls a hook, or changes something that it has not made itself: sets state, writes to a field or calls something without taking its answer. */
const HAS_EFFECT =
  /\bawait\b|(?<!\.)\b(?:use|set)[A-Z]\w*\(|\b(\w+)\b(?<!\b(?:const|let|var) \1\b[^=;]*= *(?:new |[[{]|.*\b(?:map|filter|slice|from)\()[^]*|\breduce(?:<.*>)?\(\(\1\b[^]*)(?:(?:\.\w+)+ [-+*/]?= |(?<=^\s+\w+)(?!.*\.(?:push|forEach)\()[\w.?]*\(.*\);?$)/m;

export const STYLE_ADVICE =
  "Reuse one class per distinct style (cache it by its declarations), or use static CSS with variables for what changes.";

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

function findListWork({ bundle }: Stage, { at, name, hook = "" }: HotFunction) {
  const scope = name.startsWith("The setup") ? parse(bundle, at.file) : functionNode(bundle, at, name);
  if (!scope) return [];
  return nodesIn(scope, ts.isCallExpression).flatMap((call) => {
    const [, list = "", method = ""] =
      /(\w[\w.]*)?\]?(?:\.slice\(\))?\s*\.(\w+)$/.exec(call.expression.getText()) ?? [];
    const loops = loopsAround(call);
    const [root = ""] = list.split(".");
    const isShared =
      !!list && !(loops.length ? loops.some((loop) => declares(loop, root)) : hook || declares(scope, root));
    const isSort = /^(sort|toSorted)$/.test(method);
    if (!isSort && !(isShared && canLookUp(call, list, method, loops.length > 0, bundle.sourceOf(at.file)))) return [];
    const fix = isSort
      ? `Sort ${list || "it"} once: ${isShared && loops.length ? "before the loop, " : ""}${/memo|computed|derived/i.test(hook) ? "outside of the component, " : `in a ${MEMO}, or `}where the data is loaded.`
      : adviseLookUp(call, list, method, loops, name, declares(scope, root));
    // Going through the items costs next to nothing, so what Chrome counts there belongs to what is called for each.
    return [{ line: lineOf(call), text: call.getText(), fix, loop: loops[0] && lineOf(loops[0]) }];
  });
}

/** `(row) => row.id === id` or the other way round: only for equal values a Map does the same. */
const EQUALS =
  /^\(?(\w+)(?::[^)]*)?\)?\s*=>\s*(?:\1(?:\.([\w.]+))?\s*===\s*(?!\1\b)[\w.[\]]+|(?!\1\b)[\w.[\]]+\s*===\s*\1(?:\.([\w.]+))?)$/;

const comparisonIn = (call: ts.CallExpression) => EQUALS.exec(call.arguments[0]?.getText() ?? "");

function canLookUp(call: ts.CallExpression, list: string, method: string, isInLoop: boolean, source: string): boolean {
  // A text has includes() and indexOf() as well.
  const [last] = /\w+(?=(\.value)?$)/.exec(list) ?? [];
  const isList = `\\b${last}\\b(\\??: [^,;)=]*\\[\\]| = (\\[|Array|.*\\.(map|filter|slice)\\()|\\.(value\\.)?(map|filter|forEach|push|some)\\()`;
  if (/^(includes|indexOf)$/.test(method)) return new RegExp(isList).test(source);
  // One pass over a list is cheap: such a search is only slow when somebody asks for item after item.
  return /^(find|findIndex|filter|some)$/.test(method) && !!comparisonIn(call) && (isInLoop || method !== "filter");
}

function adviseLookUp(
  call: ts.CallExpression,
  list: string,
  method: string,
  loops: ts.Node[],
  name: string,
  isGiven: boolean,
): string {
  const [, , before, key = before] = comparisonIn(call) ?? [];
  const by = key ? (method === "filter" ? ` with all of each ${key}` : ` by ${key}, keeping the first of each,`) : "";
  const instead = `and look up in it, instead of calling ${method}() for every item.`;
  if (loops.some((loop) => loop.getText().includes(`${list}.push(`)))
    return `Keep a Map or Set${by} next to ${list}, filled along with it, ${instead}`;
  // What the function is given may be short and another one for each call.
  const doubt = loops.length ? isGiven && `${list} is long` : `${name} runs for many items`;
  const when = loops.length ? "before the loop" : "for all of them";
  return `${doubt ? `If ${doubt}, build` : "Build"} a Map or Set from ${list}${by} once ${when} ${instead}`;
}
