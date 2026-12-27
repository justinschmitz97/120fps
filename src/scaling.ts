import { adviseOn } from "./advice.js";
import type { Stage } from "./browser.js";
import {
  FLAT_GROWTH,
  STEEP_GROWTH,
  EXPLAINED_GROWTH,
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
  const totals: Point[] = [];
  /** Hidden in the total when drawing the items, which grows evenly, takes longer. */
  const scripts: Point[] = [];
  const render = (count: number) => () => stage.step("render", stage.scene, { key: prop, count });
  for (const count of SCALING_COUNTS) {
    const costs = await sample(stage, render(count));
    if ((await stage.takeErrors()).length) return;
    const total = median(costs.map(({ total }) => total));
    totals.push({ count, ms: total });
    scripts.push({ count, ms: median(costs.map(({ script }) => script)) });
    if (total > SCALING_STOP_MS) break;
  }
  const isFlat = totals.length > 1 && exponent([totals[0], totals.at(-1)]) < FLAT_GROWTH;
  const scaling: Scaling = { prop, points: totals, growth: isFlat ? "flat" : "linear" };
  const isSteep = (points: Point[]) =>
    exponent(points.slice(-2)) >= 1 + STEEP_GROWTH.above * strictness &&
    (points.at(-1)?.ms ?? 0) >= STEEP_GROWTH.ms * strictness;
  const grown = [totals, scripts].find(isSteep);
  const finding = grown && (await explainGrowth(stage, prop, render, grown, scripts, totals));
  return finding ? { scaling: { ...scaling, growth: "superlinear" }, findings: [finding] } : { scaling, findings: [] };
}

async function sample(stage: Stage, work: () => Promise<void>): Promise<Sample[]> {
  const costs: Sample[] = [];
  // One long render says enough.
  for (
    let spent = 0;
    costs.length < SCALING_ROUNDS.most && spent < SCALING_ROUNDS.spentMs;
    spent += costs.at(-1)?.total ?? 0
  ) {
    await stage.step("unmount");
    costs.push(await stage.cost(work));
  }
  return costs;
}

/** The power by which the cost follows the number of items; none for a single point. */
const exponent = ([from, to]: (Point | undefined)[]) =>
  from && to ? Math.log(to.ms / from.ms) / Math.log(to.count / from.count) : NaN;

async function explainGrowth(
  stage: Stage,
  prop: string,
  render: (count: number) => () => Promise<void>,
  grown: Point[],
  scripts: Point[],
  totals: Point[],
): Promise<Finding | undefined> {
  const [previous, last] = grown.slice(-2);
  const [script, total] = [scripts.at(-1), totals.at(-1)];
  if (!previous || !last || !script || !total) return;
  const { functions, ms } = await profile(stage, render(last.count), () => stage.step("unmount"));
  // Chrome does not count promise callbacks as script, and Vue renders in one.
  const scriptMs = Math.max(script.ms, Math.min(ms, total.ms));
  const unexpected = last.ms - (previous.ms * last.count) / previous.count;
  const hot = functions.find(({ share }) => share * scriptMs >= unexpected * EXPLAINED_GROWTH);
  // JavaScript that no function of the project explains is React or garbage collection.
  if (grown === scripts && !hot) return;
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
