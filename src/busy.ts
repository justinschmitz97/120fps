import { cpus } from "node:os";
import type { Browser } from "playwright-core";
import { withLimit } from "./hang.js";

/** Milliseconds of all processors together, `own`: of this process and its browser. */
interface Used {
  all: number;
  idle: number;
  own: number;
}

const LIMIT_MS = 5000;

async function usedSoFar(browser: Browser): Promise<Used> {
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  await session.detach();
  const { user, system } = process.cpuUsage();
  const times = cpus().map((one) => one.times);
  return {
    all: times.reduce((sum, { user, nice, sys, idle, irq }) => sum + user + nice + sys + idle + irq, 0),
    idle: times.reduce((sum, { idle }) => sum + idle, 0),
    own: (user + system) / 1000 + processInfo.reduce((sum, { cpuTime }) => sum + cpuTime * 1000, 0),
  };
}

/** Starts to watch; the result tells which share of the processors other programs have taken since then. */
export async function watchOthers(device: { browser: Browser }): Promise<() => Promise<number>> {
  // A browser that died or is held up says so elsewhere.
  const ask = () => withLimit(usedSoFar(device.browser), "the browser", LIMIT_MS).catch(() => undefined);
  const first = await ask();
  return async () => {
    const now = await ask();
    if (!first || !now) return 0;
    const since = (key: keyof Used) => now[key] - first[key];
    // One that was replaced meanwhile starts at zero.
    return (since("all") - since("idle") - Math.max(0, since("own"))) / since("all");
  };
}
