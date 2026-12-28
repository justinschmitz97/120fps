import { adviseOn } from "./advice.js";
import type { Stage } from "./browser.js";
import {
  FLAT_GROWTH,
  STEEP_GROWTH,
  EXPLAINED_GROWTH,
  MOST,
  SCALING_COUNTS,
  SCALING_ROUNDS,
  SCALING_STOP_MS,
} from "./limits.js";
import { profile } from "./profile.js";
import { median } from "./samples.js";
import type { Finding, Sample, Scaling } from "./types.js";

type Point = Scaling["points"][number];
interface Scaled {
  scaling: Scaling;
  findings: Finding[];
}

export async function measureScaling(stage: Stage, strictness: number): Promise<Scaled | undefined> {
  const prop = await stage.run((scene) => window.__fps.adapter.scaleKey(scene), stage.scene);
  if (!prop) return;
  await stage.takeErrors();
  const render = (count: number) => () => stage.step("render", stage.scene, { key: prop, count });
  const sampled = SCALING_COUNTS.map((count) => ({ count, costs: [] as Sample[], spentMs: 0 }));
  const pointsOf = (msOf: (cost: Sample) => number): Point[] =>
    sampled.map(({ count, costs }) => ({ count, ms: median(costs.map(msOf)) }));
  const isSteep = (points: Point[]) =>
    exponent(points.slice(-2)) >= 1 + STEEP_GROWTH.above * strictness &&
    (points.at(-1)?.ms ?? 0) >= STEEP_GROWTH.ms * strictness;
  // In turns, or a machine that gets faster or slower meanwhile would do so for one of the counts alone.
  for (let round = 0; round < SCALING_ROUNDS.most; round++)
    for (const [index, one] of sampled.entries()) {
      // One long render says enough, but a steep one may only be a machine that stood still: of three it is left out.
      const enoughMs = isSteep(pointsOf(({ total }) => total)) ? SCALING_ROUNDS.steepMs : SCALING_ROUNDS.spentMs;
      if (one.spentMs >= enoughMs) continue;
      await stage.step("unmount");
      const cost = await stage.cost(render(one.count));
      if ((await stage.takeErrors()).length) return;
      one.costs.push(cost);
      one.spentMs += cost.total;
      if (cost.total > SCALING_STOP_MS) sampled.splice(index + 1);
    }
  stage.device.level(sampled.flatMap(({ costs }) => costs));
  const totals = pointsOf(({ total }) => total);
  /** Hidden in the total when drawing the items, which grows evenly, takes longer. */
  const scripts = pointsOf(({ script }) => script);
  const undrawn = pointsOf(({ total, layout }) => total - layout);
  /** Chrome does not count promise callbacks as script, and Vue renders in one. */
  const isCounted = (scripts.at(-1)?.ms ?? 0) > (undrawn.at(-1)?.ms ?? 0) * MOST;
  const run = isCounted ? scripts : undrawn;
  const isFlat = totals.length > 1 && exponent([totals[0], totals.at(-1)]) < FLAT_GROWTH;
  const scaling: Scaling = { prop, points: totals, growth: isFlat ? "flat" : "linear" };
  const grown = [totals, scripts, run].find(isSteep);
  const finding = grown && (await explainGrowth(stage, prop, render, { grown, scripts, run, totals }));
  return finding ? { scaling: { ...scaling, growth: "superlinear" }, findings: [finding] } : { scaling, findings: [] };
}

/** The power by which the cost follows the number of items; none for a single point. */
const exponent = ([from, to]: (Point | undefined)[]) =>
  from && to ? Math.log(to.ms / from.ms) / Math.log(to.count / from.count) : NaN;

async function explainGrowth(
  stage: Stage,
  prop: string,
  render: (count: number) => () => Promise<void>,
  { grown, scripts, run, totals }: Record<"grown" | "scripts" | "run" | "totals", Point[]>,
): Promise<Finding | undefined> {
  const [previous, last] = grown.slice(-2);
  const script = (grown === scripts ? scripts : run).at(-1);
  const total = totals.at(-1);
  if (!previous || !last || !script || !total) return;
  const unexpected = last.ms - (previous.ms * last.count) / previous.count;
  const needed = (unexpected * EXPLAINED_GROWTH) / script.ms;
  const { functions } = await profile(stage, render(last.count), () => stage.step("unmount"), needed);
  const hot = functions.find(({ share }) => share >= needed);
  // JavaScript that no function of the project explains is React or garbage collection.
  if (grown !== totals && !hot) return;
  const advice = hot && adviseOn(stage, hot);
  const times = `${Math.round(last.ms / previous.ms)}× ${grown === totals ? "as long" : "the JavaScript time"}`;
  const items = `${last.count / previous.count}× the items`;
  const title = `Cost grows faster than \`${prop}\`: ${items} take ${times}${hot ? `, mostly in ${hot.name}` : ""}`;
  const lookFor = hot
    ? `Look for what ${hot.name} does with the whole list for every item, and do that once for all of them.`
    : `No function of yours explains that, so it is ${stage.bundle.framework.name}, style or layout: render only the rows in view.`;
  const fix = advice?.isKnown ? advice.fix : lookFor;
  return { id: "superlinear", metric: `mount with ${last.count} ${prop}`, ms: total.ms, title, fix, at: advice?.at };
}
