import { cpus } from "node:os";
import type { Browser } from "playwright-core";
import { withLimit } from "./hang.js";

/** Milliseconds of all processors together, `own`: of this process and its browsers. */
interface Used {
  all: number;
  idle: number;
  own: number;
}

const LIMIT_MS = 5000;
/** A page that is closed takes what it used with it. */
const LOOK_MS = 100;

/** Starts to watch; the result tells which share of the processors other programs have taken since then. */
export async function watchOthers(device: { browser: Browser }): Promise<() => Promise<number>> {
  const processes = new Map<number, number>();
  const look = async (): Promise<Used> => {
    const session = await device.browser.newBrowserCDPSession();
    const { processInfo } = await session.send("SystemInfo.getProcessInfo");
    await session.detach();
    for (const { id, cpuTime } of processInfo) processes.set(id, cpuTime * 1000);
    const { user, system } = process.cpuUsage();
    const times = cpus().map((one) => one.times);
    return {
      all: times.reduce((sum, { user, nice, sys, idle, irq }) => sum + user + nice + sys + idle + irq, 0),
      idle: times.reduce((sum, { idle }) => sum + idle, 0),
      own: (user + system) / 1000 + [...processes.values()].reduce((sum, ms) => sum + ms, 0),
    };
  };
  // A browser that died or is held up says so elsewhere.
  const ask = () => withLimit(look(), "the browser", LIMIT_MS).catch(() => undefined);
  const first = await ask();
  const timer = setInterval(ask, LOOK_MS).unref();
  return async () => {
    clearInterval(timer);
    const now = await ask();
    if (!first || !now) return 0;
    const since = (key: keyof Used) => now[key] - first[key];
    return Math.max(0, since("all") - since("idle") - since("own")) / since("all");
  };
}
