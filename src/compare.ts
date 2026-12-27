import {
  CERTAIN,
  FAR_FEWER,
  IN_SCRIPT,
  JUMP,
  MIN_CHANGE,
  MIN_ROUNDS,
  SAME_COST,
  SUSPICIOUS,
  WITHOUT_SLOWEST,
} from "./limits.js";
import { existsSync } from "node:fs";
import type { Stage } from "./browser.js";
import { changedRules, withoutPseudoElements } from "./css-rules.js";
import { contentOf, pathIn } from "./files.js";
import { STYLES } from "./import-graph.js";
import { median } from "./samples.js";
import type { Finding, Metric, Overlay, Report, Sample } from "./types.js";

/** A change counts when it is large enough to matter and the samples of the two sides hardly mix. */
export function compareSamples(
  after: Sample[],
  before: Sample[],
  threshold = CERTAIN,
): Pick<Metric, "before" | "change"> {
  const totals = (samples: Sample[]) => samples.map(({ total }) => total);
  const [now, then] = [totals(after), totals(before)];
  const difference = median(now) - median(then);
  const { tiny, ms } = MIN_CHANGE;
  const [low = 0, high = 0] = [median(now), median(then)].sort((a, b) => a - b);
  const least = high >= low * tiny.times ? tiny.ms : ms;
  const isRelevant = Math.abs(difference) >= Math.max(least, median(then) * MIN_CHANGE.share);
  const isReal = isApart(now, then, threshold) || jumped(now, then);
  return { before: median(then), change: isRelevant && isReal ? (difference > 0 ? "slower" : "faster") : "same" };
}

/** Names the first step after which much is gone from the page, which makes it faster as well. */
export function noteFewer({ notes }: Report, step: string, now: number, then: number): void {
  const ending = " If that was not the aim, something is missing.";
  if (now >= then * FAR_FEWER.times || then - now < FAR_FEWER.nodes || notes.some((note) => note.endsWith(ending)))
    return;
  const [some, all] = [now, then].map((count) => count.toLocaleString("en-US"));
  notes.push(`After ${step}, ${some} DOM nodes in place of ${all}.${ending}`);
}

/** Worth a closer look, which is cheaper than many rounds for everything. */
export function looksChanged(after: Sample[], before: Sample[]): boolean {
  return before.length >= MIN_ROUNDS.alone && compareSamples(after, before, SUSPICIOUS).change !== "same";
}

/** Chrome clears its memory in about every fourth round, which takes longer than many a change. */
function isApart(now: number[], then: number[], threshold: number): boolean {
  if (Math.abs(separation(now, then)) > threshold) return true;
  if (Math.min(now.length, then.length) < WITHOUT_SLOWEST.rounds) return false;
  const [a, b] = [now, then].map((all) =>
    all.toSorted((x, y) => x - y).slice(0, -Math.floor(all.length * WITHOUT_SLOWEST.share)),
  );
  return Math.abs(separation(a!, b!)) > threshold * WITHOUT_SLOWEST.times;
}

/** Mann-Whitney U test: standard deviations between the two sides. */
function separation(a: number[], b: number[]): number {
  const wins = a
    .flatMap((x) => b.map((y): number => (x > y ? 1 : x === y ? 0.5 : 0)))
    .reduce((sum, win) => sum + win, 0);
  const pairs = a.length * b.length;
  return (wins / pairs - 0.5) / Math.sqrt((a.length + b.length + 1) / (12 * pairs));
}

/** Slow components only get a few rounds, too few for the test. There, half as much again counts, apart from one stray round. */
function jumped(a: number[], b: number[]): boolean {
  const usual = (samples: number[]) =>
    samples.length >= JUMP.trimmedFrom ? samples.toSorted((x, y) => x - y).slice(1, -1) : samples;
  const isBelow = (low: number[], high: number[]) => Math.max(...usual(low)) * JUMP.times < Math.min(...usual(high));
  return isBelow(a, b) || isBelow(b, a);
}

/** Whether a rule that changed in this stylesheet fits an element on the page; nothing when that is not certain. */
async function isApplied(stage: Stage, file: string, changes: Overlay): Promise<boolean | undefined> {
  const changed = changedRules(file, contentOf(file) ?? "", changes.get(file) ?? "");
  if (!changed) return;
  const isModule = file.includes(".module.");
  const asked = changed.map(({ selectors, within }) => ({
    media: within.flatMap((rule) => /^@media (.*)/.exec(rule)?.[1] ?? []),
    selectors: selectors
      .map(withoutPseudoElements)
      .map((one) => (isModule ? one.replace(/\.([a-z_][\w-]*)/gi, `:is(.$1,[class*="_$1_"])`) : one)),
  }));
  const found = await stage.run((asked) => {
    try {
      const isOnPage = (one: string) => !!document.querySelector(one);
      return asked.some(
        ({ media, selectors }) => media.every((one) => matchMedia(one).matches) && selectors.some(isOnPage),
      );
    } catch {
      return null;
    }
  }, asked);
  // Its classes may have other names than those known here.
  return found || (isModule ? undefined : (found ?? undefined));
}

/** Next to an old version: names what changed when a metric got slower in style, layout and painting alone, unless something else may be the reason. */
export async function blameStyles(
  { metrics, findings, notes }: Report,
  samples: Sides[],
  stage: Stage,
  changes: Overlay,
) {
  const scriptOf = (side: Sample[]) => median(side.map(({ script }) => script));
  const slower = metrics.filter(({ change, total, before = 0 }, index) => {
    const { after = [], before: then = [] } = samples[index] ?? {};
    return change === "slower" && scriptOf(after) - scriptOf(then) < (total - before) * IN_SCRIPT;
  });
  const names = slower.map(({ name }) => name);
  const isExplained = ({ metric, status }: Finding) => names.includes(metric) && /new|worse/.test(status ?? "");
  const { files, sheets } = stage.bundle;
  const isRenamed = (file: string) => changes.changed.some((one) => one !== file && changes.origin(one) === file);
  const isGone = (file: string) => STYLES.test(file) && !existsSync(file) && !isRenamed(file);
  if (!slower.length || findings.some(isExplained) || changes.changed.some(isGone)) return;
  const edited = changes.within([...new Set([...files, ...sheets])]);
  await stage.step("render", stage.scene);
  const applied = new Map<string, boolean | undefined>();
  // Of a file that the component does not import, only its styles are on the page.
  const isOwnCode = (file: string) => files.includes(file) && !STYLES.test(file);
  for (const file of edited) applied.set(file, isOwnCode(file) || (await isApplied(stage, file, changes)));
  const causes = edited.filter((file) => applied.get(file));
  if (!causes.length || causes.length > 3 || edited.some((file) => applied.get(file) === undefined)) return;
  const places = causes.map((file) => ({ file, line: changes.editedLine(file) }));
  // The nodes were there before, and what they cost was not.
  const nodes = findings.find(({ id, metric }) => id === "large-dom" && names.includes(metric));
  if (nodes) Object.assign(nodes, { status: "worse", edited: places, fix: `Check that change first. ${nodes.fix}` });
  else {
    const changed = places.map(({ file, line }) => `${pathIn(process.cwd(), file)}:${line}`).join(", ");
    notes.push(`${names.join(", ")} got slower in style, layout and painting, not in JavaScript. Changed: ${changed}.`);
  }
}

type Sides = Record<"after" | "before", Sample[]>;
type Origin = Overlay["origin"];

/** Without a place on one side the other things decide. */
export const isSamePlace = ({ at }: Pick<Finding, "at">, { at: old }: Pick<Finding, "at">, origin: Origin) =>
  !at || !old || at.file === old.file || origin(at.file) === old.file;

/** The function, component, package or listener that a title is about; the numbers in it differ from run to run. */
const subjectOf = ({ title }: Finding) =>
  /^(?:\d+× |Cost .*, mostly in |Pulls in [\d.]+ [kM]B of |Every mount leaves a )?(?!Cost grows )((?:(?:An?|The) )?\S+)/.exec(
    title,
  )?.[1];

export function isSame(a: Finding, b: Finding, origin: Origin): boolean {
  // There is only one such number per component, wherever it is located this time.
  if (a.id !== b.id || a.id === "large-dom") return a.id === b.id;
  // A package loads once, whichever file is the first to import it.
  if (a.id !== "heavy-import" && !isSamePlace(a, b, origin)) return false;
  const [now, old] = [a, b].map(subjectOf);
  // A cost that grows has no function when the profiler did not see one.
  return a.id === "idle-work" || !now || !old || now === old;
}

export function withStatus(findings: Finding[], known: Finding[] = [], origin: Origin): Finding[] {
  const left = [...known];
  const wasThere = (finding: Finding) => known.some(({ title }) => title === finding.title);
  const current = findings
    .toSorted((a, b) => Number(wasThere(b)) - Number(wasThere(a)))
    .map((finding): Finding => {
      const times = finding.id === "superlinear" ? SAME_COST.superlinear : SAME_COST.times;
      // The same code of a package takes twice as long to load on a busy machine.
      const isUnchanged = ({ id, title }: Finding) => id === "heavy-import" && title === finding.title;
      const index = left.findIndex(
        (old) => isSame(finding, old, origin) && (isUnchanged(old) || finding.ms <= old.ms * times + SAME_COST.ms),
      );
      // Without a cost it is the number that tells: one leak more in the same file is a new one.
      if (index >= 0 && !finding.ms) left.splice(index, 1);
      return { ...finding, status: index < 0 ? "new" : "remaining" };
    });
  const gone = left.filter((old) => !old.ms || !findings.some((finding) => isSame(finding, old, origin)));
  return [...current, ...gone.map((old): Finding => ({ ...old, status: "fixed" }))];
}
