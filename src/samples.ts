import { ALMOST_AS_MUCH, CLEARLY_SLOWER, NO_MATTER } from "./limits.js";
import type { Sample } from "./types.js";

export function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.slice((sorted.length - 1) >> 1, (sorted.length >> 1) + 1);
  return middle.reduce((sum, value) => sum + value, 0) / middle.length;
}

export function summarize(samples: Sample[]): Sample {
  const of = (key: Exclude<keyof Sample, "speed">) => median(samples.map((sample) => sample[key]));
  return { total: of("total"), script: of("script"), layout: of("layout"), layouts: of("layouts") };
}

/** Rounds from which on their own moments tell the speed of the machine better than those before them. */
const ENOUGH_MOMENTS = 4;

/** Gives each round a device factor halfway between that of its own moment, which scatters by a quarter, and that of all of them. */
export function level(rounds: Sample[]): void {
  const speeds = rounds.flatMap(({ speed }) => speed ?? []);
  if (speeds.length < ENOUGH_MOMENTS) return;
  const common = speeds.length / speeds.reduce((sum, { own }) => sum + 1 / own, 0);
  for (const round of rounds) {
    if (!round.speed) continue;
    const factor = Math.sqrt(common * round.speed.own);
    for (const part of ["total", "script", "layout"] as const) round[part] *= factor / round.speed.factor;
    round.speed.factor = factor;
  }
}

/** What it takes in a quiet moment: the fastest round alone may be a stray one. */
export function quietOf(samples: Sample[]): number {
  const totals = samples.map(({ total }) => total).sort((a, b) => a - b);
  return totals[Math.floor(totals.length / 4)] ?? 0;
}

export function spreadOf(samples: Sample[]): number {
  const sorted = samples.map(({ total }) => total).sort((a, b) => a - b);
  const [low = 0, high = 0] = [Math.floor(sorted.length / 4), Math.ceil(sorted.length * 0.75) - 1].map(
    (at) => sorted[at],
  );
  return high - low;
}

export const isClearlySlower = (ms: number, than: number) => ms > than * CLEARLY_SLOWER.times + CLEARLY_SLOWER.ms;

/** What costs almost the same comes in a fixed order, or noise would swap it from run to run. */
export function dearestFirst<T>(all: T[], msOf: (one: T) => number, inOrder: (a: T, b: T) => number): T[] {
  const left = all.toSorted(inOrder);
  return all.flatMap(() => {
    const most = Math.max(...left.map(msOf));
    return left.splice(
      left.findIndex((one) => msOf(one) >= Math.min(most * ALMOST_AS_MUCH, most - NO_MATTER)),
      1,
    );
  });
}
