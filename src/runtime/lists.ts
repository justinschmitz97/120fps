import { childrenOf, componentOf, nameOf, react, type Fiber } from "./fibers.js";
import { domNodes } from "./look.js";
import { typeId } from "./same.js";
import { closestTo, elementsIn } from "./shadow.js";
import { fps } from "./state.js";

const NO_LIST = { type: -1, tag: "", item: "", props: "", code: "", count: 0, weight: 0, isKeyless: false };

/** What the rows of a list in Vue were given and showed at the last look. */
const rows = new WeakMap<object, { props: Fiber; html: string }>();

/** A prop that gave all these rows the same new value since then: how many have it, and how many show something else. */
function sharedProps(tag: string, children: Fiber[]) {
  const looks = children.flatMap(({ component, props, el }) => {
    const before = component && rows.get(component);
    if (component) rows.set(component, { props: { ...props }, html: el.outerHTML });
    if (!before) return [];
    const isEmit = (key: string) => key.charAt(2).toLowerCase() + key.slice(3) in (component.emitsOptions ?? {});
    const isNew = (key: string) => !Object.is(before.props[key], props[key]) && !isEmit(key);
    return [{ keys: Object.keys(props).filter(isNew).join(), props, isOther: before.html !== el.outerHTML }];
  });
  const [{ keys: prop, props } = { keys: "", props: {} }] = looks;
  if (!prop || looks.some((look) => look.keys !== prop || look.props[prop] !== props[prop])) return [];
  return [{ tag, prop, count: looks.length, others: looks.filter(({ isOther }) => isOther).length }];
}

/** Wrappers of a library have no name, or one that says nothing. */
function nameWithin(node: Fiber): string {
  const [child] = childrenOf(node);
  const name = nameOf(node);
  return child && /^$|(Component|Element|Wrapper|Provider)$/.test(name) ? nameWithin(child) : name;
}

function elementsWithin(node: Fiber): Element[] {
  const own = [node.stateNode, node.el].find((it) => it instanceof Element);
  return own ? [own] : childrenOf(node).flatMap(elementsWithin);
}

/** Text is as much work as elements are, roughly one for each line. */
const LINE_LENGTH = 80;
const lengthOf = (elements: Iterable<Element>) =>
  [...elements].reduce((sum, { textContent }) => sum + (textContent?.length ?? 0), 0);

/** How much of all that the browser draws is in these elements, also next to HTML that no framework knows. */
function shareOfPage(elements: Element[]): number {
  const inside = elements.reduce((sum, one) => sum + elementsIn(one).length + 1, 0);
  const text = lengthOf([document.body]) - lengthOf(document.body.querySelectorAll("script, style"));
  const all = domNodes() + text / LINE_LENGTH;
  return Math.min(1, (inside + lengthOf(elements) / LINE_LENGTH) / Math.max(1, all));
}

/** The nodes around one, from the innermost on. */
type Path = { node: Fiber; up?: Path } | undefined;

/** The components among them, with what they were given and which of it is simply on. */
function* componentsAround(path: Path) {
  const toCamel = (key: string) => key.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
  for (let one = path; one; one = one.up) {
    const { type, memoizedProps, props } = one.node;
    if (!type || typeof type === "string" || typeof type === "symbol") continue;
    const given = Object.entries(memoizedProps ?? props ?? {});
    const on = given.filter(([, value]) => value === true || value === "");
    yield { name: nameOf(one.node), given: given.map(([key]) => toCamel(key)), on: on.map(([key]) => toCamel(key)) };
  }
}

/** The first one in the longest list, at the last look. */
export let listElement: Element | undefined;

/** The code that runs for each of these: of a component in React, of its setup and its render function in Vue. */
const codeOf = (node: Fiber) =>
  [componentOf(node), node.component?.render, node.type?.setup].flatMap((code) =>
    typeof code === "function" ? { name: String(code.name), code: String(code) } : [],
  );

/** The longest list, all lists, and how much each component renders, in React and in Vue. */
export function longestList() {
  /** One for all that the same component renders of the same tag with the same props. */
  const lists: Record<string, typeof NO_LIST> = {};
  const parts: Record<string, number> = {};
  const counts: Record<string, number> = {};
  const kinds = new Map<unknown, { first: Fiber; count: number }>();
  const found = new Map<object, { items: Fiber[]; path: Path }>();
  const shared: ReturnType<typeof sharedProps> = [];
  const visit = (node: Fiber, owner?: Function, up?: Path): number => {
    const path = { node, up };
    owner = componentOf(node) ?? owner;
    const children = childrenOf(node);
    const weight = children.reduce((sum, child) => sum + visit(child, owner, path), 1);
    if (children.length >= 10) {
      const [tag = "", ...others] = new Set(children.map(nameOf));
      const isKeyless = !others.length && children.every(({ key }) => key === null);
      const type = owner ? typeId(owner) : -1;
      const props = Object.keys(children[0]?.memoizedProps ?? children[0]?.props ?? {}).join();
      const list = (lists[`${type} ${tag} ${props} ${isKeyless}`] ??= { ...NO_LIST, type, tag, props, isKeyless });
      const count = list.count + children.length;
      Object.assign(list, {
        tag,
        item: nameWithin(children[0]!),
        code: String(owner),
        count,
        weight: list.weight + weight,
      });
      found.set(list, { items: (found.get(list)?.items ?? []).concat(children), path });
      shared.push(...sharedProps(tag, children));
    }
    const name = nameOf(node);
    parts[name] = (parts[name] ?? 0) + weight;
    counts[name] = (counts[name] ?? 0) + 1;
    const kind = kinds.get(node.type) ?? { first: node, count: 0 };
    kinds.set(node.type, { ...kind, count: kind.count + 1 });
    return weight;
  };
  const vnode = Reflect.get(document.getElementById("root") ?? {}, "_vnode");
  const root = react.root?.current ?? vnode ?? fps.adapter.tree?.();
  const size = root ? visit(root) : 0;
  // Rather the many items inside of a few heavy ones, but not what is written out, which has no key.
  const byWeight = Object.values(lists).sort((a, b) => b.weight - a.weight);
  const heavy = byWeight.filter(({ weight }) => weight >= (byWeight[0]?.weight ?? 0) / 2);
  heavy.sort((a, b) => b.count - a.count);
  const longest = heavy.find(({ isKeyless }) => !isKeyless) ?? heavy[0] ?? NO_LIST;
  const inEach = [...kinds.values()].filter(({ count }) => count >= longest.count);
  const { items, path } = found.get(longest) ?? { items: [], path: undefined };
  const elements = items.flatMap(elementsWithin);
  [listElement] = elements;
  return {
    ...longest,
    ...{ lists: byWeight, shared, size, parts, counts, nodes: domNodes() },
    // The options of a native select never count as visible.
    isClosed: (closestTo(listElement ?? null, "select") ?? listElement)?.checkVisibility() === false,
    share: shareOfPage(elements),
    around: [...componentsAround(path)],
    /** What runs for each item, as far as it is a function. */
    codes: longest.count ? inEach.flatMap(({ first }) => codeOf(first)) : [],
  };
}
export type Overview = ReturnType<typeof longestList>;
