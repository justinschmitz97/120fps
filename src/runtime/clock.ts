import { STEPPED_TIMERS_MS } from "../limits.js";
import { report } from "./errors.js";
import { animations, elementsIn } from "./shadow.js";
import { fps, type Any } from "./state.js";

// --- timers: those up to half a second that a step sets, such as a debounced search, are part of its cost ---
const timers = new Map<number, { at: number; run: () => void }>();
/** Instead of waiting for them, the page's clock jumps ahead. A debounce looks at it to see whether its time is up. */
let skipped = 0;
export const { setTimeout: startTimer, clearTimeout: stopTimer, setInterval: startInterval } = window;
export const now = performance.now.bind(performance);
/** When each is due that was not cleared, whatever the page is doing. */
const pending = new Map<unknown, number>();
/** What draws or tells the time by itself. */
const PLAYING = "video, audio, iframe, animate, animateMotion, animateTransform, set";
/** What can start work later without any of these. A MessageChannel is none, or every page with React had one: its messages arrive at once. */
const STARTERS =
  "Worker SharedWorker BroadcastChannel WebSocket EventSource RTCPeerConnection AudioContext XMLHttpRequest fetch requestIdleCallback";
export const postTask = scheduler.postTask.bind(scheduler);
let hasStarter = false;
for (const [owner, names] of [
  [window, STARTERS],
  [scheduler, "postTask"],
  [HTMLMediaElement.prototype, "play"],
] as [Any, string][])
  for (const name of names.split(" ")) {
    const { [name]: original } = owner;
    const note =
      (start: Function) =>
      (...args: unknown[]) => ((hasStarter = true), start(...args));
    // Some are missing where a page is not secure.
    if (original) owner[name] = new Proxy(original, { apply: note(Reflect.apply), construct: note(Reflect.construct) });
  }
/** Whether the page may have something left to do without being touched, of its timers only what is due within so many ms. */
export const isWaiting = (withinMs = Infinity) =>
  hasStarter ||
  [...pending.values()].some((at) => at <= now() + withinMs) ||
  animations().some(({ playState }) => playState === "running") ||
  elementsIn(document, PLAYING).length > 0;
performance.now = () => now() + skipped;
const { now: dateOf } = Date;
// Not made from the one above, which takes several times as long: a component that asks for every row would pay for it.
Date.now = () => dateOf() + skipped;

window.setTimeout = ((callback: () => void, delay = 0, ...rest: []) => {
  const run = () => {
    timers.delete(id);
    pending.delete(id);
    callback(...rest);
  };
  const id = startTimer(run, delay);
  pending.set(id, now() + (Number(delay) || 0));
  if (!fps.isLive && delay <= STEPPED_TIMERS_MS) timers.set(id, { at: performance.now() + delay, run });
  return id;
}) as typeof setTimeout;
window.setInterval = ((...args: Parameters<typeof setInterval>) => {
  const id = startInterval(...args);
  pending.set(id, now() + (Number(args[1]) || 0));
  fps.handles?.set(id, `setInterval ${new Error().stack}`);
  return id;
}) as typeof setInterval;
// The two are interchangeable.
window.clearInterval = window.clearTimeout = (id) => {
  // The browser also takes the id as a string, as one kept in a data attribute is.
  const handle = Number(id);
  fps.handles?.delete(handle);
  timers.delete(handle);
  pending.delete(handle);
  stopTimer(id);
};

async function runTimers(): Promise<void> {
  for (const [id, { at, run }] of [...timers].sort(([, a], [, b]) => a.at - b.at)) {
    if (!timers.has(id)) continue;
    stopTimer(id);
    // One more, or rounding would leave a debounce that looks at the other clock a millisecond to wait for.
    skipped += Math.ceil(Math.max(0, at - performance.now())) + 1;
    await postTask(run).catch(report);
  }
  // One that starts itself again and again is an animation or a poll.
  timers.clear();
}

// --- frames ---
const canvas = document.createElement("canvas");
canvas.width = canvas.height = 1;
canvas.style.cssText = "position:fixed;top:0;left:0;will-change:transform";
const pixel = canvas.getContext("2d") as CanvasRenderingContext2D;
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
window.cancelAnimationFrame = (id) => (id < 0 ? void callbacks.delete(Number(id)) : cancelFrame(id));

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
export const idle = () => postTask(() => {}, { priority: "background" });

async function twoFrames(isStill = false): Promise<void> {
  await frame();
  // Ended as soon as they start, they need no frames of their own later.
  if (isStill && endAnimations()) await frame();
  await frame();
  await idle();
}

/** `isStill`: with nothing left that fades or slides. */
export async function settle(isStill = false): Promise<void> {
  await twoFrames(isStill);
  if (!timers.size) return;
  await runTimers();
  await twoFrames(isStill);
}

/** Whether nothing waits for its time or the next frame. */
export const isSettled = () => !timers.size && !callbacks.size;

/** Jumps to the end of what is still fading or sliding. */
export async function finishAnimations(): Promise<void> {
  if (endAnimations()) await settle();
}

function endAnimations(): boolean {
  const running = animations().filter(
    ({ playState, effect }) => playState === "running" && effect?.getComputedTiming().endTime !== Infinity,
  );
  for (const animation of running) animation.finish();
  return running.length > 0;
}
