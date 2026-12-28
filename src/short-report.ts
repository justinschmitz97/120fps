import {
  countsOf,
  labelled,
  metricText,
  nameOf,
  place,
  problems,
  rankedFindings,
  rowsOf,
  untriedLines,
  whatToDo,
} from "./report.js";
import type { Location, Metric, Report } from "./types.js";

const MAX_CAUSES = 3;
const MAX_METRICS = 5;
/** Say how it was built or chosen and leave the verdict as it is. Every other note counts as a limit, so that a new or reworded one shows. */
const HARMLESS =
  /^(Wrapped in providers from (?!.*, without )|Took the variables no |Only \.env\.development sets |Built with Vite 8, |There is no network while measuring, so these fonts |Built without images of |Of \d+ files that write |Not measured: \d+ tests, |Measured because it uses )/;
/** Nothing of these controls is missing in the numbers: one of the kind was measured, or there is nothing to measure. */
const NOTHING_LEFT = /^(the same in another row|nothing in the document changed|nothing listens to it)/;

/** For coding agents, who pay for every word: what fails and why, and what limits the result. */
export class ShortText {
  private readonly told = new Set<Report>();
  private readonly limits = new Map<string, number>();

  constructor(private readonly isOnly: boolean) {}

  /** Nothing for one that passes within its limits or is skipped, with no news: the end counts it. */
  add(report: Report): string | undefined {
    const { verdict, error, metrics } = report;
    const limits = limitsOf(report);
    const newLimits = limits.filter((limit) => !this.limits.has(limit));
    for (const limit of limits) this.limits.set(limit, (this.limits.get(limit) ?? 0) + 1);
    const [first, ...rest] = [
      ...(error ? errorLines(error) : [numbersOf(report), ...causeLines(report)]),
      ...newLimits,
      // How to check a change of what fails.
      ...(verdict === "fail" ? report.next : []),
    ].map((line) => line.trim());
    const isNews = metrics.some((metric) => isFaster(metric) || metric.total > metric.budget);
    if (/pass|skip/.test(verdict) && !rest.length && !isNews && !this.isOnly) return;
    this.told.add(report);
    // Only a fix has several lines, code to copy for example.
    return [`${verdict.toUpperCase()} ${nameOf(report)}  ${first}`, ...rest].join("\n").replaceAll("\n", "\n  ");
  }

  summary(reports: Report[], base?: string): string {
    const skipped = reports.filter((report) => report.verdict === "skip" && !this.told.has(report));
    const repeated = [...this.limits].filter(([, count]) => count > 1).sort(([, a], [, b]) => b - a);
    const failing = rowsOf(reports).filter(({ report }) => report.verdict === "fail");
    const worst = failing.slice(0, 10).map(({ report }) => nameOf(report));
    const rest = failing.length > worst.length ? ` and ${failing.length - worst.length} more` : "";
    return [
      countsOf(reports, base),
      ...(failing.length > 1 ? [`Worst first: ${worst.join(", ")}${rest}`] : []),
      ...rowsOf(skipped).map(({ report, names }) => `SKIP ${names}  ${report.error?.message}`),
      ...repeated.map(([limit, count]) => `${count} × ${limit}`),
    ].join("\n");
  }
}

function limitsOf(report: Report): string[] {
  const untried = report.untried.filter(({ reason }) => !NOTHING_LEFT.test(reason));
  const notes = report.notes.filter((note) => !HARMLESS.test(note));
  return [
    ...untriedLines({ ...report, untried }).flatMap((line) => line.trim() || []),
    ...notes.map((note) => `note: ${note}`),
  ];
}

const errorLines = ({ message, at, fix }: NonNullable<Report["error"]>) => [
  message,
  ...(at ? [`at ${place(at)}`] : []),
  ...(fix ? [`→ ${fix}`] : []),
];

const isFaster = ({ change }: Metric) => change === "faster";

const capped = (texts: string[]) =>
  texts.length > MAX_METRICS ? [...texts.slice(0, MAX_METRICS), `${texts.length - MAX_METRICS} more`] : texts;

/** What fails and what got faster, else how long it takes to mount. */
function numbersOf(report: Report): string {
  const { metrics, props } = report;
  const failing = problems(report);
  const textOf = (metric: Metric) => metricText(metric, report);
  // Also next to what still fails, or the change looks like it did nothing.
  const faster = metrics
    .filter(isFaster)
    .map(textOf)
    .filter((text) => !failing.includes(text));
  const news = [...capped(failing), ...capped(faster)];
  return [
    ...(news.length ? news : metrics.slice(0, 1).map(textOf)),
    ...(props.startsWith("made up") ? ["props made up"] : /^(none)?$/.test(props) ? [] : [`props from ${props}`]),
  ].join("; ");
}

/** Those of what fails; without a failing number, all that have something to do. */
function causeLines(report: Report): string[] {
  const { metrics, file } = report;
  const failing = new Set(metrics.filter(({ fails }) => fails).map(({ name }) => name));
  const causes = rankedFindings(report).filter(({ isMinor, status }) => !isMinor && status !== "fixed");
  // An exception or a leak has no cost and fails on its own.
  const reasons = causes.filter(
    ({ metric, also = [], ms, status }) =>
      status !== "remaining" && (!ms || status === "new" || [metric, ...also].some((name) => failing.has(name))),
  );
  const shown = (reasons.length ? reasons : causes).slice(0, MAX_CAUSES);
  const left = causes.length - shown.length;
  const placeOf = (at: Location) => (at.file === file ? `line ${at.line}` : place(at));
  return [
    ...shown.flatMap((cause, index) => [
      `${index + 1}. ${cause.status === "remaining" ? labelled(cause) : cause.title}`,
      ...whatToDo(cause, placeOf),
    ]),
    ...(left > 0 ? [`… ${left} more`] : []),
    // Also next to a number that passes, or a comparison would not say what the change was for.
    ...report.findings.filter(({ status }) => status === "fixed").map(labelled),
  ];
}
