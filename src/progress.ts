import { MAX_QUIET_SECONDS } from "./limits.js";
import { reportAt } from "./report.js";
import { UserError } from "./types.js";

let step = "";
let quietSeconds = 0;
let limited = 0;

/** A new step, a file that was built, an answer of a page or a browser: as long as any of them comes, a slow run goes on. */
export function noteProgress(next = step): void {
  step = next;
  quietSeconds = 0;
}

/** Work that ends by a limit of its own, which may be longer. */
export async function withOwnLimit<Result>(work: () => Promise<Result>): Promise<Result> {
  limited++;
  return work().finally(() => {
    limited--;
    noteProgress();
  });
}

/** Something never answered, and nobody knows whether anything will again. */
export class Standstill extends UserError {}

export function endAtStandstill<Result>(work: () => Promise<Result>): Promise<Result> {
  noteProgress("starting");
  const { promise: stopped, reject } = Promise.withResolvers<never>();
  // Counted and not read from a clock: a computer that slept or one long calculation is no standstill.
  const watch = setInterval(() => {
    if (!limited && ++quietSeconds >= MAX_QUIET_SECONDS) reject(describeStandstill());
  }, 1000);
  return Promise.race([work(), stopped]).finally(() => clearInterval(watch));
}

function describeStandstill(): Standstill {
  const again = `Run it again. If it stops at the same place, report it: ${reportAt()}`;
  const fix =
    step === "building" ? "A plugin or a config here never finishes: see whether your own build does." : again;
  return new Standstill(`Stopped while ${step}: nothing happened for ${MAX_QUIET_SECONDS} s.`, { kind: "hang", fix });
}
