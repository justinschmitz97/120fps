import { availableParallelism, cpus } from "node:os";
import type { Browser } from "playwright-core";
import { HANG_MS, HUNG } from "./limits.js";
import { noteProgress } from "./progress.js";

export class HangError extends Error {}

/** A component can loop forever, and then the page never answers again. */
export async function withLimit<Result>(work: Promise<Result>, what: string, limit = HANG_MS): Promise<Result> {
  const { promise: expired, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new HangError(`${what} did not finish within ${limit / 1000} s`)), limit);
  return Promise.race([work, expired]).finally(() => {
    clearTimeout(timer);
    noteProgress();
  });
}

/** Milliseconds, all since the page was asked. `used`: of a processor by the page, `idle`: by nobody, of `all` there were. */
interface Spent {
  passed: number;
  used: number;
  idle: number;
  all: number;
}

/** The clock says little on a busy machine, where a page may wait longer for a processor than it works. */
export function isHung({ passed, used, idle, all }: Spent): boolean {
  if (passed < HANG_MS) return false;
  // Not busy although it could be: what it waits for does not come.
  const isWaiting = used < passed * HUNG.working && idle > all * HUNG.free;
  return isWaiting || used >= HANG_MS * HUNG.computed || passed >= HUNG.latestMs;
}

/** What the page is asked, for as long as it is only slow. */
export async function untilHung<Result>(browser: Browser, work: Promise<Result>, what: string): Promise<Result> {
  const { promise: hung, reject } = Promise.withResolvers<never>();
  const start = performance.now();
  let first: Processors | undefined;
  let isOver = false;
  const look = async () => {
    const now = await processors(browser);
    // One that names no page would count all that a page has ever used.
    if (now.pages.size) first ??= now;
    const passed = performance.now() - start;
    const spent = first && now.pages.size ? spentBetween(first, now, passed) : { used: 0, idle: 0, all: passed };
    if (isHung({ passed, ...spent })) return reject(new HangError(`${what} did not finish within ${HANG_MS / 1000} s`));
    if (!isOver) timer = setTimeout(look, first === now ? HANG_MS - LOOK_MS : LOOK_MS);
  };
  // Nearly every answer comes before the first look, which costs one of its own.
  let timer = setTimeout(look, LOOK_MS);
  return Promise.race([work, hung]).finally(() => {
    isOver = true;
    clearTimeout(timer);
    noteProgress();
  });
}

const LOOK_MS = 1000;

interface Processors {
  /** Seconds each page has used, by its process. */
  pages: Map<number, number>;
  idle: number;
}

async function processors(browser: Browser): Promise<Processors> {
  const idle = cpus().reduce((sum, { times }) => sum + times.idle, 0);
  const asked = browser.newBrowserCDPSession().then(async (session) => {
    const { processInfo } = await session.send("SystemInfo.getProcessInfo");
    await session.detach();
    return processInfo.filter(({ type }) => type === "renderer");
  });
  // A browser that died says so elsewhere, and one that is held up as well cannot tell.
  const late = new Promise<never[]>((done) => setTimeout(done, 5 * LOOK_MS, []));
  const pages = await Promise.race([asked.catch(() => []), late]);
  return { pages: new Map(pages.map(({ id, cpuTime }) => [id, cpuTime])), idle };
}

/** Nobody says which process has the page, but the others have nothing to do for so long. */
function spentBetween(first: Processors, now: Processors, passed: number): Omit<Spent, "passed"> {
  const each = [...now.pages].map(([id, seconds]) => (seconds - (first.pages.get(id) ?? 0)) * 1000);
  return { used: Math.max(0, ...each), idle: now.idle - first.idle, all: passed * availableParallelism() };
}
