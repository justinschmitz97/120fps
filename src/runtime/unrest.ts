import { isWaiting, startTimer } from "./clock.js";
import { observeAll } from "./shadow.js";
import { fps } from "./state.js";

/** Keeps what is due and counts how often it runs, by the stack that started it first, and can stop it. */
export function traceTimers(): void {
  const { timers: traces } = fps;
  let running: string | undefined;
  Error.stackTraceLimit = 50;
  for (const name of ["setTimeout", "setInterval", "requestAnimationFrame"] as const) {
    const end = name.replace("set", "clear").replace("request", "cancel") as "clearTimeout";
    const start = window[name] as (...args: unknown[]) => number;
    const stop = window[end];
    const traced = (callback: (...values: unknown[]) => void, ...others: unknown[]) => {
      // What goes on by itself leads back to the call that started it.
      const timer = running ?? `${name} ${new Error().stack}`;
      // The clock of `watchChanges` comes from no file.
      if (!timer.includes("://")) return start(callback, ...others);
      const run = (...values: unknown[]) => {
        delete traces.due[name + id];
        if (traces.stopped.includes(timer)) return;
        traces.runs[timer] = (traces.runs[timer] ?? 0) + 1;
        running = timer;
        queueMicrotask(() => (running = undefined));
        callback(...values);
      };
      const id = start(run, ...others);
      traces.due[name + id] = timer;
      return id;
    };
    const ended = (id: number) => (delete traces.due[name + id], stop(id));
    Object.assign(window, { [name]: traced, [end]: ended });
  }
}

/** Follows whether callbacks ask for the next frame from within the last one. */
function traceFrames() {
  let place = 0;
  const frames = { asked: 0, drawn: 0, start: window.requestAnimationFrame };
  window.requestAnimationFrame = (callback) => {
    const next = place + 1;
    frames.asked = Math.max(frames.asked, next);
    return frames.start.call(window, (time) => {
      place = frames.drawn = next;
      callback(time);
      place = 0;
    });
  };
  return frames;
}

/** Waits for some frames, which a starved machine draws late, and counts the tasks that changed the page meanwhile. `isBrief`: only for a moment when nothing is left that could start anything. */
export async function watchChanges(duration: number, loopShare: number, isBrief: boolean) {
  const seen = { changes: 0, isDrawnAnew: false };
  const frames = traceFrames();
  const observer = new MutationObserver((records) => {
    seen.changes++;
    seen.isDrawnAnew ||= records.some(({ type }) => type !== "attributes");
  });
  observeAll(observer, document.body, { childList: true, attributes: true, characterData: true });
  const from = performance.now();
  const pause = (ms: number) => new Promise((done) => startTimer(done, ms));
  const drawFrames = async () => {
    for (let frame = 0; frame < 3; frame++) await new Promise((done) => frames.start.call(window, done));
  };
  const drawn = drawFrames();
  await pause(duration / 5);
  if (!isBrief || isWaiting() || seen.changes || frames.asked > frames.drawn) await pause((duration * 4) / 5);
  await Promise.race([drawn, pause(duration * 10)]);
  const seconds = (performance.now() - from) / 1000;
  observer.disconnect();
  window.requestAnimationFrame = frames.start;
  // A loop that changes every frame it gets: a starved machine draws few, any other one 60 per second.
  const isLoop = frames.drawn > 0 && frames.asked > frames.drawn && seen.changes > frames.drawn * loopShare;
  return { seconds, perSecond: Math.max(seen.changes / seconds, isLoop ? 60 : 0), isDrawnAnew: seen.isDrawnAnew };
}
