import { fps } from "./state.js";

export const { addEventListener: listen, removeEventListener: unlisten } = EventTarget.prototype;
const listeners = new WeakMap<object, Map<string, unknown>>();
const listenerIds = new WeakMap<object, number>();
let nextListener = 0;
const isGlobal = (target: EventTarget) => target === window || target === document;

function listenerKey(target: EventTarget, type: string, listener: object, options: unknown): string {
  if (!listenerIds.has(listener)) listenerIds.set(listener, nextListener++);
  const capture = typeof options === "object" ? !!(options as AddEventListenerOptions)?.capture : !!options;
  return `${target === window ? "window" : "document"} ${type} ${listenerIds.get(listener)} ${capture}`;
}

EventTarget.prototype.addEventListener = function (type, listener, options) {
  const target = this ?? window;
  const once = typeof options === "object" && (options?.once || options?.signal);
  if (fps.handles && listener && !once && isGlobal(target))
    fps.handles.set(listenerKey(target, type, listener, options), `"${type}" listener ${new Error().stack}`);
  const known = listeners.get(target) ?? new Map<string, unknown>();
  // Vue keeps the handler of its template inside of one of its own.
  listeners.set(target, known.set(type, (listener as { value?: unknown } | null)?.value ?? listener));
  listen.call(target, type, listener, options);
};
EventTarget.prototype.removeEventListener = function (type, listener, options) {
  const target = this ?? window;
  if (listener && isGlobal(target)) fps.handles?.delete(listenerKey(target, type, listener, options));
  listeners.get(target)?.delete(type);
  unlisten.call(target, type, listener, options);
};

/** Lit listens with an object that keeps the function in a field, whose name is private; Vue keeps several in an array. */
function functionIn(listener: unknown): unknown {
  if (!listener || typeof listener !== "object" || Array.isArray(listener)) return listener;
  const inField = Object.values(listener).find((field) => typeof field === "function");
  const handleEvent: unknown = Reflect.get(listener, "handleEvent");
  return Object.hasOwn(listener, "handleEvent") ? handleEvent : (inField ?? handleEvent);
}

export function handlersOf(target: object): [name: string, handler: unknown][] {
  const react = Object.keys(target).find((name) => /^__react(Props|EventHandlers)\$/.test(name));
  const props = Object.entries((react && Reflect.get(target, react)) || {});
  const native = Array.from(listeners.get(target) ?? [], ([name, one]): [string, unknown] => [name, functionIn(one)]);
  return [
    ...props.flatMap(([name, value]): [string, unknown][] =>
      typeof value === "function" ? [[name.replace(/^on/, "").toLowerCase(), value]] : [],
    ),
    ...(fps.adapter.handlers?.(target) ?? []),
    // Where a framework listens to everything on behalf of its elements, that says nothing.
    ...(native.length < 30 && !fps.adapter.isDelegate?.(target) ? native : []),
  ];
}
