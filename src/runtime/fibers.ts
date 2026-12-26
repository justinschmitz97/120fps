// What React does, read from its fibers through the hook it offers to its devtools. Runs right after page.ts, sent the same way.
import type { Commit, RenderRecord } from "./page.js";

type Fiber = Record<string, any>;
type Rebuilt = Commit["rekeyed"][number];

const fps = window.__fps;
let lastRoot: Fiber | undefined;
/** What React has removed since the last commit. */
let deleted: { type: Function; key: string | null; props: object }[] = [];

const flagsOf = (fiber: Fiber): number => fiber.flags ?? fiber.effectTag;

/** Function, class, forwardRef and simple memo components. */
function componentOf({ tag, type }: Fiber): Function | undefined {
  const component = [0, 1, 11, 15].includes(tag) && (type?.render ?? type);
  return typeof component === "function" ? component : undefined;
}

function nameOf(node: Fiber): string {
  if (typeof node.type === "string") return node.type;
  const { displayName, name, __name } = (componentOf(node) ?? node.type ?? {}) as Fiber;
  return String(node.type?.displayName ?? displayName ?? name ?? __name ?? "").replace(/\$\d+$/, "");
}

const typeIds = new Map<Function, number>();
function typeId(type: Function): number {
  if (!typeIds.has(type)) typeIds.set(type, fps.types.push(type) - 1);
  return typeIds.get(type)!;
}

/** Every fiber after those below it. */
function walk(look: (fiber: Fiber) => void, first = lastRoot?.current): void {
  for (let fiber = first; fiber; fiber = fiber.sibling) {
    walk(look, fiber.child);
    look(fiber);
  }
}

function childrenOf(node: Fiber): Fiber[] {
  const inner = node.component?.subTree ?? node.suspense?.activeBranch;
  if (inner) return [inner];
  const children: Fiber[] = Array.isArray(node.children) ? node.children : [];
  for (let child = node.child; child; child = child.sibling) children.push(child);
  return children;
}

const NO_LIST = { type: -1, tag: "", props: "", code: "", count: 0, weight: 0, isKeyless: false };

/** What the rows of a list in Vue were given and showed at the last look. */
const rows = new WeakMap<object, { props: Fiber; html?: string }>();

/** A prop that gave all these rows the same new value since then: how many have it, and how many show something else. */
function sharedProps(tag: string, children: Fiber[]) {
  const looks = children.flatMap(({ component, props, el }) => {
    const { props: before, html } = (component && rows.get(component)) ?? {};
    if (component) rows.set(component, { props: { ...props }, html: el.outerHTML });
    const isEmit = (key: string) => key.charAt(2).toLowerCase() + key.slice(3) in (component.emitsOptions ?? {});
    const isNew = (key: string) => !Object.is(before![key], props[key]) && !isEmit(key);
    return before ? [{ keys: Object.keys(props).filter(isNew).join(), props, isOther: html !== el.outerHTML }] : [];
  });
  const [{ keys: prop, props } = { keys: "", props: {} }] = looks;
  if (!prop || looks.some((look) => look.keys !== prop || look.props[prop] !== props[prop])) return [];
  return [{ tag, prop, count: looks.length, others: looks.filter(({ isOther }) => isOther).length }];
}

/** The longest list, all lists, and how much each component renders, in React and in Vue. */
function overview() {
  /** One for all that the same component renders of the same tag with the same props. */
  const lists: Record<string, typeof NO_LIST> = {};
  const parts: Record<string, number> = {};
  const counts: Record<string, number> = {};
  const shared: ReturnType<typeof sharedProps> = [];
  const visit = (node: Fiber, owner?: Function): number => {
    owner = componentOf(node) ?? owner;
    const children = childrenOf(node);
    const [tag = "", ...others] = new Set(children.map(nameOf));
    const isKeyless = !others.length && children.every(({ key }) => key === null);
    const weight = children.reduce((sum, child) => sum + visit(child, owner), 1);
    if (children.length >= 10) {
      const type = owner ? typeId(owner) : -1;
      const props = Object.keys(children[0]!.memoizedProps ?? children[0]!.props ?? {}).join();
      const list = (lists[`${type} ${tag} ${props} ${isKeyless}`] ??= { ...NO_LIST, type, tag, props, isKeyless });
      Object.assign(list, { code: String(owner), count: list.count + children.length, weight: list.weight + weight });
      shared.push(...sharedProps(tag, children));
    }
    parts[nameOf(node)] = (parts[nameOf(node)] ?? 0) + weight;
    counts[nameOf(node)] = (counts[nameOf(node)] ?? 0) + 1;
    return weight;
  };
  const root = lastRoot?.current ?? Reflect.get(document.getElementById("root")!, "_vnode");
  const size = root ? visit(root) : 0;
  // Rather the many items inside of a few heavy ones, but not what is written out, which has no key.
  const byWeight = Object.values(lists).sort((a, b) => b.weight - a.weight);
  const heavy = byWeight.filter(({ weight }) => weight >= byWeight[0]!.weight / 2).sort((a, b) => b.count - a.count);
  const longest = heavy.find(({ isKeyless }) => !isKeyless) ?? heavy[0] ?? NO_LIST;
  return { ...longest, lists: byWeight, shared, size, parts, counts, nodes: fps.domNodes() };
}
fps.longestList = overview;
export type Overview = ReturnType<typeof overview>;

/** An error boundary keeps errors to itself; React only tells the console. */
let logged: unknown;
const { error: logError } = console;
console.error = (...args) => {
  logged = args.find((arg) => arg instanceof Error) ?? logged;
  logError(...args);
};
fps.reportCaught = () =>
  walk((fiber) => {
    // React 18 moved it, and has these flags since then.
    const didCapture = "subtreeFlags" in fiber ? fiber.flags & 128 : flagsOf(fiber) & 64;
    if (fiber.tag !== 1 || !didCapture) return;
    const kept = Object.values(fiber.memoizedState ?? {}).find((value) => value instanceof Error);
    fps.report(kept ?? logged ?? "an error boundary caught an error");
  });

/** Functions with the same source count as the same: what they closed over shows in what they render, see `showsOther`. */
function looksSame(a: any, b: any, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || !a || !b) return false;
  if (typeof a === "function") return a.toString() === b.toString();
  if (typeof a !== "object" || depth > 4 || a.constructor !== b.constructor) return false;
  if (a instanceof Node) return false;
  if (a.$$typeof) return a.type === b.type && a.key === b.key && looksSame(a.props, b.props, depth + 1);
  if (a instanceof Date) return +a === +b;
  if (a instanceof Map || a instanceof Set) return a.size === b.size && looksSame([...a], [...b], depth);
  const keys = Object.keys(a);
  if (keys.length > 200 || keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => looksSame(a[key], b[key], depth + 1));
}

function hookStateChanged(prev: Fiber, next: Fiber): boolean {
  if (next.tag === 1) return prev.memoizedState !== next.memoizedState;
  let a = prev.memoizedState;
  let b = next.memoizedState;
  for (; a && b; a = a.next, b = b.next) if (b.queue && !Object.is(a.memoizedState, b.memoizedState)) return true;
  return false;
}

/** The component that renders the provider whose value changed. */
function providerOwner(fiber: Fiber, context: unknown): number {
  let provider = fiber.return;
  while (provider && !(provider.tag === 10 && (provider.type === context || provider.type._context === context)))
    provider = provider.return;
  let owner = provider?.return;
  while (owner && !componentOf(owner)) owner = owner.return;
  return owner ? typeId(componentOf(owner)!) : -1;
}

/** The component that provides a new value which looks like the old one; "value" when it does not. */
function contextChange(prev: Fiber, next: Fiber): number | "value" | undefined {
  let a = prev.dependencies?.firstContext;
  let b = next.dependencies?.firstContext;
  let provider: number | undefined;
  for (; a && b; a = a.next, b = b.next) {
    if (Object.is(a.memoizedValue, b.memoizedValue)) continue;
    if (!looksSame(a.memoizedValue, b.memoizedValue)) return "value";
    provider = providerOwner(next, a.context);
  }
  return provider;
}

function effectsOf(prev: Fiber): string[] {
  const HAS_RUN = 1;
  const effects: string[] = [];
  const last = prev.updateQueue?.lastEffect;
  for (let effect = last?.next; effect; effect = effect === last ? undefined : effect.next)
    if (effect.tag & HAS_RUN) effects.push(effect.create.toString());
  return effects;
}

function hasNewState(prev: Fiber, next: Fiber): boolean {
  // useDeferredValue and forceUpdate change no state, but leave a lane on the fiber.
  return hookStateChanged(prev, next) || (prev.lanes && contextChange(prev, next) === undefined);
}

/** Whether the page shows something else from here down although no state asked for it: rows that were changed in place. */
function showsOther(next: Fiber): boolean {
  const { alternate: prev, memoizedProps: props } = next;
  const isAsked = prev && componentOf(next) && (hasNewState(prev, next) || contextChange(prev, next) === "value");
  if (!prev || isAsked || (prev.child === next.child && prev.memoizedProps === props)) return false;
  // Elements in it follow below.
  const own = Object.keys(typeof next.type === "string" ? props : {}).filter(
    (key) => !props[key]?.$$typeof && !Array.isArray(props[key]),
  );
  if (own.some((key) => !looksSame(prev.memoizedProps[key], props[key]))) return true;
  if (next.tag === 6) return prev.memoizedProps !== props;
  const names = (fiber: Fiber) => childrenOf(fiber).map(nameOf).join();
  return names(prev) !== names(next) || childrenOf(next).some(showsOther);
}

/** Adds a render to the commit, with why it is wasted when only its own component is looked at. */
function addRender(commit: Commit, fiber: Fiber, type: Function, parents: number[], isInside: boolean): RenderRecord {
  const prev = fiber.alternate;
  const before = prev.memoizedProps ?? {};
  const after = fiber.memoizedProps ?? {};
  const keys = Object.keys({ ...before, ...after }).filter((key) => !Object.is(before[key], after[key]));
  const context = contextChange(prev, fiber);
  const render: RenderRecord = {
    type: typeId(type),
    name: nameOf(fiber),
    keys,
    parents,
    weight: 1,
    isMemo: fiber.tag === 15 || fiber.return?.tag === 14,
  };
  commit.renders.push(render);
  if (hasNewState(prev, fiber)) commit.setState.push({ type: render.type, effects: effectsOf(prev) });
  // New children say nothing about the wrapper itself: the parts inside report for themselves.
  else if (
    isInside &&
    String(keys) !== "children" &&
    context !== "value" &&
    keys.every((key) => looksSame(before[key], after[key])) &&
    !showsOther(fiber)
  )
    render.wasted = context !== undefined ? "context" : keys.length ? "identity" : "parent";
  if (render.wasted && typeof context === "number") render.parents = [context];
  return render;
}

const objectsIn = (props: object) =>
  Object.values(props).filter((value) => value && typeof value === "object" && !value.$$typeof);
const textsIn = (props: object) => JSON.stringify(Object.values(props).filter((value) => typeof value === "string"));

/** Adds components to the commit that were mounted anew although they were there: defined while rendering, or under a new key. */
function rebuildFinder(commit: Commit) {
  /** All that one library makes, like styled components, are alike and have no name. */
  const nameIn = (type: Function) => type.name || String(type);
  const removed = new Map(deleted.map(({ type }) => [nameIn(type), type]));
  const keys = new Set(deleted.map(({ key }) => key));
  const objects = new Set(deleted.flatMap(({ props }) => objectsIn(props)));
  const texts = new Set(deleted.map(({ props }) => textsIn(props)));
  const showedSameData = (props: object) => {
    const own = objectsIn(props);
    if (own.length) return own.every((value) => objects.has(value));
    return texts.size > 1 && textsIn(props) !== "[]" && texts.has(textsIn(props));
  };
  return ({ key, memoizedProps }: Fiber, type: Function, parents: number[]): Rebuilt | undefined => {
    const old = removed.get(nameIn(type));
    const rebuilt = { type: typeId(type), parents, weight: 1 };
    // After a change of state it may also be another component that one function made, like the next of several tabs.
    const own = parents.slice(0, parents.indexOf(fps.types.indexOf(fps.measured!)) + 1 || undefined);
    const isMadeHere =
      own.some((one) => String(fps.types[one]).includes(String(type))) ||
      !commit.setState.some((one) => own.includes(one.type));
    if (isMadeHere && old && old !== type && String(old) === String(type)) commit.remounted.push(rebuilt);
    else if (old === type && key && !keys.has(key) && showedSameData(memoizedProps)) commit.rekeyed.push(rebuilt);
    else return;
    return rebuilt;
  };
}

function record(root: Fiber): Commit {
  const lists = { renders: [], setState: [], remounted: [], rekeyed: [] };
  const commit: Commit = { ...lists, weight: 0, rerendered: 0, causesNext: false };
  const addRebuilt = rebuildFinder(commit);
  /** `isInside`: below the measured component; `wasted`: the topmost thing around it that was rendered for nothing. */
  const visit = (first: Fiber | null, parents: number[], isInside: boolean, wasted?: { weight: number }) => {
    for (let fiber = first; fiber; fiber = fiber.sibling) {
      const prev = fiber.alternate;
      const hasRendered = prev && flagsOf(fiber) & 1;
      // Fibers next to the changed ones are only cloned, which costs next to nothing.
      if (!prev || hasRendered || prev.memoizedProps !== fiber.memoizedProps) {
        commit.weight++;
        if (prev) commit.rerendered++;
        if (wasted) wasted.weight++;
      }
      const type = componentOf(fiber);
      let topmost = wasted;
      // Within a wasted render it is a cause of its own, which goes on when something else asks for the render.
      if (type && !prev && (!topmost || "isMemo" in topmost)) topmost = addRebuilt(fiber, type, parents) ?? topmost;
      if (type && hasRendered) {
        const render = addRender(commit, fiber, type, parents, isInside);
        // Below a wasted render everything is wasted, but a memo() that does not hold has a cause of its own.
        if (wasted && !(render.wasted === "identity" && render.isMemo)) render.wasted = undefined;
        else if (render.wasted) topmost = render;
      }
      if (prev && prev.child === fiber.child) continue;
      const owners = type ? [typeId(type), ...parents.slice(0, 9)] : parents;
      const isBelow = isInside || (!!type && (!fps.measured || type === fps.measured));
      visit(fiber.child, owners, isBelow, topmost);
    }
  };
  visit(root.current, [], false);
  return commit;
}

/** State set in an effect is due at once, unlike a transition or an answer from the server. */
function markCause(root: Fiber): void {
  const URGENT_LANES = 63;
  const commit = fps.commits?.at(-1);
  if (commit && root.pendingLanes & URGENT_LANES) commit.causesNext = true;
}

const hook = {
  supportsFiber: true,
  renderers: new Map(),
  checkDCE() {},
  inject: () => 1,
  onCommitFiberUnmount(_id: number, fiber: Fiber) {
    const type = fps.commits && componentOf(fiber);
    if (type) deleted.push({ type, key: fiber.key, props: fiber.memoizedProps ?? {} });
  },
  onCommitFiberRoot(_id: number, root: Fiber) {
    lastRoot = root;
    if (!fps.commits) return;
    fps.commits.push(record(root));
    deleted = [];
    markCause(root);
  },
  onPostCommitFiberRoot: (_id: number, root: Fiber) => markCause(root),
};
Object.assign(window, { __REACT_DEVTOOLS_GLOBAL_HOOK__: hook });
