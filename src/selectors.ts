import type { Stage } from "./browser.js";
import type { Work } from "./diagnose.js";
import { SLOW_SELECTOR } from "./limits.js";
import { lineIn } from "./locate.js";
import type { Finding, Sample } from "./types.js";

/** What Chrome tells about each time it finds out which rules the elements get. */
interface SelectorTimes {
  name: string;
  args: { selector_stats?: { selector_timings: Record<string, string | number>[] } };
}

const FIX =
  "For every element that the end of it fits, the browser looks through others. Give the elements it is for a class of their own, and select them by that class alone.";

/** The selector that takes much of a metric by itself. Chrome traces all of its pages at once, so nothing else may render meanwhile. */
export async function findSlowSelector(stage: Stage, { name, prepare, work }: Work, cost: Sample): Promise<Finding[]> {
  if (cost.layout < cost.total * SLOW_SELECTOR) return [];
  const { cdp, bundle, device } = stage;
  if ((await prepare(stage)) === false) return [];
  const events: SelectorTimes[] = [];
  const collect = ({ value }: { value: object[] }) => events.push(...(value as SelectorTimes[]));
  cdp.on("Tracing.dataCollected", collect);
  const traceConfig = { includedCategories: ["disabled-by-default-blink.debug"] };
  await cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig });
  await work(stage);
  const isComplete = new Promise((done) => cdp.once("Tracing.tracingComplete", done));
  await cdp.send("Tracing.end");
  await isComplete;
  cdp.off("Tracing.dataCollected", collect);
  const times = new Map<string, number>();
  for (const one of events.flatMap(({ args }) => args.selector_stats?.selector_timings ?? []))
    times.set(`${one.selector}`, (times.get(`${one.selector}`) ?? 0) + Number(one["elapsed (us)"]) / 1000);
  const [selector = "", spent = 0] = [...times].sort(([, a], [, b]) => b - a)[0] ?? [];
  const ms = Math.min(spent * device.factor, cost.layout);
  if (ms < cost.total * SLOW_SELECTOR) return [];
  // Names that a build adds to those of CSS modules and scoped styles.
  const plain = selector.replace(/\._([\w-]+?)_\w{5}_\d+/g, ".$1").replace(/\[data-v-\w+\]/g, "");
  const parts = plain.split(/\s*([>+~,()\s])\s*/).filter((part) => /\S/.test(part));
  const pattern = parts.map((part) => part.replace(/[^\w\s]/g, "\\$&")).join("\\s*");
  const found = bundle.sheets.map((file) => ({ file, code: bundle.sourceOf(file) }));
  const places = found.map(({ file, code }) => ({ file, code, index: code.search(RegExp(pattern)) }));
  const place = places.find(({ index }) => index >= 0);
  const at = place && lineIn({ file: place.file, line: 1 }, place.code, place.index);
  return [{ id: "hot-function", metric: name, ms, title: `${plain} is slow to match`, fix: FIX, at, subject: plain }];
}
