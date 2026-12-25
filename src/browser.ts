import { existsSync, readFileSync, statSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { unescape } from "node:querystring";
import type { Browser, BrowserContext, CDPSession, Page, Route } from "playwright-core";
import type { Bundle } from "./bundle.js";
import { locateStack } from "./locate.js";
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
];
/** A frame starts as soon as there is something to draw: the same work without waiting for the next 1/60 s. */
const UNLIMITED_FRAMES = [...SCREEN_FRAMES, "--disable-frame-rate-limit", "--disable-gpu-vsync"];
const ORIGIN = "http://localhost";
/** Compiled for Node, so the empty export at the end has to go. */
const pageScript = () =>
  ["page", "fibers"]
    .map((name) => readFileSync(new URL(`./runtime/${name}.js`, import.meta.url), "utf8").replace("export {};", ""))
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

/** `note`: why another browser than the one in `CHROME_PATH` measures. */
async function launch(args: string[]): Promise<{ browser: Browser; note?: string }> {
  // On Windows only the sandbox ends a frozen page together with a browser that was killed.
  const options = { args, chromiumSandbox: process.platform === "win32" };
  const own = process.env.CHROME_PATH;
  let failure = "";
  const noted = (browser: Browser, used: string) => {
    const note = `CHROME_PATH ${own} did not start (${failure}), so ${used} ${browser.version()} measured.`;
    return { browser, note: failure ? note : undefined };
  };
  const attempts = [
    { executablePath: own },
    { channel: "chrome" },
    { channel: "msedge" },
    { executablePath: "/usr/bin/chromium" },
  ];
  for (const [index, attempt] of attempts.entries()) {
    const start = (changed: object) =>
      playwright.chromium.launch({ ...options, ...attempt, ...changed }).catch((error: Error) => {
        // Only the user's own choice is worth a note: the others are guesses at what is installed.
        if (!index && own) failure = error.message.split("\n")[0]!.replace(/^browserType\.launch: /, "");
      });
    const browser = (await start({})) ?? (options.chromiumSandbox && (await start({ chromiumSandbox: false })));
    const used = attempt.channel === "msedge" ? "Edge" : attempt.channel ? "Chrome" : "Chromium";
    // Without the sandbox the first one may have started after all.
    if (browser) return index ? noted(browser, used) : { browser };
  }
  writeSync(2, "No Chromium, Chrome or Edge found. Downloading Chromium once…\n");
  const cli = path.join(path.dirname(createRequire(import.meta.url).resolve("playwright-core/package.json")), "cli.js");
  const { stderr } = spawnSync(process.execPath, [cli, "install", "--only-shell", "chromium"], {
    stdio: ["ignore", 2, "pipe"],
    encoding: "utf8",
  });
  const downloaded = await playwright.chromium.launch({ args }).catch((error) => {
    throw new UserError(
      `Could not start a browser: ${/^Error: .*/m.exec(stderr)?.[0] ?? String(error.message).split("\n")[0]}\nSet CHROME_PATH to a Chrome or Chromium you have, or HTTPS_PROXY to download one through your proxy.`,
    );
  });
  return noted(downloaded, "the downloaded Chromium");
}

/** What the reference device, a mid-range phone, needs for the fixed workload. */
const REFERENCE_MS = 13;

/** A browser and how fast this machine is at the moment, compared with the reference device. */
export class Device {
  private readonly paces: number[] = [];

  private constructor(
    readonly browser: Browser,
    private readonly pacer: Page,
    private readonly cdp: CDPSession,
    readonly note?: string,
  ) {}

  static async start(frames = UNLIMITED_FRAMES): Promise<Device> {
    const { browser, note } = await launch(frames);
    const pacer = await browser.newPage();
    const device = new Device(browser, pacer, await pacer.context().newCDPSession(pacer), note);
    await countCpuTime(device.cdp);
    // The first runs are slower, since nothing is compiled yet.
    for (let run = 0; run < 12; run++) await device.pace();
    return device;
  }

  /** Repeated next to every sample: a machine under load slows down both, so that it cancels out. */
  async pace(): Promise<void> {
    const before = await counters(this.cdp);
    await this.pacer.evaluate(() => {
      const byName = new Map<string, { value: number }>();
      let size = 0;
      for (let index = 0; index < 20_000; index++) {
        const row = { id: index, name: `row ${index % 977}`, value: index * 1.7 };
        byName.set(row.name, row);
        size += JSON.stringify(row).length;
      }
      [...byName.values()].sort((a, b) => a.value - b.value);
      return size;
    });
    this.paces.push(((await counters(this.cdp)).TaskDuration! - before.TaskDuration!) * 1000);
  }

  get factor(): number {
    return REFERENCE_MS / median(this.paces.slice(-5));
  }

  async closePages(): Promise<void> {
    await Promise.all(
      this.browser
        .contexts()
        .filter((context) => context !== this.pacer.context())
        .map(close),
    );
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
  /** How often the browser laid out the page. */
  layouts: number;
}

export class HangError extends Error {}

/** A component can loop forever, and then the page never answers again. */
export async function withLimit<Result>(work: Promise<Result>, what: string, limit = 15_000): Promise<Result> {
  let timer: NodeJS.Timeout;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new HangError(`${what} did not finish within ${limit / 1000} s`)), limit);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

/** One loaded bundle. All costs it returns are scaled to the reference device. */
export class Stage {
  private idle = 0;
  /** The one that is measured. */
  scene = 0;
  private made: [source: string, fallbacks: number] = ["[]", 0];
  readonly requests = new Set<string>();
  /** Everything else that is not part of the project. */
  readonly missing = new Set<string>();
  private isLoaded = false;
  hasFallbackFonts = false;
  private readonly crash: Promise<never>;

  private constructor(
    readonly page: Page,
    readonly cdp: CDPSession,
    readonly bundle: Bundle,
    readonly device: Device,
  ) {
    const message = "The page crashed. Most likely the component needs more memory than a browser gives it.";
    this.crash = new Promise((_, reject) => page.once("crash", () => reject(new UserError(message))));
    // `run` reports a crash; before its first call nobody listens yet.
    this.crash.catch(() => {});
  }

  static async open(device: Device, bundle: Bundle): Promise<Stage> {
    const context = await device.browser.newContext({
      viewport: { width: 1280, height: 800 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const stage = new Stage(page, cdp, bundle, device);
    await page.addInitScript(pageScript());
    // For the whole context, so that a new tab stays offline as well; it may be gone before `close`.
    context.on("page", (popup) => void popup.close().catch(() => {}));
    await context.routeWebSocket(/.*/, (socket) => void stage.missing.add(new URL(socket.url()).host));
    await context.route("**/*", (route) => stage.answer(route));
    await countCpuTime(cdp);
    await page.goto(ORIGIN, { waitUntil: "domcontentloaded" });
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
    const asset = isOwn ? readAsset(this.bundle, pathname) : undefined;
    if (asset) {
      const contentType = CONTENT_TYPES[path.extname(pathname)] ?? "application/octet-stream";
      return route.fulfill({ contentType, body: Buffer.from(asset) });
    }
    // Data requests stay open: the component shows its loading state instead of choking on a made-up answer.
    if (/^(fetch|xhr)$/.test(type))
      return void this.requests.add(`${request.method()} ${isOwn ? pathname : href.split("?")[0]}`);
    if (/^(image|font|stylesheet|script|eventsource)$/.test(type)) this.missing.add(isOwn ? pathname : host);
    if (type === "image") return route.fulfill({ contentType: "image/gif", body: PIXEL });
    const headers = { "Access-Control-Allow-Origin": "*" };
    return route.fulfill({ status: 404, contentType: "application/json", body: "null", headers });
  }

  /** Waits for the bundle to evaluate; resolves false when it threw instead. */
  async ready(): Promise<boolean> {
    const isReady = await this.run(() => {
      const poll = (done: (isReady: boolean) => void) =>
        window.__fps.ready || window.__fps.errors.length ? done(window.__fps.ready) : setTimeout(poll, 10, done);
      return new Promise(poll);
    });
    if (!isReady) return false;
    const fonts = this.page.evaluate(() => document.fonts.ready.then(() => {}));
    await withLimit(fonts, "loading fonts", 2000).catch(() => void (this.hasFallbackFonts = true));
    const idle = [];
    for (let round = 0; round < 7; round++)
      idle.push((await this.busy(() => this.run(() => window.__fps.settle()))).task);
    this.idle = median(idle);
    await this.animate(false);
    return true;
  }

  /** While measuring, animations stand still: how much of them a step saw would depend on how fast this machine draws. */
  async animate(isLive: boolean): Promise<void> {
    await this.cdp.send("Animation.setPlaybackRate", { playbackRate: Number(isLive) });
    await this.run((isLive) => {
      window.__fps.isLive = isLive;
      return window.__fps.settle();
    }, isLive);
  }

  /** Playwright's own evaluate takes several times as long, and a run needs hundreds of calls. */
  async run<Argument, Result>(body: (argument: Argument) => Result, argument?: Argument): Promise<Awaited<Result>> {
    const expression = `(${body})(${JSON.stringify(argument)})`;
    const call = this.cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    const { result, exceptionDetails } = await withLimit(Promise.race([call, this.crash]), "the page");
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  step(action: Parameters<Fps["step"]>[0], scene = 0, size?: Parameters<Fps["step"]>[2]): Promise<void> {
    return this.run(({ action, scene, size }) => window.__fps.step(action, scene, size), { action, scene, size });
  }

  async cost(work: () => Promise<unknown>): Promise<Sample> {
    await this.device.pace();
    // Nobody clicks into a running animation, and without a frame limit it would draw hundreds of frames meanwhile.
    await this.run(() => window.__fps.finishAnimations());
    const { factor } = this.device;
    const { task, script, layout, layouts } = await this.busy(work);
    // Paint and commit only show up in the task total, next to a constant for the measuring itself.
    const total = Math.max(script + layout, task - this.idle);
    return { total: total * factor, script: script * factor, layout: layout * factor, layouts };
  }

  private async busy(work: () => Promise<unknown>) {
    const before = await counters(this.cdp);
    await work();
    const after = await counters(this.cdp);
    const spent = (name: string) => (after[name]! - before[name]!) * 1000;
    return {
      task: spent("TaskDuration"),
      script: spent("ScriptDuration"),
      layout: spent("LayoutDuration") + spent("RecalcStyleDuration"),
      layouts: after.LayoutCount! - before.LayoutCount!,
    };
  }

  /** Adds the made-up scenes unless a story file or sidecar already gave whole ones. */
  addScenes(source: string, fallbacks: number): Promise<{ names: string[]; given: boolean; fallbacks: number }> {
    this.made = [source, fallbacks];
    return this.run(([source, fallbacks]) => {
      const { scenes, adapter, overrides } = window.__fps;
      const isComplete = scenes.length > 0;
      if (!isComplete) adapter.addScenes(source, fallbacks);
      return {
        names: scenes.map((scene) => scene.name),
        given: isComplete || !!overrides,
        fallbacks: isComplete ? 0 : fallbacks,
      };
    }, this.made);
  }

  /** Runs work that never ends and asks the debugger where it is. */
  async stuckAt(work: () => Promise<void>): Promise<Location | undefined> {
    const urls = new Map<string, string>();
    this.cdp.on("Debugger.scriptParsed", ({ scriptId, url }) => urls.set(scriptId, url));
    const paused = new Promise<string>((resolve) =>
      this.cdp.once("Debugger.paused", ({ callFrames }) => {
        const places = callFrames.map(({ location }) => {
          const { scriptId, lineNumber, columnNumber = 0 } = location;
          return `${urls.get(scriptId)}:${lineNumber + 1}:${columnNumber + 1}`;
        });
        resolve(places.join("\n"));
      }),
    );
    await this.cdp.send("Debugger.enable");
    // It never ends, or fails only once the page is replaced.
    work().catch(() => {});
    await new Promise((done) => setTimeout(done, 1500));
    await this.cdp.send("Debugger.pause");
    // Without a pause there is no place to name, and the finding stands without it.
    return locateStack(this, await withLimit(paused, "the debugger", 3000).catch(() => ""));
  }

  async takeErrors() {
    const errors = await this.run(() => window.__fps.takeErrors());
    // A library that stumbles over its own animation once the component is gone does no harm.
    return errors
      .filter(({ isLate, stack }) => !isLate || locateStack(this, stack))
      .map((error) => ({ ...error, message: error.message.trim().replace(/\s+/g, " ") }));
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

/** Closing a frozen page would wait forever. */
const close = (context: BrowserContext) => withLimit(context.close(), "closing the page", 2000).catch(() => {});

export function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function readAsset({ assets, publicDir }: Bundle, pathname: string): string | Uint8Array | undefined {
  const name = unescape(pathname);
  const file = path.join(publicDir, name);
  return assets.get(name) ?? (existsSync(file) && statSync(file).isFile() ? readFileSync(file) : undefined);
}
