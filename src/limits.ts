import type { MetricKind, Sample } from "./types.js";

// Every number that decides a verdict or a finding. docs/reference.md and specs/ name the same ones.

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
export const TOO_LONG = `takes over ${HANG_MS / 1000} s`;
/** Shares: of that time in which it computed, of the time below which it only waits, of the processors that are free meanwhile. After the last one nobody waits any longer. */
export const HUNG = { computed: 0.9, working: 0.2, free: 0.1, latestMs: 60_000 };
/** ArrayBuffers do not count towards the limit of the heap, and a page without a limit takes the machine with it. */
export const PAGE_BYTES = 1.5e9;
/** Milliseconds from which on once is enough: nobody has to know more precisely how slow that is. */
export const FAR_TOO_SLOW = 2000;
/** The middle half of the rounds lies further apart than that. */
export const ROUGH = { ms: 4, share: 0.4 };
/** From this share of the processors in use by other programs on, numbers scatter visibly more than on a quiet machine. */
export const BUSY_SHARE = 0.7;
/** One sample against another. */
export const CLEARLY_SLOWER = { times: 1.25, ms: 4 };

/** Next to an old version: less is noise, or nothing that anyone feels. `tiny`: enough from so many times the other side on. */
export const MIN_CHANGE = { ms: 2.5, share: 0.1, tiny: { ms: 1.5, times: 2.5 } };
/** Standard deviations between the two sides; the first is p < 0.01, the second worth a closer look. */
export const CERTAIN = 2.57;
export const SUSPICIOUS = 1.3;
/** From so many rounds on the slowest quarter may be left out. That makes both sides look steadier, so it takes more to be certain. */
export const WITHOUT_SLOWEST = { rounds: 8, share: 0.25, times: 1.17 };
/** Times the other side, for components too slow for many rounds; from so many on without the slowest and the fastest. */
export const JUMP = { times: 1.5, trimmedFrom: 5 };
/** What a cause may cost more than before and still be the same. Rendered only three times, the same long list takes one page almost twice as long as the next. */
export const SAME_COST = { times: 1.5, superlinear: 2, ms: 2 };
/** Times each limit of a finding where a version is only asked what comes close to it. */
export const ASKED_CLOSER = 0.6;
/** A metric that got slower with less than this share of it in JavaScript did so in style, layout and painting. */
export const IN_SCRIPT = 0.2;
/** Times the old number of nodes from which on the change made the page large. */
export const MORE_NODES = 1.1;
/** So few of the old nodes are left that somebody may miss them. */
export const FAR_FEWER = { times: 0.7, nodes: 10 };

/** The slowest of them have their causes explained. */
export const DIAGNOSED_INTERACTIONS = 2;
/** What a cause has to cost: nobody goes after less than 5 ms in a metric that passes. */
const CAUSE = { share: 0.05, failing: 1, passing: 5 };
/** What a fix has to save to be worth it, in a metric that passes. */
export const relevantMs = (budget: number) => Math.min(10, budget / 4);
/** Causes this close to the dearest one are as good a place to start: two runs can differ by as much. */
export const ALMOST_AS_MUCH = 0.9;
/** Milliseconds between two causes that nobody feels. */
export const NO_MATTER = 1;
/** Of the cost of many nodes: they are the price of showing that much, so a mistake comes first. Their cost varies by half from run to run, which must not swap the two. */
export const NODES_WEIGHT = 0.25;
/** From this share on, one line or call stands for all the time of a function. */
export const CLEAR_SHARE = 0.4;
/** Of a metric, when a package or a render has to explain what no function does. */
export const NOTABLE_SHARE = 0.25;
/** From this share on, a list is what the page shows, or a change what its rows show. */
export const MOST = 0.5;
/** Of a metric that no cause explains. */
export const UNEXPLAINED = 0.5;
export const LARGE_DOM = 1500;
export const LONG_LIST = 100;
export const THRASHING = { layouts: 10, share: 0.15 };
/** Of the JavaScript of a metric, when a function spends it on adding style rules. */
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

/** Rounds of each metric at most. */
export const ROUNDS: Record<MetricKind, number> = { mount: 12, update: 12, interaction: 5 };
export const WARMUP_ROUNDS = 2;
/** Interactions of a component. Counts and not the clock decide, so that every run measures the same; the clock only ends what would take for ever. */
export const TRIED = { first: 8, revealed: 6, all: 12, latestMs: 60_000 };
/** After so long no further round starts, so that a slow component does not take for ever. */
export const PHASE_LIMIT_MS = 4000;
/** Rounds before a number can be clear: on its own, and next to an old version. */
export const MIN_ROUNDS = { alone: 3, compared: 5 };
/** Of the change that counts, or of what a fix has to save: below it no further round changes the answer. */
export const CLEARLY_BELOW = 0.5;
/** Times the budget above or, for an interaction, below which a steady number needs no further round. */
export const FAR_FROM_BUDGET = { above: 2, below: 0.25 };
/** Rounds that lie closer together than this, in milliseconds or as a share of the total, are steady. */
export const STEADY = { ms: 1, share: 0.1 };
/** Of the nodes of the new version: with fewer, the old one is mounted again with props of its own. */
export const FAR_FEWER_OLD_NODES = 0.5;

/** How long a page that nobody touches is watched at a time. */
export const IDLE_WINDOW_MS = 250;
/** The page has become quiet when so little of its work is left once a timer is stopped. */
export const QUIET_SHARE = 0.5;
/** Of what runs most often, so many are stopped to see whether the page gets quiet. */
export const MAX_STOPPED = 4;
/** Confetti and numbers that count up end by themselves until then. */
export const LONGEST_ANIMATION_MS = 5000;

/** Windows of watching for a second look, so that one burst of work is not taken for a loop. */
export const SECOND_LOOK_WINDOWS = 3;
/** Idle rounds that show the clock of a new process running, and after how many to stop waiting for them. */
export const IDLE_BASELINE = { rounds: 7, latest: 60 };
/** Times the memory limit below which collecting garbage may still bring a page under it. */
export const MAY_SHRINK = 1.5;
/** With fewer processors, two pages at once would take each other's. */
export const CORES_FOR_TWO_PAGES = 4;
/** A gap between two samples that is longer is a pause of the profiler, not time of the function before it. */
export const MAX_SAMPLE_GAP_US = 5000;
/** After so long no further round of profiling starts. */
export const PROFILE_LIMIT_MS = 5000;
/** A process that does nothing for so long never will again. */
export const MAX_QUIET_SECONDS = 120;
/** Waits of which a page or a project is the measure: for its fonts, for what it loads lazily, for loaders of a story. */
export const FONTS_MS = 2000;
export const LAZY_PARTS_MS = 1500;
export const LOADERS_MS = 1000;
/** Vue's `<Suspense>` holds a mount so long, then the run goes on without what is missing. */
export const HELD_MS = 300;
/** Angular waits for app initializers so long, since requests stay open. */
export const STARTED_AFTER_MS = 1000;
/** Timers up to so long that a step sets are part of its cost. */
export const STEPPED_TIMERS_MS = 500;
/** How a hang is located: when the debugger pauses, what the pause may take, how long is profiled, how often at most and what that may take. */
export const HANG_PLACE = { afterMs: 1500, pauseMs: 3000, watchedMs: 300, looks: 6, profilerMs: 5000 };
/** Between two looks at what still runs after the unmount. */
export const LEAK_LOOK_MS = 1000;
/** Text so long at most is all a page shows: a "Loading" line, a gate for a missing user, a login form or a notice. */
export const SHORT_TEXT = { loading: 30, gate: 120, page: 300 };
/** Pages after which a browser is started anew. */
export const MAX_PAGES = 60;
/** What a project's next.config may take. */
export const NEXT_CONFIG_MS = 30_000;
/** Codex gives up after 60 s, and what has started by then still has to end. */
export const MCP_START_MS = 30_000;
/** What the process that measures for an agent may keep. */
export const WORKER_BYTES = 2e9;
/** For that process to end by itself once nobody asks it any more. */
export const WORKER_END_MS = 10_000;
/** Without a terminal, a long step is named again after so long. */
export const REPEATED_STEP_MS = 4500;
/** How many times the elements of the first scene another one needs, so that the first looks like a small variant. */
export const MUCH_LARGER = 2;
/** Of the components that use changed code, so many are measured; a check of a pull request has to end. */
export const MAX_USERS = 5;
/** After so long no changed component is started, and no user of changed code, which matters less. */
export const LATEST_START = { changedMs: 240_000, usersMs: 60_000 };

/** Of its usual time, what one run of the fixed workload counts at most: a virtual machine may be stopped for a moment. */
export const STOOD_STILL = 1.5;

/** Numbers of items with which a list is measured. */
export const SCALING_COUNTS = [50, 200, 800];
/** Four times the items can take sixteen times as long, so stop well before it feels frozen. */
export const SCALING_STOP_MS = 500;
/** Rounds for each number of items, fewer when they add up to so many milliseconds; more of them if the cost looks steep. */
export const SCALING_ROUNDS = { most: 3, spentMs: 300, steepMs: 1500 };
/** Of the growth that is not even: a function with so much of it explains it. */
export const EXPLAINED_GROWTH = 0.5;
/** More renders than this count as a render without end. */
export const ENDLESS_RENDERS = 50;

export interface Costly {
  cost: Sample;
  fails: boolean;
  relevantMs: number;
  /** The total of a round in a quiet moment. */
  quiet: number;
}

/** What a cause has to cost in this metric. */
export function limitOf({ cost: { total }, fails, relevantMs, quiet }: Costly): number {
  const least = Math.max(fails ? CAUSE.failing : CAUSE.passing, relevantMs, total * CAUSE.share);
  // Most of a metric that fails counts, however little that is: else a smaller cause would stand in its place.
  if (fails) return Math.min(least, total * UNEXPLAINED);
  // In one that passes, a busy moment must not lift a cause over a limit that it never reaches in a quiet one.
  return (least * total) / quiet;
}
