// Runs in the page before any other script, sent there as text by browser.ts: only types can be imported.
import type { Overview } from "./fibers.js";

export interface RenderRecord {
  type: number;
  name: string;
  /** Why it rendered although nothing it shows can have changed. */
  wasted?: "parent" | "identity" | "context";
  keys: string[];
  isMemo: boolean;
  /** The components around it, the nearest first, or the one that provides the context it reads. */
  parents: number[];
  /** Components and elements rendered by this one and, when it is the topmost wasted one, by all below it. */
  weight: number;
}

export interface Commit {
  renders: RenderRecord[];
  /** With the code of the component's effects that ran right before. */
  setState: { type: number; effects: string[] }[];
  remounted: { type: number; parents: number[]; weight: number }[];
  /** Mounted anew although the same data was on screen: its key changed. */
  rekeyed: { type: number; parents: number[]; weight: number }[];
  /** Its effects set state, so another commit follows right away. */
  causesNext: boolean;
  /** Components and elements React created or rendered again. */
  weight: number;
  /** Those that were there before. */
  rerendered: number;
}

export interface Scene {
  name: string;
  props?: Record<string, unknown>;
  /** Draws the scene when it is more than the component with props. */
  view?: unknown;
}

export interface Adapter {
  /** Builds scenes from the JS source the props synthesizer emits; the first `fallbacks` are attempts at the same thing. */
  addScenes(source: string, fallbacks: number): void;
  scaleKey(scene: number): string | undefined;
  /** An excerpt of the scene's props. */
  given(scene: number): Record<string, unknown> | undefined;
  /** What is missing next to the rest of the component. */
  gaps(): { waitsFor: string[]; hasOthers: boolean };
  /** `size`: with this list prop (or count) at another size. */
  render(scene: number, size?: { key: string; count: number }): void;
  update(): void;
  unmount(): void;
}

/** What the page, the harness and the command line share. */
interface State {
  /** `isLate`: nothing was on the page any more. `afterAction`: maybe only since a stand-in returned nothing. */
  errors: { message: string; stack: string; isLate: boolean; afterAction?: boolean }[];
  /** A stand-in for a server action has returned nothing since the last look at the errors. */
  calledAction?: boolean;
  isLate: boolean;
  notes: string[];
  ready: boolean;
  /** Whether the app gets every frame, or only those that a step waits for. */
  isLive: boolean;
  /** How the action under way left the page, like `leads to /cart`; empty when it did not. */
  left?: string;
  scenes: Scene[];
  /** Props from a sidecar; what it leaves out is made up. */
  overrides?: Record<string, unknown>;
  /** The measured component itself; renders above it belong to the harness. */
  measured: Function | null;
  adapter: Adapter;
  types: Function[];
  commits: Commit[] | null;
  reportCaught(): void;
  /** Whether the last interaction had an effect. */
  hasChanged(): boolean;
  longestList(): Overview;
  /** Intervals and global listeners that were not taken back yet, each with its kind and the stack that started it. */
  handles: Map<unknown, string> | null;
  /** What is due and how often it ran, by what started it; only while looking for what keeps running. */
  timers?: { runs: Record<string, number>; stopped: string[]; due: Record<string, string> };
}

export type Page = State & typeof api;

declare global {
  const scheduler: { postTask(task: () => void, options?: { priority: "background" }): Promise<void> };
  interface Window {
    __fps: Page;
  }
}

const api = { domNodes, lacks, unknownTags, handlersOf, labelOf, report, takeErrors, settle, finishAnimations, step };
const empty = { errors: [], notes: [], scenes: [], types: [], commits: null, handles: null, measured: null };
const fps = (window.__fps = { ...api, ...empty, ready: false, isLive: true, isLate: false } as unknown as Page);

// --- errors ---

/** What a component throws is its text, so it must not read like lines of ours. */
function quote(text: string): string {
  const line = text
    .replace(/data:[^,\s]*;base64,[\w+/=]+/g, "data:…")
    .replace(/\s+/g, " ")
    .trim()
    .replaceAll('"', "'");
  return line && `"${line.length > 196 ? `${line.slice(0, 195)}…` : line}"`;
}

function report(error: unknown, shown = quote): void {
  const { name, message, stack = "" } = error instanceof Error ? error : new Error(String(error));
  // A cleanup that aborts its request rejects it, since requests stay open here.
  if (/ResizeObserver loop/.test(message) || name === "AbortError") return;
  const afterAction = fps.calledAction && /undefined/.test(message);
  if (fps.errors.length < 20) fps.errors.push({ message: shown(message), stack, isLate: fps.isLate, afterAction });
}
window.addEventListener("error", (event) => report(event.error ?? event.message));
window.addEventListener("unhandledrejection", (event) => report(event.reason));

/** Everything thrown since the last call, including what an error boundary has caught. */
function takeErrors(): State["errors"] {
  fps.reportCaught();
  fps.calledAction = false;
  return fps.errors.splice(0);
}

type Navigation = { navigationType: string; destination: { url: string; sameDocument: boolean } };
/** Without an action the component itself ends the page, over and over for a user. */
function reportEnd(what: string): void {
  if (fps.left !== undefined) fps.left = what;
  else report(new Error(`It ${what} by itself, so nobody could use it.`), String);
}
(window as unknown as { navigation: EventTarget }).navigation.addEventListener("navigate", (event) => {
  const { navigationType, destination } = event as Event & Navigation;
  if (navigationType === "reload") reportEnd("reloads the page");
  else if (!destination.sameDocument) reportEnd(`leads to ${destination.url.replace(origin, "")}`);
});
const quiet = { open: () => null, alert() {}, print() {}, confirm: () => true, prompt: () => "" };
Object.assign(window, quiet, { close: () => reportEnd("closes the window") }, { process: { env: {}, browser: true } });

// --- timers: those up to half a second that a step sets, such as a debounced search, are part of its cost ---

const timers = new Map<number, { at: number; run: () => void }>();
/** Instead of waiting for them, the page's clock jumps ahead. A debounce looks at it to see whether its time is up. */
let skipped = 0;
const { setTimeout: startTimer, clearTimeout: stopTimer, setInterval: startInterval } = window;
const now = performance.now.bind(performance);
const today = Date.now;
performance.now = () => now() + skipped;
Date.now = () => today() + Math.round(skipped);

window.setTimeout = ((callback: () => void, delay = 0, ...rest: []) => {
  const run = () => {
    timers.delete(id);
    callback(...rest);
  };
  const id = startTimer(run, delay);
  if (!fps.isLive && delay <= 500) timers.set(id, { at: performance.now() + delay, run });
  return id;
}) as typeof setTimeout;
window.setInterval = ((...args: Parameters<typeof setInterval>) => {
  const id = startInterval(...args);
  fps.handles?.set(id, `setInterval ${new Error().stack}`);
  return id;
}) as typeof setInterval;
// The two are interchangeable.
window.clearInterval = window.clearTimeout = (id) => {
  fps.handles?.delete(id);
  timers.delete(id as number);
  stopTimer(id);
};

async function runTimers(): Promise<void> {
  for (const [id, { at, run }] of [...timers].sort(([, a], [, b]) => a.at - b.at)) {
    if (!timers.has(id)) continue;
    stopTimer(id);
    skipped += Math.max(0, at - performance.now());
    await scheduler.postTask(run).catch(report);
  }
  // One that starts itself again and again is an animation or a poll.
  timers.clear();
}

// --- frames ---

const canvas = document.createElement("canvas");
canvas.width = canvas.height = 1;
canvas.style.cssText = "position:fixed;top:0;left:0;will-change:transform";
const pixel = canvas.getContext("2d")!;
/** Chrome holds back the frame after one that drew nothing new. Any element but a canvas would repaint the whole page. */
function draw(): void {
  if (!canvas.isConnected) document.documentElement.append(canvas);
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = pixel.fillStyle === "#000000" ? "#00000002" : "#000000";
  pixel.globalAlpha = 0.01;
  pixel.fillRect(0, 0, 1, 1);
}

// It waits for frames that only come when a step asks for them. Apps have to do without it in other browsers, too.
delete (Document.prototype as { startViewTransition?: unknown }).startViewTransition;
const { requestAnimationFrame: frameOf, cancelAnimationFrame: cancelFrame } = window;
/** Chrome's own time of a frame stands still along with the animations, and stays behind from then on. */
const requestFrame = (callback: FrameRequestCallback) => frameOf(() => callback(performance.now()));
/** The app's callbacks for the next frame. Without a frame limit its animations would run hundreds of times per step. */
let callbacks = new Map<number, FrameRequestCallback>();
let lastId = 0;
window.requestAnimationFrame = (callback) => {
  if (fps.isLive) return requestFrame(callback);
  callbacks.set(--lastId, callback);
  return lastId;
};
window.cancelAnimationFrame = (id) => (id < 0 ? void callbacks.delete(id) : cancelFrame(id));

function frame(): Promise<void> {
  draw();
  return new Promise((done) =>
    requestFrame((time) => {
      const due = callbacks;
      callbacks = new Map();
      for (const callback of due.values())
        try {
          callback(time);
        } catch (error) {
          report(error);
        }
      draw();
      done();
    }),
  );
}

/** An idle callback would never come while an animation keeps drawing frames. */
const idle = () => scheduler.postTask(() => {}, { priority: "background" });

async function twoFrames(): Promise<void> {
  await frame();
  await frame();
  await idle();
}

async function settle(): Promise<void> {
  await twoFrames();
  if (!timers.size) return;
  await runTimers();
  await twoFrames();
}

/** Jumps to the end of what is still fading or sliding. */
async function finishAnimations(): Promise<void> {
  const running = document
    .getAnimations()
    .filter(({ playState, effect }) => playState === "running" && effect?.getComputedTiming().endTime !== Infinity);
  for (const animation of running) animation.finish();
  if (running.length) await settle();
}

type Size = Parameters<Adapter["render"]>[1];
async function step(action: "render" | "update" | "unmount", scene = 0, size?: Size): Promise<void> {
  fps.left = undefined;
  const act = () => {
    fps.adapter[action](scene, size);
    fps.isLate = action === "unmount";
  };
  // Chrome only counts script time that starts from a task, not what runs inside page.evaluate.
  await scheduler.postTask(act).catch(report);
  // React removes the elements first and cleans up a moment later. A frame in between would draw on nothing.
  if (action === "unmount") await idle().then(dropRepeatedStyles);
  await settle();
}

const knownStyles = new WeakSet<Element>();
const styleTexts = new Set<string>();
/** Each copy makes the next round slower. A library goes on using its tags, which have attributes or no text. */
function dropRepeatedStyles(): void {
  const added = [...document.querySelectorAll("style")].filter(
    (one) => one.textContent && !one.attributes.length && !knownStyles.has(one),
  );
  const texts = added.map(({ textContent }) => textContent!.replace(/\d+/g, ""));
  for (const [index, style] of added.entries())
    if (styleTexts.has(texts[index]!)) style.remove();
    else knownStyles.add(style);
  for (const text of texts) styleTexts.add(text);
}

const { getContext } = HTMLCanvasElement.prototype;
const GPU_NOTE = "It draws with WebGL or WebGPU. Only main-thread time is counted, not what the graphics card does.";
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: unknown) {
  if (/^webg(l|pu)/.test(type) && !fps.notes.includes(GPU_NOTE)) fps.notes.push(GPU_NOTE);
  return getContext.call(this, type, options);
} as typeof getContext;

// --- what is on the page ---

/** Elements on the page; text without any element counts as one. */
function domNodes(): number {
  const elements = document.querySelectorAll("body *:not(script,style,link,template)").length - 1;
  return elements || Number(!!document.body.innerText.trim());
}

/** What is there in place of the component as users see it; undefined when nothing seems to be missing. */
function lacks(): string | undefined {
  const text = document.body.innerText.trim();
  const has = (css: string) =>
    [...document.querySelectorAll(css)].some((it) => it.checkVisibility({ checkOpacity: true }));
  const signs = `[aria-busy="true"], [class*="skeleton" i], [class*="spinner" i], [role="progressbar"]:not([aria-valuenow])`;
  const isPulsing = !text && has('[class*="animate-pulse"] > *, [class*="animate-pulse"] + [class*="animate-pulse"]');
  if (text.length < 30 && (/^(loading|please wait)/i.test(text) || has(signs) || isPulsing)) return "a loading state";
  if (!text && ![...document.querySelectorAll("body *")].some(isPainted)) return "nothing";
  const isLogin = text.length < 300 && has('input[type="password"]') && /^((sign|log) ?in|login)$/im.test(text);
  if (!isLogin && (text.length > 120 || has("input, select, textarea"))) return;
  const isGate = /^(sign|log) ?in$|\b(sign|log) ?in to (see|view|continue|use)\b|\b(not|must be) (signed|logged) in\b/i;
  if (isLogin || isGate.test(text)) return "what it shows without a signed-in user";
  const noData = /^(oops|something went|not found|(could not|couldn.t|failed to|unable to) |no .*(yet|found)\b)/im;
  if (noData.test(text)) return "its message for missing data";
}

/** Media, controls, and boxes with a color, a border or an icon font, even when only the app gives them a size. */
function isPainted(element: Element): boolean {
  const { backgroundColor, backgroundImage, borderWidth, boxShadow } = getComputedStyle(element);
  const isBox = !/^rgba\(.*, 0\)$/.test(backgroundColor) || `${backgroundImage}${boxShadow}` !== "nonenone";
  const hasIcon = ["::before", "::after"].some((pseudo) => /["(]/.test(getComputedStyle(element, pseudo).content));
  const media = "img, svg, canvas, video, audio, iframe, input, textarea, select, button, progress, meter";
  return isBox || /[1-9]/.test(borderWidth) || hasIcon || element.matches(media);
}

/** Elements no browser knows: what Vue makes of a component that is not registered. */
function unknownTags(): string[] {
  return [...document.querySelectorAll("body *:not(svg, svg *)")]
    .filter((element) => element instanceof HTMLUnknownElement || element.localName.includes("-"))
    .flatMap(({ localName }) => (customElements.get(localName) ? [] : [localName]));
}

/** The names that icon sets give in classes: `lucide-plus`, `fa-solid fa-xmark`, `i-tabler:x`. */
const ICON =
  /class="[^"]*\b(?:lucide|tabler(?:-icon)?|anticon|mdi|pi|fa|ri|bi)[-:](?!solid|regular|brands|icon|spinner|loader)([a-z][\w-]+)/;
const CONTAINERS = "dialog,[role$=dialog],[role=listbox],[role=menu],[role=tablist],ul,ol,table";
function labelOf(element: Element): string {
  const field = element as HTMLInputElement;
  const ids = element.getAttribute("aria-labelledby")?.split(" ") ?? [];
  const labelledBy = ids.map((id) => document.getElementById(id)?.textContent).join(" ");
  // A list, a dialog or an editor is not called by everything in it.
  const isContainer = element.matches(`${CONTAINERS},select,[contenteditable]`);
  const icon = element.querySelector("img[alt],svg[aria-label],svg title");
  const text =
    element.getAttribute("aria-label") ||
    labelledBy.trim() ||
    // A label around a select also holds its options.
    field.labels?.[0]?.textContent!.replace(element.textContent!, "") ||
    field.placeholder ||
    // What is read, with its blocks apart; SVG elements have no innerText.
    (!isContainer && ((element as Partial<HTMLElement>).innerText ?? element.textContent)) ||
    (!isContainer && (icon?.getAttribute("alt") || icon?.getAttribute("aria-label") || icon?.textContent)) ||
    element.getAttribute("title") ||
    field.name ||
    (!isContainer && ICON.exec(element.outerHTML)?.[1]) ||
    // Counted up by React, in letters too: `:rq:`, `_r_q_`.
    (/[\d:«]|_r_/.test(element.id) ? "" : element.id);
  // Made-up props leave these behind, and nobody calls a control that.
  return text.replace(/(\bundefined\b|\[object Object\]|\s)+/g, " ").trim();
}

// --- listeners ---

const { addEventListener: listen, removeEventListener: unlisten } = EventTarget.prototype;
const listeners = new WeakMap<EventTarget, Map<string, unknown>>();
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
  if (!listeners.has(target)) listeners.set(target, new Map());
  // Vue keeps the handler of its template inside of one of its own.
  listeners.get(target)!.set(type, (listener as { value?: unknown } | null)?.value ?? listener);
  listen.call(target, type, listener, options);
};
EventTarget.prototype.removeEventListener = function (type, listener, options) {
  const target = this ?? window;
  if (listener && isGlobal(target)) fps.handles?.delete(listenerKey(target, type, listener, options));
  listeners.get(target)?.delete(type);
  unlisten.call(target, type, listener, options);
};

function handlersOf(target: EventTarget): [name: string, handler: unknown][] {
  const react = Object.keys(target).find((name) => /^__react(Props|EventHandlers)\$/.test(name));
  const props = Object.entries((react && Reflect.get(target, react)) || {});
  const native = [...(listeners.get(target) ?? [])];
  return [
    ...props.flatMap(([name, value]): [string, unknown][] =>
      typeof value === "function" ? [[name.replace(/^on/, "").toLowerCase(), value]] : [],
    ),
    // Where React listens to everything on behalf of its elements, that says nothing.
    ...(native.length < 30 ? native : []),
  ];
}
