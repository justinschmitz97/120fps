import { now } from "./clock.js";
import { childrenOf, componentOf, flagsOf, nameOf, react, type Fiber } from "./fibers.js";
import { listElement, longestList, type Overview } from "./lists.js";
import { looksSame, typeId } from "./same.js";
import { elementsIn, partsOf } from "./shadow.js";
import { fps, type Commit, type Rebuilt, type RenderRecord } from "./state.js";
import { timeStyles, type StyleTimes } from "./styles.js";

let before: Overview;
let elementBefore: Element | undefined;
let stopStyles: () => StyleTimes;
/** When the last commit was done, with its effects and what the recording did. */
let doneAt = 0;
/** What the recording itself took. */
let recordingMs = 0;
let deleted: { type: Function; key: string | null; props: object }[] = [];

function hookStateChanged(prev: Fiber, next: Fiber): boolean {
  if (next.tag === 1) return prev.memoizedState !== next.memoizedState;
  let a = prev.memoizedState;
  let b = next.memoizedState;
  for (; a && b; a = a.next, b = b.next) if (b.queue && !Object.is(a.memoizedState, b.memoizedState)) return true;
  return false;
}

function providerOwner(fiber: Fiber, context: unknown): number {
  let provider = fiber.return;
  while (provider && !(provider.tag === 10 && (provider.type === context || provider.type._context === context)))
    provider = provider.return;
  for (let owner = provider?.return; owner; owner = owner.return) {
    const component = componentOf(owner);
    if (component) return typeId(component);
  }
  return -1;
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
  const { alternate: prev, memoizedProps: after } = fiber;
  const { memoizedProps: before } = prev;
  const keys = Object.keys({ ...before, ...after }).filter((key) => !Object.is(before?.[key], after?.[key]));
  const isMemo = fiber.tag === 15 || fiber.return?.tag === 14;
  const render: RenderRecord = { type: typeId(type), name: nameOf(fiber), keys, parents, weight: 1, isMemo };
  commit.renders.push(render);
  if (hasNewState(prev, fiber)) {
    commit.setState.push({ type: render.type, effects: effectsOf(prev) });
    return render;
  }
  const context = contextChange(prev, fiber);
  // New children say nothing about the wrapper itself: the parts inside report for themselves.
  if (!isInside || String(keys) === "children" || context === "value") return render;
  if (!keys.every((key) => looksSame(before?.[key], after?.[key])) || showsOther(fiber)) return render;
  render.wasted = context !== undefined ? "context" : keys.length ? "identity" : "parent";
  if (context !== undefined) render.parents = [context];
  return render;
}

const objectsIn = (props: object) =>
  Object.values(props).filter((value) => value && typeof value === "object" && !value.$$typeof);
const textsIn = (props: object) => JSON.stringify(Object.values(props).filter((value) => typeof value === "string"));
const showsSame = (old: object, next: object) => {
  const own = objectsIn(next);
  return own.length ? own.every((value) => objectsIn(old).includes(value)) : textsIn(old) === textsIn(next);
};

/** Adds components to the commit that were mounted anew although they were there: defined while rendering, or under a new key. */
function rebuildFinder(commit: Commit) {
  /** All that one library makes, like styled components, are alike and have no name. */
  const nameIn = (type: Function) => type.name || String(type);
  const removed = new Map(deleted.map(({ type }) => [nameIn(type), type]));
  const keys = new Set(deleted.map(({ key }) => key));
  const inOrder = Map.groupBy(deleted, ({ type }) => type);
  const objects = new Set(deleted.flatMap(({ props }) => objectsIn(props)));
  const texts = new Set(deleted.map(({ props }) => textsIn(props)));
  const showedSameData = (props: object) => {
    const own = objectsIn(props);
    if (own.length) return own.every((value) => objects.has(value));
    return texts.size > 1 && textsIn(props) !== "[]" && texts.has(textsIn(props));
  };
  return ({ key, memoizedProps }: Fiber, type: Function, parents: number[]): Rebuilt | undefined => {
    const old = removed.get(nameIn(type));
    const rebuilt: Rebuilt = { type: typeId(type), parents, weight: 1 };
    // After a change of state it may also be another component that one function made, like the next of several tabs.
    const measured = fps.measured ? fps.types.indexOf(fps.measured) : -1;
    const own = parents.slice(0, parents.indexOf(measured) + 1 || undefined);
    const isMadeHere =
      own.some((one) => String(fps.types[one]).includes(String(type))) ||
      !commit.setState.some((one) => own.includes(one.type));
    if (isMadeHere && old && old !== type && String(old) === String(type)) commit.remounted.push(rebuilt);
    else if (old === type && key && !keys.has(key) && showedSameData(memoizedProps)) {
      // One after the other they took the places of the old ones.
      const { props = {} } = inOrder.get(type)?.shift() ?? {};
      rebuilt.isMoved = !showsSame(props, memoizedProps);
      commit.rekeyed.push(rebuilt);
    } else return;
    return rebuilt;
  };
}

function record(root: Fiber): Commit {
  const lists = { renders: [], setState: [], remounted: [], rekeyed: [] };
  const commit: Commit = { ...lists, weight: 0, rerendered: 0, causesNext: false, ms: now() - doneAt };
  const addRebuilt = rebuildFinder(commit);
  /** `isInside`: below the measured component; `wasted`: the topmost thing around it that was rendered for nothing. */
  const visit = (fiber: Fiber, parents: number[], isInside: boolean, wasted?: Rebuilt | RenderRecord) => {
    const { alternate: prev, child } = fiber;
    const hasRendered = prev && flagsOf(fiber) & 1;
    // Fibers next to the changed ones are only cloned, which costs next to nothing.
    if (!prev || hasRendered || prev.memoizedProps !== fiber.memoizedProps) {
      commit.weight++;
      if (prev) commit.rerendered++;
      if (wasted) wasted.weight++;
    }
    const type = componentOf(fiber);
    // Within a wasted render it is a cause of its own, which goes on when something else asks for the render.
    const isCause = !prev && (!wasted || "isMemo" in wasted);
    const rebuilt = type && isCause && addRebuilt(fiber, type, parents);
    const render = type && hasRendered && addRender(commit, fiber, type, parents, isInside);
    // Below a wasted render everything is wasted, but a memo() that does not hold has a cause of its own.
    const isOwn = !wasted || (render && render.wasted === "identity" && render.isMemo);
    if (render && !isOwn) render.wasted = undefined;
    if (prev && prev.child === child) return;
    const topmost = rebuilt || (render && render.wasted ? render : wasted);
    const owners = type ? [typeId(type), ...parents.slice(0, 9)] : parents;
    const isBelow = isInside || (!!type && (!fps.measured || type === fps.measured));
    for (let next = child; next; next = next.sibling) visit(next, owners, isBelow, topmost);
  };
  visit(root.current, [], false);
  return commit;
}

/** State set in an effect is due at once, unlike a transition or an answer from the server. Returns whether that was not known yet. */
function markCause(root: Fiber): boolean {
  const URGENT_LANES = 63;
  const commit = fps.commits?.at(-1);
  if (!commit || commit.causesNext) return false;
  return (commit.causesNext = (root.pendingLanes & URGENT_LANES) > 0);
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
    // Libraries have roots of their own, like the wave of a button in antd.
    if (!react.root || root.containerInfo?.id === "root") react.root = root;
    if (!fps.commits) return;
    const start = now();
    fps.commits.push(record(root));
    deleted = [];
    markCause(root);
    doneAt = now();
    recordingMs += doneAt - start;
  },
  onPostCommitFiberRoot(_id: number, root: Fiber) {
    // Users see this render before the next one. Here a frame may come too late for that, and then both are laid out as one.
    if (markCause(root)) document.body.getBoundingClientRect();
    doneAt = now();
  },
};
Object.assign(window, { __REACT_DEVTOOLS_GLOBAL_HOOK__: hook });

const appRoot = () => document.getElementById("root")!;

/** From now on it keeps what React does, and which elements are there already. */
export function startRecording(): void {
  fps.commits = [];
  recordingMs = 0;
  before = longestList();
  elementBefore = listElement;
  for (const element of [appRoot(), ...elementsIn(appRoot())])
    Reflect.set(element, "__fpsOld", partsOf(element).length);
  stopStyles = timeStyles();
}

/** Elements that took the place of others, not what was only added, like a panel that opened. */
function countRebuilt(): number {
  const count = (parent: Element): number => {
    const children = partsOf(parent);
    const [old, made] = [true, false].map((isOld) => children.filter((one) => Reflect.has(one, "__fpsOld") === isOld));
    const isRebuilt = Reflect.get(parent, "__fpsOld") > old!.length;
    const own = isRebuilt ? made!.reduce((sum, one) => sum + 1 + elementsIn(one).length, 0) : 0;
    return old!.reduce((sum, one) => sum + count(one), own);
  };
  return count(appRoot());
}

export function stopRecording(scene: number) {
  const { commits, types, scenes, measured } = fps;
  fps.commits = null;
  const styles = stopStyles();
  const elements = elementsIn(appRoot());
  const page = longestList();
  const isGone = page.weight < before.weight / 2;
  const rendered = commits?.reduce((sum, { weight }) => sum + weight, 0) ?? 0;
  const isDrawn = rendered >= page.weight || listElement !== elementBefore;
  return {
    rebuilt: countRebuilt() / Math.max(1, elements.length),
    commits: commits ?? [],
    recordingMs,
    types: types.map((type) => ({ name: type.name, code: String(type) })),
    // The scene of a story or sidecar may hand it new props each time.
    self: scenes[scene]?.view || !measured ? -1 : types.indexOf(measured),
    page,
    /** By the line that adds style rules. */
    styles,
    /** The longest list that was drawn or removed meanwhile. */
    list: isGone ? before : isDrawn ? page : undefined,
  };
}
