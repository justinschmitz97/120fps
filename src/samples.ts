import { ALMOST_AS_MUCH, CLEARLY_SLOWER } from "./limits.js";
import type { Sample } from "./types.js";

export function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.slice((sorted.length - 1) >> 1, (sorted.length >> 1) + 1);
  return middle.reduce((sum, value) => sum + value, 0) / middle.length;
}

export function summarize(samples: Sample[]): Sample {
  const of = (key: keyof Sample) => median(samples.map((sample) => sample[key]));
  return { total: of("total"), script: of("script"), layout: of("layout"), layouts: of("layouts") };
}

export const fastestOf = (samples: Sample[]) => Math.min(...samples.map(({ total }) => total));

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
      left.findIndex((one) => msOf(one) >= most * ALMOST_AS_MUCH),
      1,
    );
  });
}
