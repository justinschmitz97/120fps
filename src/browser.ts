import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, BrowserContextOptions, CDPSession, Page } from "playwright-core";
import { queue } from "./guard.js";
import { HangError, untilHung, withLimit } from "./hang.js";
import { launch } from "./launch.js";
import { PAGE_BYTES, IDLE_BASELINE, FONTS_MS, HANG_PLACE, MAX_PAGES } from "./limits.js";
import { locateStack } from "./locate.js";
import { GROWS, watchMemory } from "./memory.js";
import { Network, ORIGIN } from "./network.js";
import { profile } from "./profile.js";
import type { Action } from "./runtime/page.js";
import type { Size } from "./runtime/state.js";
import { median, usualOf } from "./samples.js";
import { UserError, type Bundle, type Location, type Sample } from "./types.js";

export const SCREEN_FRAMES = [
  // A component that never stops allocating would take all memory of this machine.
  "--js-flags=--max-old-space-size=2048",
  // An installed Chrome or Edge would contact its maker's servers in the background.
  "--host-resolver-rules=MAP * ~NOTFOUND",
  // Nobody is there to start a video or to allow the camera, and the real one is never used.
  "--autoplay-policy=no-user-gesture-required",
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
];
/** A frame starts as soon as there is something to draw: the same work without waiting for the next 1/60 s. */
const UNLIMITED_FRAMES = [...SCREEN_FRAMES, "--disable-frame-rate-limit", "--disable-gpu-vsync"];
/** The switch above does not hold for WebRTC, which would ask these servers for the address of this machine. */
const WITHOUT_ICE = `RTCPeerConnection = webkitRTCPeerConnection = new Proxy(RTCPeerConnection, { construct: (Peer, [config]) => new Peer({ ...config, iceServers: [] }) });
RTCPeerConnection.prototype.setConfiguration = () => {};`;
const SCRIPTS =
  "../limits state errors shadow clock look listeners fibers lists same styles commits controls actions unrest page".split(
    " ",
  );
/** Compiled as modules, which a page cannot have before its own scripts: here they share one scope. */
const pageScript = () => {
  const codeOf = (name: string) => readFileSync(new URL(`./runtime/${name}.js`, import.meta.url), "utf8");
  const scripts = SCRIPTS.map((name) => codeOf(name).replace(/^import .*;$|^export (\{\};)?/gm, ""));
  return `(() => {${[...scripts, WITHOUT_ICE].join("\n")}\n})();`;
};

/** What the reference device, a mid-range phone, needs for the fixed workload. */
const REFERENCE_MS = 12.5;
/** Of the times it took, two for every sample. */
const RECENT = 8;

/** Runs in the page. JSON or sums in its place are slowed down by a busy machine much less than components are. */
function drawList(): void {
  const list = document.createElement("div");
  for (let index = 0; index < 270; index++) {
    const row = document.createElement("p");
    const name = document.createElement("b");
    row.style.color = `rgb(${index % 255} 0 0)`;
    name.textContent = `row ${index}`;
    row.append(name, ` value ${index * 1.7}`);
    list.append(row);
  }
  document.body.append(list);
  list.getBoundingClientRect();
  list.remove();
}

export class Device {
  readonly paces: number[] = [];
  browser!: Browser;
  private pacer!: BrowserContext;
  private cdp!: CDPSession;
  note?: string;
  /** Why the last page is gone; what was cut off by it only says that it is. */
  failure?: UserError;
  private pages = 0;
  private readonly oneByOne = queue();
  /** The first runs are slower, since nothing is compiled yet. Pages can load meanwhile. */
  isWarm?: Promise<boolean>;

  private constructor(private readonly frames: string[]) {}

  static start(frames = UNLIMITED_FRAMES): Promise<Device> {
    return new Device(frames).renew();
  }

  private async renew(): Promise<Device> {
    Object.assign(this, await launch(this.frames), { pages: 0 });
    this.pacer = await this.browser.newContext();
    return this;
  }

  /** Windows runs a process almost twice as fast in its first 3 s, so the workload needs one as old as that of the page. */
  startPacer(): void {
    this.isWarm = this.warmUp();
    // Whoever measures waits for it; a run may end before that.
    this.isWarm.catch(() => {});
  }

  private async warmUp(): Promise<boolean> {
    const [old] = this.pacer.pages();
    this.cdp = await this.pacer.newCDPSession(await this.pacer.newPage());
    await old?.close();
    await countCpuTime(this.cdp);
    await this.pace(4);
    this.paces.length -= 4;
    await this.pace(RECENT);
    return true;
  }

  /** A browser that died takes the others down, and one that opened pages for some twenty files has grown. */
  newContext(options: BrowserContextOptions): Promise<BrowserContext> {
    // Two at once would both replace the browser.
    return this.oneByOne(() => this.createContext(options));
  }

  private async createContext(options: BrowserContextOptions): Promise<BrowserContext> {
    if (++this.pages > MAX_PAGES && this.browser.contexts().length === 1) await this.browser.close();
    if (!this.browser.isConnected()) await this.renew();
    this.failure = undefined;
    return this.browser.newContext(options);
  }

  /** Repeated before and after every sample: a busy machine slows down both alike, so that it cancels out. */
  async pace(times = 1): Promise<void> {
    const before = await counters(this.browser, this.cdp);
    // Not one by one, since a build in this process holds up every answer; and apart, since only a task that is over counts.
    const expression = `(async () => { for (let left = ${times}; left--; left && (await new Promise((done) => setTimeout(done)))) (${drawList})(); })()`;
    await this.cdp.send("Runtime.evaluate", { expression, awaitPromise: true });
    const ms = ((await counters(this.browser, this.cdp)).TaskDuration - before.TaskDuration) * 1000;
    this.paces.push(...Array.from({ length: times }, () => ms / times));
  }

  get factor(): number {
    return factorOf(this.paces.slice(-RECENT));
  }

  /** All rounds of a step get the same one, in both versions: what differs between them is then the component alone. */
  level(rounds: Sample[]): void {
    const since = Math.min(...rounds.flatMap(({ pacedAt }) => pacedAt ?? [])) - RECENT;
    if (since === Infinity) return;
    const factor = factorOf(this.paces.slice(Math.max(0, since)));
    for (const round of rounds) {
      for (const part of ["total", "script", "layout"] as const) round[part] *= factor / (round.factor ?? factor);
      round.factor = factor;
    }
  }

  async closePages(): Promise<void> {
    const pages = this.browser.contexts().filter((context) => context !== this.pacer);
    await Promise.all(pages.map(close));
  }
}

const factorOf = (paces: number[]) => REFERENCE_MS / usualOf(paces);

/** Time in which other programs hold up the page does not count, except where the system cannot tell. */
const countCpuTime = (cdp: CDPSession) =>
  cdp.send("Performance.enable", { timeDomain: "threadTicks" }).catch(() => cdp.send("Performance.enable"));

type Counters = Record<
  "TaskDuration" | "ScriptDuration" | "LayoutDuration" | "RecalcStyleDuration" | "LayoutCount",
  number
>;

async function counters(browser: Browser, cdp: CDPSession): Promise<Counters> {
  const { metrics } = await untilHung(browser, cdp.send("Performance.getMetrics"), "the page");
  return Object.fromEntries(metrics.map(({ name, value }) => [name, value])) as Counters;
}

// Whoever drives a page finds both here.
export { HangError, withLimit };

const STARTS_OVER =
  "It starts over each time it is done: look for an effect that sets state after every render, or a timer that starts itself again.";
export const CRASHED = "The page crashed twice. Most likely the component needs more memory than a browser gives it.";
type Soon<Result> = Result | Promise<Result>;

/** One loaded bundle. All costs it returns are scaled to the reference device. */
export class Stage {
  private idle = 0;
  scene = 0;
  private made: [source: string, fallbacks: number] = ["[]", 0];
  readonly network: Network;
  private readonly fallout = new Set<string>();
  hasFallbackFonts = false;
  private readonly crash: Promise<never>;
  private fail!: (reason: UserError) => void;

  private constructor(
    readonly page: Page,
    readonly cdp: CDPSession,
    readonly bundle: Bundle,
    readonly device: Device,
  ) {
    this.network = new Network(bundle);
    this.crash = new Promise((_, reject) => (this.fail = (reason) => reject((this.device.failure = reason))));
    page.once("crash", () => {
      this.fail(new UserError(CRASHED, { kind: "render", fix: GROWS }));
      // Else what the browser was asked meanwhile stays without an answer.
      void this.close();
    });
    // `run` reports a crash; before its first call nobody listens yet.
    this.crash.catch(() => {});
  }

  static async open(starting: Soon<Device>, building: Soon<Bundle>, maxBytes = PAGE_BYTES): Promise<Stage> {
    let stage!: Stage;
    const newPage = async () => {
      const device = await starting;
      const permissions = ["clipboard-read", "clipboard-write"];
      const context = await device.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US", permissions });
      // The system also ends an empty page when memory is short.
      const page = await context.newPage().catch(() => context.newPage());
      const cdp = await context.newCDPSession(page);
      // For the whole context, so that a new tab stays offline as well; it may be gone before `close`.
      context.on("page", (popup) => void popup.close().catch(() => {}));
      // Nothing asks the network for anything before the page goes to the bundle.
      await context.routeWebSocket(/.*/, (socket) => stage.network.noteSocket(socket.url()));
      await context.route("**/*", (route) => stage.network.answer(route));
      await page.addInitScript(pageScript());
      await countCpuTime(cdp);
      return { device, page, cdp };
    };
    const [bundle, { device, page, cdp }] = await Promise.all([building, newPage()]);
    stage = new Stage(page, cdp, bundle, device);
    // Only now it gets the process that it keeps.
    device.startPacer();
    // Its scripts run before that.
    await stage.untilHung(page.goto(ORIGIN, { waitUntil: "domcontentloaded", timeout: 0 }), "Loading its code");
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() !== page.mainFrame()) stage.network.noteFrame(request);
    });
    // It ends with an error once the page is closed.
    watchMemory(page, cdp, device.browser, maxBytes, (reason) => stage.fail(reason))
      .then(() => stage.close())
      .catch(() => {});
    // Else "Go back" leads to the empty page before this one.
    await cdp.send("Page.resetNavigationHistory");
    return stage;
  }

  get gaps(): string[] {
    return [...this.network.gaps, ...this.fallout];
  }

  async ready(): Promise<boolean> {
    const isReady = await this.run(() => {
      const poll = (done: (isReady: boolean) => void) =>
        window.__fps.ready || window.__fps.errors.length ? done(window.__fps.ready) : setTimeout(poll, 10, done);
      return new Promise(poll);
    });
    if (!isReady) return false;
    // Playwright's own evaluate would count as a click for the next seconds.
    const fonts = this.run(() => document.fonts.ready.then(() => {}));
    await withLimit(fonts, "loading fonts", FONTS_MS).catch(() => void (this.hasFallbackFonts = true));
    const idle: number[] = [];
    // On Windows the clock of a new process stands still at first, which would count the measuring as work.
    for (let round = 0; round < IDLE_BASELINE.latest && idle.filter(Boolean).length < IDLE_BASELINE.rounds; round++)
      idle.push((await this.busy(() => this.run(() => window.__fps.settle()))).task);
    this.idle = median(idle.slice(-IDLE_BASELINE.rounds));
    await this.animate(false);
    return true;
  }

  /** While measuring, animations stand still: how much of them a step saw would depend on how fast this machine draws. */
  async animate(isLive: boolean): Promise<void> {
    if (isLive) await this.run(() => window.__fps.finishAnimations());
    await this.cdp.send("Animation.setPlaybackRate", { playbackRate: Number(isLive) });
    await this.run((isLive) => {
      window.__fps.isLive = isLive;
      const settled = window.__fps.settle();
      // While frames follow each other without a pause, no step would ever come to its end.
      return isLive ? undefined : settled;
    }, isLive);
  }

  /** Playwright's own evaluate takes several times as long, and a run needs hundreds of calls. */
  async run<Argument, Result>(body: (argument: Argument) => Result, argument?: Argument): Promise<Awaited<Result>> {
    const expression = `(${body})(${JSON.stringify(argument)})`;
    const call = this.cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    const answer = this.untilHung(Promise.race([call, this.crash]), "the page");
    const { result, exceptionDetails } = await answer.catch((error: unknown) => {
      if (this.device.browser.isConnected()) throw error;
      throw new UserError("The browser closed while it measured.", { kind: "setup", fix: "Run it again." });
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  untilHung = <Result>(work: Promise<Result>, what: string) => untilHung(this.device.browser, work, what);

  step(action: Action, scene = 0, size?: Size): Promise<void> {
    return this.run(({ action, scene, size }) => window.__fps.step(action, scene, size), { action, scene, size });
  }

  async cost(work: () => Promise<unknown>): Promise<Sample> {
    // The search for heavy imports starts a new pacer beside this.
    const pace = async () => {
      await this.device.isWarm;
      await this.device.pace();
    };
    // Nobody clicks into a running animation, and without a frame limit it would draw hundreds of frames meanwhile.
    await this.run(() => window.__fps.finishAnimations());
    const pacedAt = this.device.paces.length;
    await pace();
    const { task, script, layout, layouts } = await this.busy(work);
    await pace();
    const { factor } = this.device;
    // Paint and commit only show up in the task total, next to a constant for the measuring itself.
    const total = Math.max(script + layout, task - this.idle);
    return { total: total * factor, script: script * factor, layout: layout * factor, layouts, factor, pacedAt };
  }

  private async busy(work: () => Promise<unknown>) {
    const { browser } = this.device;
    const before = await counters(browser, this.cdp);
    await work();
    const after = await counters(browser, this.cdp);
    const spent = (name: keyof Counters) => (after[name] - before[name]) * 1000;
    const layout = spent("LayoutDuration") + spent("RecalcStyleDuration");
    const layouts = after.LayoutCount - before.LayoutCount;
    return { task: spent("TaskDuration"), script: spent("ScriptDuration"), layout, layouts };
  }

  /** Adds the made-up scenes unless a story file or sidecar already gave whole ones. */
  addScenes(source: string, fallbacks: number): Promise<{ names: string[]; given: boolean; fallbacks: number }> {
    this.made = [source, fallbacks];
    return this.run(([source, fallbacks]) => {
      const { scenes, adapter, overrides } = window.__fps;
      const isComplete = scenes.length > 0;
      if (!isComplete) adapter.addScenes(source, fallbacks);
      const names = scenes.map(({ name }) => name);
      return { names, given: isComplete || !!overrides, fallbacks: isComplete ? 0 : fallbacks };
    }, this.made);
  }

  /** Runs work that never ends and asks the debugger where it is. */
  async stuckAt(work: () => Promise<void>): Promise<{ at?: Location; fix?: string }> {
    const urls = new Map<string, string>();
    this.cdp.on("Debugger.scriptParsed", ({ scriptId, url }) => urls.set(scriptId, url));
    const paused = new Promise<string>((resolve) =>
      this.cdp.once("Debugger.paused", ({ callFrames }) => {
        const places = callFrames.map(
          ({ location: { scriptId, lineNumber, columnNumber = 0 } }) =>
            `${urls.get(scriptId)}:${lineNumber + 1}:${columnNumber + 1}`,
        );
        resolve(places.join("\n"));
      }),
    );
    await this.cdp.send("Debugger.enable");
    // It never ends, or fails only once the page is replaced.
    work().catch(() => {});
    await sleep(HANG_PLACE.afterMs);
    // A page that waits for a request answers not even this.
    const pausing = this.cdp.send("Debugger.pause").then(() => paused);
    // Without a pause there is no place to name, and the finding stands without it.
    const stack = await withLimit(pausing, "the debugger", HANG_PLACE.pauseMs).catch(() => "");
    const at = locateStack(this, stack);
    if (at || !stack) return { at };
    // An effect that sets state each time ends every round, and the pause comes between two of them.
    await this.cdp.send("Debugger.disable");
    // On a busy machine the page may hardly run during one look.
    for (let look = 0; look < HANG_PLACE.looks; look++) {
      const watching = profile(this, () => sleep(HANG_PLACE.watchedMs));
      const seen = await withLimit(watching, "the profiler", HANG_PLACE.profilerMs).catch(() => undefined);
      if (!seen) break;
      if (seen.functions[0]) return { at: seen.functions[0].at, fix: STARTS_OVER };
    }
    return {};
  }

  async takeErrors(step = "that step") {
    const errors = await this.run(() => window.__fps.takeErrors());
    return errors.filter(({ message, stack, isLate, afterAction }) => {
      const at = locateStack(this, stack);
      const place = at ? `${path.basename(at.file)}:${at.line}` : "a library";
      const reason = `maybe since server actions return nothing here, so the number of ${step} is not usable`;
      if (afterAction) this.fallout.add(`${place} throws, ${reason}: ${message}`);
      // A library that stumbles over its own animation once the component is gone does no harm.
      return !afterAction && (!isLate || at);
    });
  }

  close(): Promise<void> {
    return close(this.page.context());
  }

  async reopen(): Promise<Stage> {
    await this.close();
    return this.copyTo(this.device);
  }

  async copyTo(device: Device): Promise<Stage> {
    const fresh = await Stage.open(device, this.bundle);
    await fresh.ready();
    await fresh.addScenes(...this.made);
    fresh.scene = this.scene;
    return fresh;
  }
}

/** Closing a frozen page would wait forever. */
const close = (context: BrowserContext) => withLimit(context.close(), "closing the page", 2000).catch(() => {});
