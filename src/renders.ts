import ts = require("typescript");
import type { Stage } from "./browser.js";
import { captured } from "./files.js";
import { findTags, functionAt, lineIn, locateCode } from "./locate.js";
import type { Overview } from "./runtime/lists.js";
import type { Commit, Rebuilt, RenderRecord } from "./runtime/state.js";
import { elementsOf, lineOf, loopsAround, runsAlways } from "./syntax.js";
import type { Candidate, Location, Sample } from "./types.js";
import { ENDLESS_RENDERS, MOST } from "./limits.js";

export interface Component {
  name: string;
  at?: Location;
  /** Where its code starts in the output, which all that one function of a library makes have in common, and how much that takes. */
  place: string;
  scriptShare?: number;
}

/** With what React took itself, the share of the elements that are not those from before, all that is no script to Chrome, and what so many milliseconds of the recorded round take in a measured one. */
type Cost = Sample & { reactMs: number; rebuilt: number; restMs: number; msOf(recorded: number): number };

/** Goes with every memo(): it compares the props and not what is in them. */
export const IN_PLACE = "What it shows has to be replaced by a new object then, never changed in place.";
export const RUNS_ALWAYS =
  "It has no list of dependencies, so it runs after every render: give it one as its second argument, with all it reads.";
export const READS_LAYOUT =
  /[\w.]*\.(?:(?:offset|client|scroll)(?:Width|Height|Top|Left)\b|getBoundingClientRect\(\)|innerText)|getComputedStyle/g;
const CREATES_CONTEXT = /(?:const|let|var) (\w+)[^=\n]*= *(?:React\.)?createContext\b/g;
// None of this is there yet while the component renders for the first time.
const READS_PAGE = new RegExp(`\\.current\\b|querySelector|getElementById|${READS_LAYOUT.source}`);

const weigh = (records: { weight: number }[]) => records.reduce((sum, { weight }) => sum + weight, 0);

export function findRenderProblems(stage: Stage, commits: Commit[], components: Component[], cost: Cost): Candidate[] {
  const all = commits.flatMap((commit) => commit.renders);
  const msPerWeight = cost.reactMs / Math.max(1, weigh(commits));
  // Together with the first render of each component, which has no record.
  const timesAll = commits[0]?.rerendered ? 1 : 1 + 1 / Math.max(1, commits.length - 1);
  const placeOf = ({ type }: { type: number }) => components[type]?.place;
  const context: Context = {
    stage,
    commits,
    cost,
    component: (type = -1) => ({ place: "", ...components[type], name: components[type]?.name || "The component" }),
    ownMs: (records) =>
      [...Map.groupBy(records, placeOf)].reduce((ms, [place, { length, 0: first }]) => {
        const renders = all.filter((render) => placeOf(render) === place).length * timesAll;
        const share = components[first?.type ?? -1]?.scriptShare ?? 0;
        return ms + (cost.script * share * length) / Math.max(length, renders);
      }, 0),
    reactMs: (records) => weigh(records) * msPerWeight,
  };
  return [...findWaste(context, all), ...findRemounts(context), ...findRekeyed(context), ...findCascade(context)];
}

interface Context {
  stage: Stage;
  commits: Commit[];
  cost: Cost;
  component(type?: number): Component;
  /** The time that functions of these components take, and that React takes for them. */
  ownMs(records: { type: number }[]): number;
  reactMs(records: { weight: number }[]): number;
}

function findWaste(context: Context, all: RenderRecord[]): Candidate[] {
  const alike = Map.groupBy(
    all.filter((render) => render.wasted),
    ({ type, wasted, parents, keys }) => `${type} ${wasted} ${parents[0]} ${keys}`,
  );
  return [...alike.values()].flatMap((renders) => {
    const [render] = renders;
    const cause = render && describeWaste(context, render, renders.length);
    if (!cause) return [];
    const isSame = ({ type }: RenderRecord) => type === render.type;
    const below = all.filter((other) => isSame(other) || other.parents.includes(render.type));
    const ms = context.reactMs(renders) + (context.ownMs(below) * renders.length) / below.filter(isSame).length;
    return [{ id: "wasted-renders", ms, ...cause }];
  });
}

const byName = ({ component }: Context, records: Rebuilt[]) =>
  [...Map.groupBy(records, ({ type }) => component(type).name)].map(([name, group]) => ({ name, group, ...group[0] }));

/** The browser takes the elements away and shows new ones, which all look the same. Those in another place it would have to draw there anyway. */
function browserMs({ commits, cost }: Context, records: Rebuilt[]): number {
  const all = commits.reduce((sum, { remounted, rekeyed }) => sum + remounted.length + rekeyed.length, 0);
  return (cost.restMs * cost.rebuilt * records.filter(({ isMoved }) => !isMoved).length) / all;
}

function findRemounts(context: Context): Candidate[] {
  const { stage, component, ownMs, reactMs } = context;
  const remounted = context.commits.flatMap((commit) => commit.remounted);
  return byName(context, remounted).map(({ name, group, type, parents = [] }) => {
    const rebuilds = group.length > 1 ? `all ${group.length} of them` : "it";
    const { at } = component(type);
    // One of a library, like styled(), is what the component around it makes there.
    const maker = component(parents[0]).at;
    const source = !at && maker ? functionAt(stage, maker) : "";
    const styled = maker && /\bstyled[.(]/.test(source) && lineIn(maker, source, source.search(/\bstyled[.(]/));
    const title = `${styled ? "A styled component" : name} is defined while rendering, so every render rebuilds ${rebuilds} and loses their state`;
    const fix = `Move ${styled ? "this call" : name} to the top level of the file and pass it what it needs as props.`;
    const ms = reactMs(group) + browserMs(context, group) + (at ? ownMs(group) : 0);
    return { id: "remount", ms, title, fix, at: at ?? (styled || undefined) };
  });
}

function findRekeyed(context: Context): Candidate[] {
  const { stage, component, ownMs, reactMs } = context;
  const rekeyed = context.commits.flatMap((commit) => commit.rekeyed);
  return byName(context, rekeyed).map(({ name, group, parents = [] }) => {
    const title = `${group.length}× ${name} is thrown away and rebuilt for data it already showed, because its key changes`;
    const place = lineOfProp(stage, parents.map(component), "key", (tag) => tag === name) ?? component(parents[0]);
    const ms = reactMs(group) + browserMs(context, group) + ownMs(group);
    return { id: "remount", ms, title, fix: STABLE_KEY, at: place.at };
  });
}

export const STABLE_KEY = "Use a key that belongs to the item, like its id, and not its index.";
/** Keys that are new each time, so that all items are built anew. */
export function findNewKeys({ bundle: { files, sourceOf } }: Stage, ms: number): Candidate[] {
  // Not where it only stands in for a missing id, after `??` or `||`.
  const pattern =
    /\s(:key="[^"]*|key=\{(`[^`]*\$\{)?[\w.(]*)\b(Math\.random|Date\.now|randomUUID|nanoid|uuid\w*|uniqueId)\(/;
  const title = "Every render rebuilds all items, because their keys are new each time";
  return files.flatMap((file): Candidate[] => {
    const index = sourceOf(file).search(pattern);
    const at = lineIn({ file, line: 1 }, sourceOf(file), index + 1);
    return index < 0 ? [] : [{ id: "remount", ms, title, fix: STABLE_KEY, at }];
  });
}

/** What makes Vue render or build all rows of a list although only some of them show something else. */
export function findRowProblems(stage: Stage, { shared }: Overview, script: number, rebuiltMs: number): Candidate[] {
  const found = shared.flatMap(({ tag, prop, count, others }): Candidate[] => {
    const isPassed = ({ isItem, text }: { isItem: boolean; text: string }) => isItem && text.includes(` :${prop}=`);
    const [item, another] = findTags(stage.bundle, tag).filter(isPassed);
    if (!item || another || others > count * MOST) return [];
    const [value, key] = [prop, "key"].map((name) => new RegExp(` :${name}="([^"]*)`).exec(item.text)?.[1]);
    const title = `${tag} re-renders ${count - others}× with nothing new to show: all get a new \`${prop}\``;
    const fix = `Pass each ${tag} only what it shows of it, like :active="${key} === ${value}": Vue renders every row whose props change.`;
    const at = lineIn(item.at, item.text, item.text.indexOf(` :${prop}=`));
    return [{ id: "wasted-renders", ms: script * (1 - others / count), title, fix, at }];
  });
  return [...found, ...findNewKeys(stage, rebuiltMs)];
}

function findCascade({ stage, commits, component, cost }: Context): Candidate[] {
  const causeOf = ({ setState }: Commit) =>
    setState.flatMap(({ type, effects }) =>
      effects.flatMap((code) => {
        const [, call] = code.match(/(?<![.\w])(set(?!Timeout|Interval)[A-Z]\w*|dispatch)\(/) ?? [];
        const at = call && locateCode(stage, code);
        return at ? [{ call, at, code, setter: component(type).name }] : [];
      }),
    )[0];
  // Without an effect of the project it is a library that sets state, and nothing to fix here.
  const later = commits.filter((commit, index) => commits[index - 1]?.causesNext && causeOf(commit));
  const cause = later[0] && causeOf(later[0]);
  if (!cause) return [];
  const { at, call, code, setter } = cause;
  const times = later.length > ENDLESS_RENDERS ? "over and over without end" : `${later.length + 1}× instead of once`;
  const title = `${setter} renders ${times}, because an effect calls ${call}`;
  const fix = adviseEffect(code, call, stage.bundle.sourceOf(at.file));
  const extraLayouts = Math.min(later.length, Math.max(0, cost.layouts - 1)) / Math.max(1, cost.layouts);
  // Each of them is drawn, too.
  const ms = cost.msOf(later.reduce((sum, { ms }) => sum + ms, 0)) + (cost.total - cost.script) * extraLayouts;
  const better = runsAlways(stage.bundle, at) ? `${RUNS_ALWAYS} Better yet: ${fix}` : fix;
  return [{ id: "cascade", ms, title, fix: better, at }];
}

function adviseEffect(code: string, call: string, source: string): string {
  if (READS_PAGE.test(code))
    return "It reads the page, so keep it, in useLayoutEffect to run before anything is painted, or do this in CSS.";
  if (new RegExp(`\\b${call}\\((true|!0)\\)`).test(code) && !/addEventListener|subscribe/.test(code))
    return "Keep it, as server rendering and portals need that flag, and wrap what both renders show alike in memo().";
  if (/matchMedia|addEventListener|subscribe|(local|session)Storage|window\.|document\./.test(code))
    return "Read the first value where the state starts, useState(() => …), or if a server renders this too, all of it with useSyncExternalStore and a value for the server.";
  const isSetElsewhere = captured(source, new RegExp(`\\b(${call})\\(`, "g")).length > 1;
  return isSetElsewhere
    ? "Set the state where the value it follows changes, and if that is a prop while rendering: if (value !== last) { setLast(value); … }."
    : "Compute the value while rendering (in a useMemo if it is expensive) and drop this state; what else the effect does stays.";
}

const listOf = (keys: string[]) => keys.map((key) => `\`${key}\``).join(", ");

function describeWaste({ stage, component }: Context, render: RenderRecord, times: number) {
  const { at, name: ownName } = component(render.type);
  const name = render.name || ownName;
  const title = `${name} re-renders ${times}× with nothing new to show`;
  const around = render.parents.map(component);
  if (render.wasted === "context") return describeContext(stage, around, title);
  const own = stage.bundle.framework.adviseWaste?.(stage, name, render.keys, around);
  if (own)
    return { title: `${title}: ${own.by} passes a new ${listOf(render.keys)} each time`, fix: own.fix, at: own.at };
  // memo() cannot be put around a component of a package.
  if (!at && !render.isMemo) return;
  if (render.wasted === "parent") return { title, fix: stage.bundle.framework.words.skip?.(name) ?? "", at };
  const [prop = ""] = render.keys.filter((key) => key !== "children");
  const passed = lineOfProp(stage, around, prop, (tag) => tag === name);
  const list = listOf(render.keys);
  const isHandler = /^on[A-Z]/.test(prop);
  // A hook cannot be called in there, and a handler that closes over state is a new one after each change of it.
  const keep =
    isHandler && passed && loopsAround(passed.one).length
      ? `Make one ${list} for all of them above the loop, in useCallback, and have ${name} call it with its own item`
      : `Keep ${list} the same between renders (a module constant, or useCallback or useMemo that depends on all it reads)`;
  const memo = render.isMemo ? `, so that the memo() around it works.` : ` and wrap ${name} in memo(). ${IN_PLACE}`;
  const state = isHandler ? " Set state from the old one, setX((old) => …), so that it does not depend on it." : "";
  return {
    title: `${title}: ${(passed?.by ?? around[0])?.name ?? "its parent"} passes a new ${list} each time`,
    fix: `${keep}${memo}${state}`,
    at: passed?.at ?? at,
  };
}

function describeContext(stage: Stage, parents: Component[], title: string) {
  const [provider] = parents;
  const { files, sourceOf } = stage.bundle;
  const made = files.flatMap((file) => captured(sourceOf(file), CREATES_CONTEXT));
  const isProvider = (tag: string) => /(Provider|Context)$/.test(tag) || made.includes(tag.replace(/\..*/, ""));
  const passed = lineOfProp(stage, parents, "value", isProvider);
  const context = passed?.tag.replace(/\.Provider$/, "") ?? "its context";
  return {
    title: `${title}: ${context} gets a new value on every render`,
    fix: `Wrap the value that ${provider?.name} gives to ${context} in a useMemo that depends on all it reads, and functions in it in useCallback.`,
    at: passed?.at ?? provider?.at,
  };
}

/** Where the nearest of the components around it writes `prop` on such a tag; one that is made on the spot comes first. */
function lineOfProp({ bundle }: Stage, parents: Component[], prop: string, isTag: (tag: string) => boolean) {
  for (const by of parents) {
    const found = (by.at ? elementsOf(bundle, by.at, isTag) : []).flatMap(({ tagName, attributes }) =>
      attributes.properties.flatMap((one) =>
        ts.isJsxAttribute(one) && one.name.getText() === prop ? [{ by, tag: tagName.getText(), one }] : [],
      ),
    );
    const passed = found.find(({ one }) => !/=\{[\w.]+\}$/.test(one.getText())) ?? found[0];
    if (passed && by.at) return { ...passed, at: { file: by.at.file, line: lineOf(passed.one) } };
  }
}
