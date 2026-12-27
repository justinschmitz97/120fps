import { withLimit, type Stage } from "./browser.js";
import { rulesIn, tidy } from "./css-rules.js";
import type { Work } from "./diagnose.js";
import { SLOW_SELECTOR } from "./limits.js";
import { lineIn } from "./locate.js";
import type { Finding, Location, Sample } from "./types.js";

/** What Chrome tells about each time it finds out which rules the elements get. */
interface SelectorTimes {
  name: string;
  args: { selector_stats?: { selector_timings: Record<string, string | number>[] } };
}

const FIX =
  "For every element that the end of it fits, the browser looks through others. Give the elements it is for a class of their own, and select them by that class alone.";

/** Only when a single rule can be meant: not with a copy of it, nor with files that these import and that are not looked through. */
function placeOfRule({ sheets, sourceOf }: Stage["bundle"], selector: string): Location | undefined {
  const all = sheets.map((file) => ({ file, code: sourceOf(file) }));
  const imports = /@(import|use|forward)\s+(url\()?["']?(?!tailwindcss|sass:|https?:)/;
  const places = all.flatMap(({ file, code }) => {
    const { rules, rest } = rulesIn(file, code);
    const own = rules.filter(({ selectors }) => selectors.map(tidy).includes(selector));
    return [
      ...own.map(({ index }) => lineIn({ file, line: 1 }, code, index)),
      ...(imports.test(rest) ? [undefined] : []),
    ];
  });
  return places.length === 1 ? places[0] : undefined;
}

/** The selector that takes much of a metric by itself. Chrome traces all of its pages at once, so nothing else may render meanwhile. */
export async function findSlowSelector(stage: Stage, { name, prepare, work }: Work, cost: Sample): Promise<Finding[]> {
  if (cost.layout < cost.total * SLOW_SELECTOR) return [];
  const { cdp, bundle, device } = stage;
  if ((await prepare(stage)) === false) return [];
  const events: SelectorTimes[] = [];
  const collect = ({ value }: { value: object[] }) => events.push(...(value as SelectorTimes[]));
  cdp.on("Tracing.dataCollected", collect);
  const traceConfig = { includedCategories: ["disabled-by-default-blink.debug"] };
  try {
    await cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig });
    try {
      await work(stage);
    } finally {
      const isComplete = new Promise((done) => cdp.once("Tracing.tracingComplete", done));
      await cdp.send("Tracing.end");
      await withLimit(isComplete, "tracing");
    }
  } finally {
    cdp.off("Tracing.dataCollected", collect);
  }
  const times = new Map<string, number>();
  // Without a combinator or :has() it looks at no other element.
  const timings = events.flatMap(({ args }) => args.selector_stats?.selector_timings ?? []);
  for (const one of timings.filter(({ selector }) => /\S[\s>+~]+\S|:has\(/.test(`${selector}`)))
    times.set(`${one.selector}`, (times.get(`${one.selector}`) ?? 0) + Number(one["elapsed (us)"]) / 1000);
  const [selector = "", spent = 0] = [...times].sort(([, a], [, b]) => b - a)[0] ?? [];
  const ms = Math.min(spent * device.factor, cost.layout);
  if (ms < cost.total * SLOW_SELECTOR) return [];
  // Names that a build adds to those of CSS modules and scoped styles.
  const plain = selector.replace(/\._([\w-]+?)_\w{5}_\d+/g, ".$1").replace(/\[data-v-\w+\]/g, "");
  const at = placeOfRule(bundle, tidy(plain));
  return [{ id: "hot-function", metric: name, ms, title: `${plain} is slow to match`, fix: FIX, at, subject: plain }];
}
