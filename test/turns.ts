import { availableParallelism } from "node:os";

/** Nearly every test is a browser, and more of them than cores would starve each other. */
export const SIDE_BY_SIDE = Math.max(2, Math.min(5, Math.ceil(availableParallelism() / 2)));

let free = SIDE_BY_SIDE;
const waiting: (() => void)[] = [];

/** Vitest limits the tests of a file, but starts all hooks at once. */
export async function inTurn<Result>(work: () => Promise<Result>): Promise<Result> {
  if (free > 0) free--;
  else await new Promise<void>((start) => waiting.push(start));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else free++;
  }
}
