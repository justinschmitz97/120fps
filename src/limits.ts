import type { Sample } from "./types.js";

// Every number that decides a verdict or a finding. README.md and specs/ name the same ones.

/** Main-thread milliseconds on the reference device (a mid-range phone): one long task, one frame at 120 fps, and what users still feel as instant. */
export const DEFAULT_BUDGETS = { mount: 50, update: 8, interaction: 100 };
/** Times the budget from which on it fails: two runs on a quiet machine can differ by a tenth, and nobody should have to look into that. */
export const OVER_BUDGET = 1.1;
/** Times the budget up to which one run may fail and the next one pass. */
export const CLOSE_CALL = 1.25;
/** Times the budget up to which a number that fails is measured once more, try by try. */
export const RETRIED = [2, 1.5, 1.5];
/** Certain bugs, whatever the numbers say. */
export const ALWAYS_FAILS: string[] = ["error", "hang", "leak", "style-injection"];
/** Beyond, every mount takes seconds and gigabytes. */
export const MAX_NODES = 50_000;
export const HANG_MS = 15_000;
/** ArrayBuffers do not count towards the limit of the heap, and a page without a limit takes the machine with it. */
export const PAGE_BYTES = 1.5e9;
/** Milliseconds from which on once is enough: nobody has to know more precisely how slow that is. */
export const FAR_TOO_SLOW = 2000;
/** The middle half of the rounds lies further apart than that. */
export const ROUGH = { ms: 4, share: 0.4 };
/** One sample against another. */
export const CLEARLY_SLOWER = { times: 1.25, ms: 4 };

/** Next to an old version: less is noise, or nothing that anyone feels. `tiny`: enough from so many times the other side on. */
export const MIN_CHANGE = { ms: 2.5, share: 0.1, tiny: { ms: 1.5, times: 2.5 } };
/** Standard deviations between the two sides; the first is p < 0.01, the second worth a closer look. */
export const CERTAIN = 2.57;
export const SUSPICIOUS = 1.3;
/** From so many rounds on the slowest quarter may be left out. That makes both sides look steadier, so it takes more to be certain. */
export const WITHOUT_SLOWEST = { rounds: 8, times: 1.17 };
/** Times the other side, for components too slow for many rounds. */
export const JUMP = 1.5;
/** What a cause may cost more than before and still be the same. Rendered only three times, the same long list takes one page almost twice as long as the next. */
export const SAME_COST = { times: 1.5, superlinear: 2, ms: 2 };
/** Times each limit of a finding where a version is only asked what comes close to it. */
export const ASKED_CLOSER = 0.6;
/** Times the old number of nodes from which on the change made the page large. */
export const MORE_NODES = 1.1;
/** So few of the old nodes are left that somebody may miss them. */
export const FAR_FEWER = { times: 0.7, nodes: 10 };

/** What a cause has to cost: nobody goes after less than 5 ms in a metric that passes. */
const CAUSE = { share: 0.05, failing: 1, passing: 5 };
/** What a fix has to save to be worth it, in a metric that passes. */
export const relevantMs = (budget: number) => Math.min(10, budget / 4);
/** Causes this close to the dearest one are as good a place to start. */
export const ALMOST_AS_MUCH = 0.75;
/** From this share on, one line or call stands for all the time of a function. */
export const CLEAR_SHARE = 0.4;
/** Of a metric, when a package or a render has to explain what no function does. */
export const NOTABLE_SHARE = 0.25;
/** Of a metric that no cause explains. */
export const UNEXPLAINED = 0.5;
export const LARGE_DOM = 1500;
export const LONG_LIST = 100;
export const THRASHING = { layouts: 10, share: 0.15 };
/** Of a metric in a function that adds style rules. */
export const STYLES_SHARE = 0.1;

/** Growth as a power of the number of items: 1 is even. */
export const FLAT_GROWTH = 0.2;
export const STEEP_GROWTH = { above: 0.35, ms: 20 };
/** Mounts after which something that is left behind each time counts as a leak. */
export const LEAK_CYCLES = 4;
/** Per second without input. */
export const IDLE_LIMIT_MS = 100;
/** Changes of the page per second: half of what a screen shows, far above clocks and tickers. */
export const IDLE_CHANGES = 30;
/** Of its frames in which a loop changes the page. */
export const LOOP_SHARE = 0.9;
export const HEAVY = { bytes: 300_000, ms: 5 };

export interface Costly {
  cost: Sample;
  fails: boolean;
  relevantMs: number;
  /** The total of the fastest round. */
  fastest: number;
}

/** What a cause has to cost in this metric. */
export function limitOf({ cost: { total }, fails, relevantMs, fastest }: Costly): number {
  const least = Math.max(fails ? CAUSE.failing : CAUSE.passing, relevantMs, total * CAUSE.share);
  // Most of a metric that fails counts, however little that is: else a smaller cause would stand in its place.
  if (fails) return Math.min(least, total * UNEXPLAINED);
  // In one that passes, a busy moment must not lift a cause over a limit that it never reaches in a quiet one.
  return (least * total) / fastest;
}
