import ts = require("typescript");
import type { Sample, Stage } from "./browser.js";
import type { Candidate } from "./diagnose.js";
import type { Overview } from "./runtime/fibers.js";
import type { Commit, RenderRecord } from "./runtime/page.js";
import { findTags, functionAt, lineIn, locateCode } from "./locate.js";
import { captured } from "./project.js";
import { elementsOf, lineOf, loopsAround, runsAlways } from "./syntax.js";
import type { Location } from "./types.js";

export interface Component {
  name: string;
  at?: Location;
  scriptShare?: number;
}

/** With what React took itself, and the share of the elements that are not those from before. */
type Cost = Sample & { reactMs: number; rebuilt: number };

/** Goes with every memo(): it compares the props and not what is in them. */
export const IN_PLACE = "What it shows has to be replaced by a new object then, never changed in place.";
const ENDLESS_RENDERS = 50;
export const RUNS_ALWAYS =
  "It has no list of dependencies, so it runs after every render: give it one as its second argument, with all it reads.";
export const READS_LAYOUT =
  /[\w.]*\.(?:(?:offset|client|scroll)(?:Width|Height|Top|Left)\b|getBoundingClientRect\(\)|innerText)|getComputedStyle/g;
const CREATES_CONTEXT = /(?:const|let|var) (\w+)[^=\n]*= *(?:React\.)?createContext\b/g;
// None of this is there yet while the component renders for the first time.
const READS_PAGE = new RegExp(`\\.current\\b|querySelector|getElementById|${READS_LAYOUT.source}`);

/** What React did that it did not have to. Of the time functions belong to their components, the rest to nobody. */
export function findRenderProblems(stage: Stage, commits: Commit[], components: Component[], cost: Cost) {
  const weigh = (records: { weight: number }[]) => records.reduce((sum, { weight }) => sum + weight, 0);
  const all = commits.flatMap((commit) => commit.renders);
  const msPerWeight = cost.reactMs / Math.max(1, weigh(commits));
  // Together with the first render of each component, which has no record.
  const timesAll = commits[0]?.rerendered ? 1 : 1 + 1 / Math.max(1, commits.length - 1);
  const ownMs = (records: { type: number }[]) =>
    [...Map.groupBy(records, ({ type }) => type)].reduce((ms, [type, { length }]) => {
      const renders = all.filter((render) => render.type === type).length * timesAll;
      return ms + (cost.script * (components[type]?.scriptShare ?? 0) * length) / Math.max(length, renders);
    }, 0);
  const component = (type: number) => ({ ...components[type], name: components[type]?.name || "The component" });
  const byName = <T extends { type: number }>(records: T[]) => Map.groupBy(records, ({ type }) => component(type).name);
  const found: Candidate[] = [];

  const wasted = all.filter((render) => render.wasted);
  const alike = Map.groupBy(wasted, ({ type, wasted, parents, keys }) => `${type} ${wasted} ${parents[0]} ${keys}`);
  for (const renders of alike.values()) {
    const cause = describeWaste(stage, renders, component);
    const { type } = renders[0]!;
    const below = all.filter((render) => render.type === type || render.parents.includes(type));
    const part = renders.length / below.filter((render) => render.type === type).length;
    if (cause) found.push({ id: "wasted-renders", ms: weigh(renders) * msPerWeight + ownMs(below) * part, ...cause });
  }

  const remounted = commits.flatMap((commit) => commit.remounted);
  for (const [name, remounts] of byName(remounted)) {
    const rebuilds = remounts.length > 1 ? `all ${remounts.length} of them` : "it";
    const { at } = component(remounts[0]!.type);
    // One of a library, like styled(), is what the component around it makes there.
    const maker = component(remounts[0]!.parents[0]!).at;
    const source = !at && maker ? functionAt(stage, maker) : "";
    const styled = maker && /\bstyled[.(]/.test(source) && lineIn(maker, source, source.search(/\bstyled[.(]/));
    const title = `${styled ? "A styled component" : name} is defined while rendering, so every render rebuilds ${rebuilds} and loses their state`;
    const fix = `Move ${styled ? "this call" : name} to the top level of the file and pass it what it needs as props.`;
    // The browser takes the elements away and shows new ones, which all look the same.
    const browserMs = ((cost.total - cost.script) * cost.rebuilt * remounts.length) / remounted.length;
    const ms = weigh(remounts) * msPerWeight + browserMs + (at ? ownMs(remounts) : 0);
    found.push({ id: "remount", ms, title, fix, at: at ?? (styled || undefined) });
  }

  for (const [name, rekeyed] of byName(commits.flatMap((commit) => commit.rekeyed))) {
    const { parents } = rekeyed[0]!;
    const title = `${rekeyed.length}× ${name} is thrown away and rebuilt for data it already showed, because its key changes`;
    const { at } = lineOfProp(stage, parents.map(component), "key", (tag) => tag === name) ?? component(parents[0]!);
    found.push({ id: "remount", ms: weigh(rekeyed) * msPerWeight + ownMs(rekeyed), title, fix: STABLE_KEY, at });
  }

  const cascade = findCascade(stage, commits, component);
  if (!cascade) return found;
  const { later, ...cause } = cascade;
  // What only shows up in the second render has to be built once in any case.
  const rerendered = later.reduce((sum, { rerendered }) => sum + rerendered, 0) * msPerWeight;
  const extraLayouts = Math.min(later.length, Math.max(0, cost.layouts - 1)) / Math.max(1, cost.layouts);
  const again = rerendered + ownMs(later.flatMap(({ renders }) => renders)) + cost.layout * extraLayouts;
  found.push({ id: "cascade", ms: again, ...cause });
  return found;
}

export const STABLE_KEY = "Use a key that belongs to the item, like its id, and not its index.";
/** Keys that are new each time, so that all items are built anew. */
export function findNewKeys({ bundle: { files, sourceOf } }: Stage, ms: number): Candidate[] {
  const pattern =
    /\s(:key="[^"]*|key=\{([^{}]|\$\{[^}]*\})*(\$\{[^}]*)?)\b(Math\.random|Date\.now|randomUUID|nanoid|uuid\w*|uniqueId)\(/;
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
    if (!item || another || others > count / 2) return [];
    const [value, key] = [prop, "key"].map((name) => new RegExp(` :${name}="([^"]*)`).exec(item.text)?.[1]);
    const title = `${tag} re-renders ${count - others}× with nothing new to show: all get a new \`${prop}\``;
    const fix = `Pass each ${tag} only what it shows of it, like :active="${key} === ${value}": Vue renders every row whose props change.`;
    const at = lineIn(item.at, item.text, item.text.indexOf(` :${prop}=`));
    return [{ id: "wasted-renders", ms: script * (1 - others / count), title, fix, at }];
  });
  return [...found, ...findNewKeys(stage, rebuiltMs)];
}

function findCascade(stage: Stage, commits: Commit[], component: (type: number) => Component) {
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
  if (!cause) return;
  const { at, call, code } = cause;
  const times = later.length > ENDLESS_RENDERS ? "over and over without end" : `${later.length + 1}× instead of once`;
  const title = `${cause.setter} renders ${times}, because an effect calls ${call}`;
  const isFromOutside = /matchMedia|addEventListener|subscribe|(local|session)Storage|window\.|document\./.test(code);
  const isSetElsewhere = captured(stage.bundle.sourceOf(at.file), new RegExp(`\\b(${call})\\(`, "g")).length > 1;
  const isFlag = new RegExp(`\\b${call}\\((true|!0)\\)`).test(code) && !/addEventListener|subscribe/.test(code);
  let fix = isFromOutside
    ? "Read the first value where the state starts, useState(() => …), or if a server renders this too, all of it with useSyncExternalStore and a value for the server."
    : isSetElsewhere
      ? "Set the state where the value it follows changes, and if that is a prop while rendering: if (value !== last) { setLast(value); … }."
      : "Compute the value while rendering (in a useMemo if it is expensive) and drop this state; what else the effect does stays.";
  if (isFlag)
    fix = "Keep it, as server rendering and portals need that flag, and wrap what both renders show alike in memo().";
  if (READS_PAGE.test(code))
    fix = "It reads the page, so keep it, in useLayoutEffect to run before anything is painted, or do this in CSS.";
  return { later, title, fix: runsAlways(stage.bundle, at) ? `${RUNS_ALWAYS} Better yet: ${fix}` : fix, at };
}

function describeWaste(stage: Stage, renders: RenderRecord[], component: (type: number) => Component) {
  const render = renders[0]!;
  const { at, name: ownName } = component(render.type);
  const name = render.name || ownName;
  const title = `${name} re-renders ${renders.length}× with nothing new to show`;
  const parents = render.parents.map(component);
  if (render.wasted === "context") {
    const [provider] = parents;
    const { files, sourceOf } = stage.bundle;
    const made = files.flatMap((file) => captured(sourceOf(file), CREATES_CONTEXT));
    const isProvider = (tag: string) => /(Provider|Context)$/.test(tag) || made.includes(tag.split(".")[0]!);
    const passed = lineOfProp(stage, parents, "value", isProvider);
    const context = passed?.tag.replace(/\.Provider$/, "") ?? "its context";
    return {
      title: `${title}: ${context} gets a new value on every render`,
      fix: `Wrap the value that ${provider!.name} gives to ${context} in a useMemo that depends on all it reads, and functions in it in useCallback.`,
      at: passed?.at ?? provider!.at,
    };
  }
  // memo() cannot be put around a component of a package.
  if (!at && !render.isMemo) return;
  if (render.wasted === "parent")
    return { title, fix: `Wrap ${name} in memo(), which skips it as long as its props stay the same. ${IN_PLACE}`, at };
  const [prop] = render.keys.filter((key) => key !== "children");
  const passed = lineOfProp(stage, parents, prop!, (tag) => tag === name);
  const list = render.keys.map((key) => `\`${key}\``).join(", ");
  const isHandler = /^on[A-Z]/.test(prop!);
  // A hook cannot be called in there, and a handler that closes over state is a new one after each change of it.
  const keep =
    isHandler && passed && loopsAround(passed.one).length
      ? `Make one ${list} for all of them above the loop, in useCallback, and have ${name} call it with its own item`
      : `Keep ${list} the same between renders (a module constant, or useCallback or useMemo that depends on all it reads)`;
  const memo = render.isMemo ? `, so that the memo() around it works.` : ` and wrap ${name} in memo(). ${IN_PLACE}`;
  const state = isHandler ? " Set state from the old one, setX((old) => …), so that it does not depend on it." : "";
  return {
    title: `${title}: ${(passed?.by ?? parents[0])?.name ?? "its parent"} passes a new ${list} each time`,
    fix: `${keep}${memo}${state}`,
    at: passed?.at ?? at,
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
    if (passed) return { ...passed, at: { file: by.at!.file, line: lineOf(passed.one) } };
  }
}
