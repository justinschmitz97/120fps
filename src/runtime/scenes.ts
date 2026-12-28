import type { Adapter, Any, Harness, Scene } from "./state.js";
import { anyValue } from "./values.js";

type Props = Record<string, unknown>;

const ID_LIKE = /^(id|key|uuid|slug|value|name|label|title|href)$/i;
const COUNT_LIKE = /^(count|length|rows|columns|pages|items|size|total|n)$/i;

/** `use` calls a hook outside of any component. */
export function sceneMethods(
  h: unknown,
  libraries: Record<string, unknown>,
  use?: (hook: () => unknown) => unknown,
): Pick<Adapter, "addScenes" | "scaleKey" | "given" | "gaps"> {
  const { scenes, overrides } = window.__fps;
  return {
    addScenes(source, fallbacks) {
      const lib = (from: string) => libraries[from];
      const build = new Function("h", "any", "lib", "use", `return ${source}`);
      const made: Scene[] = build(h, anyValue, lib, use);
      if (!overrides) return void scenes.push(...made);
      const bases = made.length ? made.slice(0, fallbacks) : [{ name: "default" }];
      for (const { name, props } of bases)
        scenes.push({ name: name === "default" ? "sidecar" : `sidecar, ${name}`, props: { ...props, ...overrides } });
    },
    given: (index) => scenes[index]?.props && excerpt(scenes[index].props),
    scaleKey: (index) => (scenes[index]?.view ? undefined : scaleKey(scenes[index]?.props)),
    gaps,
  };
}

/** A fiber of React, one of its elements, or a vnode of Vue. */
type Node = Record<string, Any>;

const partsOf = (children: Any): Node[] =>
  [children].flat(Infinity).flatMap((one) => (one?.props ? [one, ...partsOf(one.props.children)] : []));

/** Vue's marks for a `v-for`, with keys and without. */
const VUE_LIST = 128 | 256;
/** What `map` returned, among the children that a component of React wrote. A fragment has them as its props. */
function listsIn({ tag, memoizedProps }: Node): unknown[] {
  const written = tag === 7 ? memoizedProps : memoizedProps?.children;
  if (!Array.isArray(written)) return [];
  return written.length && !written[0]?.key ? written.filter(Array.isArray) : [written];
}

/** What React and Vue know to be missing: what a <Suspense> waits for, by name if it is async, what awaits in its setup, and components of React without a tag of their own. */
function gaps() {
  const { measured } = window.__fps;
  const found = {
    waitsFor: [] as string[],
    awaits: [] as string[],
    hasOthers: false,
    empty: [] as string[],
    lists: { empty: 0, filled: 0 },
  };
  /** Whether something of it is on the page. */
  const visit = (node: Node | string | null, isInside: boolean): boolean => {
    if (!node || typeof node !== "object") return !!node;
    const { type, tag, memoizedProps, suspense, patchFlag } = node;
    const children = [node.component?.subTree ?? suspense?.activeBranch ?? node.children ?? []].flat();
    for (let { child } = node; child; child = child.sibling) children.push(child);
    if (isInside && (suspense?.isInFallback || (tag === 13 && node.memoizedState))) {
      const onServer = partsOf(memoizedProps?.children).filter((one) => one.type?.constructor.name === "AsyncFunction");
      return found.waitsFor.push("", ...onServer.map((one) => one.type.name)) > 0;
    }
    if (isInside && node.component?.asyncDep && !node.component.asyncResolved)
      found.awaits.push(type.name ?? type.__name ?? "");
    const lists = tag === undefined ? [patchFlag > 0 && patchFlag & VUE_LIST && node.children] : listsIn(node);
    if (isInside) for (const list of lists) if (Array.isArray(list)) found.lists[list.length ? "filled" : "empty"]++;
    found.hasOthers ||= isInside && typeof type === "string";
    const shown = children.filter((child) => visit(child, isInside || [type, type?.render].includes(measured)));
    if (shown.length || typeof type === "string" || tag === 6) return true;
    if (tag !== undefined && type) found.empty.push(String(type.render?.name ?? type.name).replace(/\$\d+$/, ""));
    return false;
  };
  const root = document.getElementById("root") as Node;
  const key = Object.keys(root).find((name) => name.startsWith("__reactContainer$"));
  visit(root._vnode ?? (key && root[key].stateNode.current), false);
  return found;
}

/** What the props look like, for a report, in less than a kilobyte: one item of each list, the start of each text. */
export function excerpt(props: Props): Props {
  const shorten = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") return value.length > 60 ? `${value.slice(0, 59)}…` : value;
    if (/function|bigint|symbol/.test(typeof value)) return typeof value;
    if (typeof value !== "object" || !value || value instanceof Date) return value;
    if (depth > 3) return "…";
    if (Array.isArray(value))
      return value.length > 1
        ? [shorten(value[0], depth + 1), `… ${value.length - 1} more`]
        : value.map((item) => shorten(item, depth + 1));
    if (["$$typeof", "__v_isVNode", "_$litType$"].some((mark) => mark in value)) return "element";
    const isPlain = [Object.prototype, null].includes(Object.getPrototypeOf(value));
    const { read120fps: read = {} } = value as { read120fps?: object };
    if (Object.keys(read).length) return shorten(read, depth);
    if (!isPlain || "at120fps" in value) return shorten(String(value), depth);
    return Object.fromEntries(Object.entries(value).map(([field, inner]) => [field, shorten(inner, depth + 1)]));
  };
  const given: Props = {};
  let left = 0;
  for (const [name, value] of Object.entries(props)) {
    given[name] = shorten(value, 0);
    if (JSON.stringify(given).length > 1000 && delete given[name]) left++;
  }
  return left ? { ...given, "…": `${left} more` } : given;
}

/** The scenes of a sidecar, and of stories that only give args, for a framework whose stories need no more. */
export function listScenes({ sidecar, stories }: Harness, isComponent: (given: Any) => boolean): void {
  const fps = window.__fps;
  const given = sidecar?.default;
  if (isComponent(given)) fps.scenes.push({ name: "sidecar", view: given });
  else fps.overrides = given;
  for (const { name, story, meta } of storiesOf(stories))
    fps.scenes.push({ name, props: { ...meta.args, ...story.args } });
}

/** In Component Story Format, whether written as objects or with `preview.meta().story()`, which keeps them in `input`. */
export function storiesOf(module: Record<string, Any> = {}): { name: string; story: Any; meta: Any }[] {
  const meta = module.default ?? {};
  return Object.entries(module)
    .filter(([name, story]) => isStory(name, story, meta))
    .map(([name, story]) =>
      story._tag === "Story" ? { name, story: story.input, meta: story.meta.input } : { name, story, meta },
    );
}

/** Stories files also export data and helpers for their stories. */
function isStory(name: string, story: unknown, meta?: { excludeStories?: unknown }): boolean {
  const isExcluded = [meta?.excludeStories]
    .flat()
    .some((rule) => (rule instanceof RegExp ? rule.test(name) : rule === name));
  return /^[A-Z]/.test(name) && !isExcluded && !Array.isArray(story) && /^(function|object)$/.test(typeof story);
}

/** The prop that decides how much the component renders: its longest list, else a count. */
function scaleKey(props: Props = {}): string | undefined {
  const lists = Object.keys(props).filter((key) => Array.isArray(props[key]) && (props[key] as unknown[]).length > 1);
  const rank = (key: string) => (props[key] as unknown[]).length - Number(/columns|tabs|options|headers$/i.test(key));
  lists.sort((a, b) => rank(b) - rank(a));
  return lists[0] ?? Object.keys(props).find((key) => COUNT_LIKE.test(key) && Number(props[key]) > 1);
}

export function resize(props: Props, key: string, size: number): Props {
  const list = props[key];
  if (!Array.isArray(list)) return { ...props, [key]: size };
  const copy = (item: unknown, index: number): unknown => {
    if (index < list.length) return item;
    const remake = (item as { at120fps?: (index: number) => unknown } | null)?.at120fps;
    if (remake) return remake(index);
    if (typeof item === "string") return `${item} ${index}`;
    if (!item || typeof item !== "object" || Object.getPrototypeOf(item) !== Object.prototype) return item;
    return Object.fromEntries(
      Object.entries(item).map(([field, value]) => {
        const isId = ID_LIKE.test(field);
        if (isId && typeof value === "number") return [field, value + index];
        return [field, isId && typeof value === "string" ? `${value}-${index}` : value];
      }),
    );
  };
  return { ...props, [key]: Array.from({ length: size }, (_, index) => copy(list[index % list.length], index)) };
}

/** `value` + `onChange`, `open` + `onOpenChange`, …: the parent holds the state, so a scene has to as well. */
export function controlledProps(props: Props, set: (change: Props) => void, events = ["onChange"]): Props {
  const handlers: Props = {};
  const control = (key: string, handler: string) => {
    const original = handlers[handler] ?? props[handler];
    if (!(key in props) || typeof original !== "function") return;
    handlers[handler] = (...args: unknown[]) => {
      const target = (args[0] as { target?: Record<string, unknown> } | undefined)?.target;
      const next = target && key in target ? target[key] : args[0];
      if (typeof next === typeof props[key]) set({ [key]: next });
      return original(...args);
    };
  };
  for (const key of Object.keys(props)) control(key, `on${key.charAt(0).toUpperCase()}${key.slice(1)}Change`);
  for (const key of ["checked", "value"]) for (const event of events) control(key, event);
  return handlers;
}
