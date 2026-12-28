import { pathIn } from "./files.js";
import { STYLES } from "./import-graph.js";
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
import { median, summarize } from "./samples.js";
import type { Bundle, Finding, Metric, Overlay, Report, Sample } from "./types.js";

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

type Sides = Record<"after" | "before", Sample[]>;

/** Lists what changed when style and layout got slower, and leaves open which of it is the cause. */
export function noteStyles(notes: string[], measured: Sides[], { files, sheets }: Bundle, changes: Overlay): void {
  const isByStyle = ({ after, before }: Sides) => {
    const [now, then] = [summarize(after), summarize(before)];
    const isSlower = compareSamples(after, before).change === "slower";
    return isSlower && now.script - then.script < (now.total - then.total) * IN_SCRIPT;
  };
  const isChanged = (file: string) => changes.get(file) !== undefined;
  const styles = sheets.filter(isChanged);
  if (!styles.length || !measured.some(isByStyle)) return;
  const own = files.filter((file) => isChanged(file) && !STYLES.test(file));
  const all = [...new Set([...own, ...styles])].map((file) => pathIn(process.cwd(), file));
  const names = all.slice(0, 3).join(", ") + (all.length > 3 ? ` and ${all.length - 3} more` : "");
  const hint = own.length ? "" : " The time went into style and layout, so look there first.";
  notes.push(`Changed since then and loaded here: ${names}.${hint}`);
}

/** Worth a closer look, which is cheaper than many rounds for everything. */
export function looksChanged(after: Sample[], before: Sample[]): boolean {
  if (before.length < MIN_ROUNDS.alone) return false;
  const [low = 0, high = 0] = [after, before].map((all) => summarize(all).total).sort((a, b) => a - b);
  // Two rounds in which the machine stood still are enough to hide that one side takes twice as long.
  const isFarApart = high >= low * JUMP.times && high - low >= MIN_CHANGE.ms;
  return isFarApart || compareSamples(after, before, SUSPICIOUS).change !== "same";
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
