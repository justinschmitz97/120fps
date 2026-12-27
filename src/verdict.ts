import { compareSamples } from "./compare.js";
import { SERVER_ONLY } from "./failure.js";
import { ALMOST_AS_MUCH, ALWAYS_FAILS, DEFAULT_BUDGETS, MIN_ROUNDS, OVER_BUDGET } from "./limits.js";
import { hasBudget } from "./report.js";
import { spreadOf, summarize } from "./samples.js";
import type { Budgets, Finding, Metric, MetricKind, Overlay, Report, Sample } from "./types.js";

export interface Sampled {
  name: string;
  kind: MetricKind;
  after: Sample[];
  before: Sample[];
}

export function toMetric({ name, kind, after, before }: Sampled, budgets: Partial<Budgets>): Metric {
  const { total, layout } = summarize(after);
  // The same samples stand for two versions with the same code, however few they are.
  const isKnown = before.length >= MIN_ROUNDS.alone || before === after;
  const comparison = isKnown ? compareSamples(after, before) : undefined;
  const budget = budgets[kind] ?? DEFAULT_BUDGETS[kind];
  const isOver = hasBudget({ kind, ...comparison }, budgets) && total > budget * OVER_BUDGET;
  const fails = comparison?.change === "slower" || isOver;
  return { name, kind, total, layout, spread: spreadOf(after), budget, ...comparison, fails };
}

const STATUS: Finding["status"][] = [undefined, "new", "remaining", "fixed"];

/** The same cause shows up in several metrics; it is one thing to fix. What makes the component fail comes first. */
export function mergeFindings(findings: Finding[], failing: string[]): Finding[] {
  const rank = ({ id, metric }: Finding) => {
    if (id === "error" || id === "hang") return 2;
    return Number(ALWAYS_FAILS.includes(id) || failing.includes(metric));
  };
  // Which line of a function is the slowest may change from one metric to the next.
  const about = ({ at, title, subject }: Finding) => subject ?? (at ? `${at.file}:${at.line}` : title);
  // By status too, so that a cause that is gone does not hide the one that took its place on the same line.
  const groups = Map.groupBy(findings, (finding) => `${finding.status} ${finding.id} ${about(finding)}`);
  // Only numbers of one metric can be compared, so an almost equal one from where the most is lost comes first.
  const lost = (metric: string) => findings.reduce((sum, one) => sum + (one.metric === metric ? one.ms : 0), 0);
  const place = ({ finding }: { finding: Finding }) => STATUS.indexOf(finding.status);
  return [...groups.values()]
    .map((group) => {
      const near = group.filter(({ ms }) => ms >= Math.max(...group.map((one) => one.ms)) * ALMOST_AS_MUCH);
      const { subject, ...worst } = near.reduce((a, b) => (lost(b.metric) > lost(a.metric) ? b : a));
      const also = [...new Set(group.map(({ metric }) => metric))].filter((metric) => metric !== worst.metric);
      return { finding: { ...worst, also }, rank: Math.max(...group.map(rank)) };
    })
    .sort((a, b) => place(a) - place(b) || b.rank - a.rank || b.finding.ms - a.finding.ms)
    .map(({ finding }) => finding);
}

/** Merges the findings of a report, sets its verdict and tells, next to an old version, what its changed files made worse. */
export function conclude(report: Report, files: string[], changes?: Overlay): void {
  const { metrics } = report;
  const failing = metrics.filter(({ fails }) => fails).map(({ name }) => name);
  // Keys only matter when something renders again, which a server component never does.
  const found = report.findings.filter(({ id }) => id !== "remount" || !report.notes.includes(SERVER_ONLY));
  if (changes) for (const finding of found) finding.status ??= "new";
  // Loading is part of no step, so next to a failing number or another cause its advice only misleads.
  const hasOther = failing.length > 0 || found.some(({ id }) => id !== "heavy-import");
  const isTold = ({ id, status }: Finding) =>
    id !== "heavy-import" || !hasOther || status === "new" || status === "fixed";
  report.findings = mergeFindings(found.filter(isTold), failing);
  const isBug = ({ id, at, ms }: Finding) => ALWAYS_FAILS.includes(id) || (id === "idle-work" && at && ms);
  // Next to an older version the causes of a metric fail through its number, the rest when it is new.
  const isAdded = ({ id, metric, ms, status }: Finding) =>
    status === "new" && (ALWAYS_FAILS.includes(id) || (ms > 0 && !metrics.some(({ name }) => name === metric)));
  report.verdict = failing.length || found.some(changes ? isAdded : isBug) ? "fail" : "pass";
  if (!changes) return;
  const edited = files.filter((file) => changes.get(file) !== undefined);
  for (const finding of report.findings)
    if (finding.status === "new" && finding.ms && finding.at && changes.get(finding.at.file) === undefined) {
      finding.status = "worse";
      finding.edited = edited.slice(0, 3).map((file) => ({ file, line: changes.editedLine(file) }));
    }
}
