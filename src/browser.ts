import { existsSync, readFileSync, writeSync } from "node:fs";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import path from "node:path";
import { unescape } from "node:querystring";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import type { Browser, BrowserContext, BrowserContextOptions, CDPSession, Page, Route } from "playwright-core";
import type { Bundle } from "./bundle.js";
import { isFile } from "./env.js";
import { locateStack } from "./locate.js";
import { setupName } from "./project.js";
import type { Page as Fps } from "./runtime/page.js";
import { UserError, type Location } from "./types.js";
// `import … from` would first scan these megabytes for exports.
import playwright = require("playwright-core");

export const SCREEN_FRAMES = [
  // A component that never stops allocating would take all memory of this machine.
  "--js-flags=--max-old-space-size=2048",
  // An installed Chrome or Edge would contact its maker's servers in the background.
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  // Nobody is there to start a video or to allow the camera, and the real one is never used.
  "--autoplay-policy=no-user-gesture-required",
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
];
/** A frame starts as soon as there is something to draw: the same work without waiting for the next 1/60 s. */
const UNLIMITED_FRAMES = [...SCREEN_FRAMES, "--disable-frame-rate-limit", "--disable-gpu-vsync"];
const ORIGIN = "http://localhost";
/** Only the headless shell obeys the switch above. An installed browser would ask the servers for this machine's address. */
const WITHOUT_ICE = `const { RTCPeerConnection: Peer = Object } = window;
window.RTCPeerConnection = window.webkitRTCPeerConnection = class RTCPeerConnection extends Peer {
  constructor(config) { super({ ...config, iceServers: [] }); }
  setConfiguration(config) { super.setConfiguration({ ...config, iceServers: [] }); }
  async addIceCandidate() {}
};`;
/** Compiled for Node, so the empty export at the end has to go. */
const pageScript = () =>
  ["page", "fibers"]
    .map((name) => readFileSync(new URL(`./runtime/${name}.js`, import.meta.url), "utf8").replace("export {};", ""))
    .concat(WITHOUT_ICE)
    .map((code) => `(() => {${code}\n})();`)
    .join("\n");
/** What Chrome insists on; it recognizes pictures and fonts by itself. */
const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".wasm": "application/wasm",
};
const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
/** A WAV file of 50 ms of silence, in place of videos and sounds that are not there. */
const SILENCE = Buffer.concat([
  Buffer.from("UklGRrQBAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YZABAAA=", "base64"),
  Buffer.alloc(400, 128),
]);

type LaunchOptions = Parameters<typeof playwright.chromium.launch>[0];
/** `note`: why another browser than the one in `CHROME_PATH` measures. */
async function launch(args: string[]): Promise<{ browser: Browser; note?: string }> {
  const own = process.env.CHROME_PATH;
  /** Why the one in it did not start. */
  let failure = "";
  const start = async (used: string, options: LaunchOptions) => {
    const browser = await playwright.chromium.launch({ args, ...options });
    return { browser, note: failure && `${failure}, so ${used} ${browser.version()} measured.` };
  };
  const attempts: [used: string, options: LaunchOptions][] = [
    ["", { executablePath: own }],
    ["Chrome", { channel: "chrome" }],
    ["Edge", { channel: "msedge" }],
    ...CHROMIUM_PATHS.filter(existsSync).map((executablePath): [string, object] => ["Chromium", { executablePath }]),
  ];
  for (const [used, options] of attempts)
    try {
      if (process.platform !== "win32") return await start(used, options);
      // On Windows only the sandbox ends a frozen page together with a browser that was killed.
      return await start(used, { ...options, chromiumSandbox: true }).catch(() => start(used, options));
    } catch (error) {
      // Only the user's own choice is worth a note: the others are guesses at what is installed.
      if (own) failure ||= `CHROME_PATH ${own} did not start (${causeOf(error as Error)})`;
    }
  const problem = await download();
  return start("the downloaded Chromium", {}).catch((error: Error) => {
    const isAlpine = existsSync("/etc/alpine-release");
    // The exact version: another one would fetch another browser.
    const { version } = createRequire(import.meta.url)(PLAYWRIGHT);
    const install = isAlpine ? "apk add chromium" : `npx playwright-core@${version} install-deps chromium`;
    const fix =
      process.platform === "linux" && !problem
        ? `Add the system libraries the browser needs, as root: ${install}`
        : "Set CHROME_PATH to a Chrome or Chromium you have, or HTTPS_PROXY to download one through your proxy.";
    const reason = [failure, problem ?? causeOf(error)].filter(Boolean).join(". ");
    throw new UserError(`Could not start a browser: ${reason}`, { kind: "setup", fix });
  });
}

const CHROMIUM_PATHS = [
  ...["/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"],
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  path.join(process.env.LOCALAPPDATA ?? "", "Chromium/Application/chrome.exe"),
];

const PLAYWRIGHT = createRequire(import.meta.url).resolve("playwright-core/package.json");
const causeOf = ({ message }: Error) =>
  /error while loading shared libraries: .*/.exec(message)?.[0] ??
  message.replace(/^browserType\.launch: \s*/, "").split("\n")[0]!;

/** Returns what went wrong. The installer's own output is one line per percent and mirror. */
async function download(): Promise<string | undefined> {
  let state = "No Chromium, Chrome or Edge found. Downloading Chromium once";
  const show = () => writeSync(2, process.stderr.isTTY ? `\r\x1b[K${state}…` : `${state}…\n`);
  show();
  const cli = path.join(path.dirname(PLAYWRIGHT), "cli.js");
  const installer = spawn(process.execPath, [cli, "install", "--only-shell", "chromium"], { stdio: "pipe" });
  // The run may end before the download does.
  process.once("exit", () => installer.kill());
  installer.stdout.on("data", (text) => {
    const [, percent, size] = /.*\b(\d+)% of ([\d.]+ \w+)/s.exec(text) ?? [];
    if (percent) state = percent === "100" ? "Unpacking Chromium" : `Downloading Chromium: ${percent}% of ${size}`;
  });
  let errors = "";
  installer.stderr.on("data", (text) => (errors += text));
  const progress = setInterval(show, 4000);
  await once(installer, "close");
  clearInterval(progress);
  return /^Error: (.*)/m.exec(errors)?.[1];
}

const MAX_PAGES = 60;
/** ArrayBuffers do not count towards the limit of the heap, and a page without a limit takes the machine with it. */
const PAGE_BYTES = 1.5e9;

/** What the reference device, a mid-range phone, needs for the fixed workload. */
const REFERENCE_MS = 13;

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

/** A browser and how fast this machine is at the moment, compared with the reference device. */
export class Device {
  private readonly paces: number[] = [];
  browser!: Browser;
  private pacer!: BrowserContext;
  private cdp!: CDPSession;
  note?: string;
  /** Why the last page is gone; what was cut off by it only says that it is. */
  failure?: UserError;
  private pages = 0;
  /** The first runs are slower, since nothing is compiled yet. Pages can load meanwhile. */
  isWarm!: Promise<boolean>;

  private constructor(private readonly frames: string[]) {}

  static start(frames = UNLIMITED_FRAMES): Promise<Device> {
    return new Device(frames).renew();
  }

  private async renew(): Promise<Device> {
    Object.assign(this, await launch(this.frames), { pages: 0 });
    this.pacer = await this.browser.newContext();
    this.isWarm = this.warmUp();
    // Whoever measures waits for it; a run may end before that.
    this.isWarm.catch(() => {});
    return this;
  }

  private async warmUp(): Promise<boolean> {
    this.cdp = await this.pacer.newCDPSession(await this.pacer.newPage());
    await countCpuTime(this.cdp);
    for (let run = 0; run < 12; run++) await this.pace();
    return true;
  }

  /** A browser that died takes the others down, and one that opened pages for some twenty files has grown. */
  async newContext(options: BrowserContextOptions): Promise<BrowserContext> {
    if (++this.pages > MAX_PAGES && this.browser.contexts().length === 1) await this.browser.close();
    if (!this.browser.isConnected()) await this.renew();
    this.failure = undefined;
    return this.browser.newContext(options);
  }

  /** Repeated after every sample: a busy machine slows down both alike, so that it cancels out. */
  async pace(): Promise<void> {
    const before = await counters(this.cdp);
    await this.cdp.send("Runtime.evaluate", { expression: `(${drawList})()` });
    this.paces.push(((await counters(this.cdp)).TaskDuration! - before.TaskDuration!) * 1000);
  }

  /** The mean, since short bursts of other programs reach the samples in between as well. */
  get factor(): number {
    const recent = this.paces.slice(-8);
    return (REFERENCE_MS * recent.length) / recent.reduce((sum, ms) => sum + ms, 0);
  }

  async closePages(): Promise<void> {
    const pages = this.browser.contexts().filter((context) => context !== this.pacer);
    await Promise.all(pages.map(close));
  }
}

/** Time in which other programs hold up the page does not count, except where the system cannot tell. */
const countCpuTime = (cdp: CDPSession) =>
  cdp.send("Performance.enable", { timeDomain: "threadTicks" }).catch(() => cdp.send("Performance.enable"));

async function counters(cdp: CDPSession): Promise<Record<string, number>> {
  const { metrics } = await withLimit(cdp.send("Performance.getMetrics"), "the page");
  return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
}

/** Main-thread milliseconds on the reference device. */
export interface Sample {
  total: number;
  script: number;
  layout: number;
  layouts: number;
}

export class HangError extends Error {}

/** A component can loop forever, and then the page never answers again. */
export async function withLimit<Result>(work: Promise<Result>, what: string, limit = 15_000): Promise<Result> {
  const { promise: expired, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new HangError(`${what} did not finish within ${limit / 1000} s`)), limit);
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

export const CRASHED = "The page crashed twice. Most likely the component needs more memory than a browser gives it.";
const GROWS = "Look for a list, buffer or cache that grows with every render or timer.";
/** A part of a path that no person would write. */
const SECRET = /(?<=\/)(?=[^/]*\d)(?=[^/]*[a-z])(?![^/]*\.[a-z]\w{1,4}(\/|$))[^/]{20,}/gi;

const listed = (what: string, found: Set<string>) => {
  const names = [...found];
  const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
  return names.length ? [`${what}: ${names.slice(0, 3).join(", ")}${more}.`] : [];
};

type Soon<Result> = Result | Promise<Result>;

/** One loaded bundle. All costs it returns are scaled to the reference device. */
export class Stage {
  private idle = 0;
  scene = 0;
  private made: [source: string, fallbacks: number] = ["[]", 0];
  readonly requests = new Set<string>();
  /** Everything else that is not part of the project. */
  readonly missing = new Set<string>();
  private readonly fallout = new Set<string>();
  private isLoaded = false;
  hasFallbackFonts = false;
  private readonly crash: Promise<never>;
  private fail!: (reason: UserError) => void;

  private constructor(
    readonly page: Page,
    readonly cdp: CDPSession,
    readonly bundle: Bundle,
    readonly device: Device,
  ) {
    this.crash = new Promise((_, reject) => (this.fail = (reason) => reject((this.device.failure = reason))));
    page.once("crash", () => {
      this.fail(new UserError(CRASHED, { kind: "render", fix: GROWS }));
      // Else what the browser was asked meanwhile stays without an answer.
      void this.close();
    });
    // `run` reports a crash; before its first call nobody listens yet.
    this.crash.catch(() => {});
  }

  /** Browser, page and bundle get ready side by side. */
  static async open(starting: Soon<Device>, building: Soon<Bundle>, maxBytes = PAGE_BYTES): Promise<Stage> {
    const newPage = async () => {
      const device = await starting;
      const permissions = ["clipboard-read", "clipboard-write"];
      const context = await device.newContext({ viewport: { width: 1280, height: 800 }, permissions });
      const page = await context.newPage();
      return { device, context, page, cdp: await context.newCDPSession(page) };
    };
    const [bundle, { device, context, page, cdp }] = await Promise.all([building, newPage()]);
    const stage = new Stage(page, cdp, bundle, device);
    await page.addInitScript(pageScript());
    // For the whole context, so that a new tab stays offline as well; it may be gone before `close`.
    context.on("page", (popup) => void popup.close().catch(() => {}));
    await context.routeWebSocket(/.*/, (socket) => void stage.missing.add(new URL(socket.url()).host));
    await context.route("**/*", (route) => stage.answer(route));
    await countCpuTime(cdp);
    await page.goto(ORIGIN, { waitUntil: "domcontentloaded" });
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() !== page.mainFrame())
        stage.missing.add(request.url().split("?")[0]!.replace(ORIGIN, "").replace(SECRET, "…"));
    });
    // It ends with an error once the page is closed.
    stage.watchMemory(maxBytes).catch(() => {});
    // Else "Go back" leads to the empty page before this one.
    await cdp.send("Page.resetNavigationHistory");
    return stage;
  }

  private async answer(route: Route): Promise<void> {
    const request = route.request();
    const type = request.resourceType();
    const { origin, host, pathname, href } = new URL(request.url());
    const isOwn = origin === ORIGIN;
    if (request.isNavigationRequest()) {
      // Any later one comes from a link, a new tab or an iframe: 204 keeps the page as it is.
      if (this.isLoaded) return route.fulfill({ status: 204 });
      this.isLoaded = true;
      const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "credentialless" };
      return route.fulfill({ contentType: "text/html", body: this.bundle.html, headers });
    }
    const name = unescape(pathname);
    const file = path.join(this.bundle.publicDir, name);
    const asset = isOwn && (this.bundle.assets.get(name) ?? (isFile(file) && readFileSync(file)));
    if (asset) {
      const contentType = CONTENT_TYPES[path.extname(pathname)] ?? "application/octet-stream";
      // Without the header Chrome does not start a worker under the policy of the page.
      const headers = { "Cross-Origin-Embedder-Policy": "credentialless" };
      return route.fulfill({ contentType, body: Buffer.from(asset), headers });
    }
    // Data requests stay open: the component shows its loading state instead of choking on a made-up answer.
    const address = (isOwn ? pathname : href.split("?")[0]!).replace(SECRET, "…");
    if (/^(fetch|xhr)$/.test(type)) return void this.requests.add(`${request.method()} ${address}`);
    if (/^(image|media|font|stylesheet|script|eventsource|ping)$/.test(type)) this.missing.add(isOwn ? address : host);
    if (type === "image") return route.fulfill({ contentType: "image/gif", body: PIXEL });
    if (type === "media") return route.fulfill({ contentType: "audio/wav", body: SILENCE });
    const headers = { "Access-Control-Allow-Origin": "*" };
    return route.fulfill({ status: 404, contentType: "application/json", body: "null", headers });
  }

  private async watchMemory(maxBytes: number): Promise<void> {
    let isCollected = false;
    while (!this.page.isClosed()) {
      const heap = this.cdp
        .send("Runtime.getHeapUsage")
        .then((size) => size.usedSize + size.embedderHeapUsedSize + size.backingStorageSize);
      // While a script runs, the page itself does not answer.
      const answer = await Promise.race([heap, sleep(700)]);
      const bytes = answer ?? (await Promise.race([heap, largestProcess(this.device.browser)]));
      // Until somebody collects it, what earlier mounts left behind counts as well.
      const mayShrink = !isCollected && bytes < maxBytes * 1.5;
      isCollected = bytes > maxBytes;
      if (isCollected && mayShrink) await Promise.race([this.cdp.send("HeapProfiler.collectGarbage"), sleep(1000)]);
      else if (isCollected) {
        this.fail(new UserError(`It takes more than ${maxBytes / 1e9} GB of memory.`, { kind: "render", fix: GROWS }));
        // A page in a loop would not close.
        await this.cdp.send("Runtime.terminateExecution");
        return this.close();
      }
      await sleep(250);
    }
  }

  /** What the component asked for and did not get. */
  get gaps(): string[] {
    return [
      ...listed(`No network here. To measure with data, stub fetch in ${setupName(this.bundle)} for`, this.requests),
      ...listed("Not in the project and no network here, so what these show or do is missing", this.missing),
      ...this.fallout,
    ];
  }

  /** Waits for the bundle to evaluate; resolves false when it threw instead. */
  async ready(): Promise<boolean> {
    const isReady = await this.run(() => {
      const poll = (done: (isReady: boolean) => void) =>
        window.__fps.ready || window.__fps.errors.length ? done(window.__fps.ready) : setTimeout(poll, 10, done);
      return new Promise(poll);
    });
    if (!isReady) return false;
    // Playwright's own evaluate would count as a click for the next seconds.
    const fonts = this.run(() => document.fonts.ready.then(() => {}));
    await withLimit(fonts, "loading fonts", 2000).catch(() => void (this.hasFallbackFonts = true));
    const idle: number[] = [];
    // On Windows the clock of a new process stands still at first, which would count the measuring as work.
    for (let round = 0; round < 60 && idle.filter(Boolean).length < 7; round++)
      idle.push((await this.busy(() => this.run(() => window.__fps.settle()))).task);
    this.idle = median(idle.slice(-7));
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
    const answer = withLimit(Promise.race([call, this.crash]), "the page");
    const { result, exceptionDetails } = await answer.catch((error: unknown) => {
      if (this.device.browser.isConnected()) throw error;
      throw new UserError("The browser closed while it measured.", { kind: "setup", fix: "Run it again." });
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  step(action: Parameters<Fps["step"]>[0], scene = 0, size?: Parameters<Fps["step"]>[2]): Promise<void> {
    return this.run(({ action, scene, size }) => window.__fps.step(action, scene, size), { action, scene, size });
  }

  async cost(work: () => Promise<unknown>): Promise<Sample> {
    await this.device.isWarm;
    // Nobody clicks into a running animation, and without a frame limit it would draw hundreds of frames meanwhile.
    await this.run(() => window.__fps.finishAnimations());
    const { task, script, layout, layouts } = await this.busy(work);
    await this.device.pace();
    const { factor } = this.device;
    // Paint and commit only show up in the task total, next to a constant for the measuring itself.
    const total = Math.max(script + layout, task - this.idle);
    return { total: total * factor, script: script * factor, layout: layout * factor, layouts };
  }

  private async busy(work: () => Promise<unknown>) {
    const before = await counters(this.cdp);
    await work();
    const after = await counters(this.cdp);
    const spent = (name: string) => (after[name]! - before[name]!) * 1000;
    const layout = spent("LayoutDuration") + spent("RecalcStyleDuration");
    const layouts = after.LayoutCount! - before.LayoutCount!;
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
  async stuckAt(work: () => Promise<void>): Promise<Location | undefined> {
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
    await sleep(1500);
    await this.cdp.send("Debugger.pause");
    // Without a pause there is no place to name, and the finding stands without it.
    return locateStack(this, await withLimit(paused, "the debugger", 3000).catch(() => ""));
  }

  async takeErrors() {
    const errors = await this.run(() => window.__fps.takeErrors());
    return errors.filter(({ message, stack, isLate, afterAction }) => {
      const at = locateStack(this, stack);
      const place = at ? `${path.basename(at.file)}:${at.line}` : "a library";
      const reason = "maybe since server actions return nothing here, so that step's number is not usable";
      if (afterAction) this.fallout.add(`${place} throws, ${reason}: ${message}`);
      // A library that stumbles over its own animation once the component is gone does no harm.
      return !afterAction && (!isLate || at);
    });
  }

  close(): Promise<void> {
    return close(this.page.context());
  }

  /** The same on a new page, for one that is stuck or worn out. */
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

async function largestProcess(browser: Browser): Promise<number> {
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  const isWindows = process.platform === "win32";
  const [command, ...args] = isWindows ? ["tasklist", "/fo", "csv", "/nh"] : ["ps", "-A", "-o", "pid=", "-o", "rss="];
  // Without `ps`, as in a slim container, only the page's own answer counts.
  const { stdout } = await promisify(execFile)(command!, args).catch(() => ({ stdout: "" }));
  return Math.max(...processInfo.map(({ id }) => bytesOf(id, stdout)));
}

/** From a row like `"chrome.exe","123","Console","1","456.789 K"` or `  123 456789`. */
export function bytesOf(id: number, rows: string): number {
  const [, size = "0"] = new RegExp(`(?:^ *|",")${id}\\b.*?([\\d.,\\p{Zs}]+)( K"\\s*)?$`, "mu").exec(rows) ?? [];
  return Number(size.replace(/\D/g, "")) * 1024;
}

/** Closing a frozen page would wait forever. */
const close = (context: BrowserContext) => withLimit(context.close(), "closing the page", 2000).catch(() => {});

export function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
