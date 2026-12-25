import { readFileSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters, styleText } from "node:util";
import { UserError, type Location, type Metric, type Report, type Scaling } from "./types.js";

const MAX_FINDINGS = 6;
const MAX_LISTED = 40;
const MAX_NAME = 26;
const MAX_TEXT = 400;

export const VERSION: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

export const emptyReport = (file: string): Report => ({
  version: VERSION,
  browserVersion: "",
  file,
  component: "",
  verdict: "error",
  props: "",
  scene: "",
  domNodes: 0,
  findings: [],
  metrics: [],
  untried: [],
  notes: [],
});

export function describeError(error: unknown): NonNullable<Report["error"]> {
  if (error instanceof UserError) return { message: error.message, ...error.details };
  const stack = String((error as Error)?.stack ?? error).split("\n");
  return {
    message: `120fps itself failed: ${stack.slice(0, 4).join("\n")}`,
    fix: `Report it: https://github.com/justinschmitz97/120fps/issues (120fps ${VERSION}, Node ${process.version}, ${process.platform})`,
  };
}

/** The component's own texts end up in names and messages, so they must not redraw the terminal or flood it. */
export function tidy(report: Report): Report {
  return JSON.parse(
    JSON.stringify(report, (key, value) => {
      if (typeof value === "number") return Math.round(value * 10) / 10;
      if (typeof value !== "string") return value;
      const text = stripVTControlCharacters(value).replace(/[^\P{Cc}\n]/gu, " ");
      // A fix can hold a whole setup file to copy.
      return text.length > MAX_TEXT && key !== "fix" ? `${text.slice(0, MAX_TEXT)}…` : text;
    }),
  );
}

type Style = Parameters<typeof styleText>[0];

const paint = (style: Style, text: string) => styleText(style, text, { validateStream: false });
const withoutPaint = (text: string, color: boolean) => (color ? text : stripVTControlCharacters(text));

const COLORS = { fail: "red", error: "red", skip: "bold", pass: "green" } as const;
const WORST_FIRST: Report["verdict"][] = ["fail", "error", "skip", "pass"];

function nameOf({ file, component }: Report): string {
  return ["", path.basename(file).replace(/\..*$/, "")].includes(component) ? file : `${file} #${component}`;
}

function titleOf(report: Report, columns = 0): string {
  const verdict = paint(["bold", COLORS[report.verdict]], report.verdict.toUpperCase().padEnd(columns));
  return `${verdict} ${paint("bold", nameOf(report))}`;
}

export function formatReport(report: Report, color = false): string {
  const lines = [titleOf(report)];
  if (report.error) {
    const { message, at, fix } = report.error;
    lines.push(`  ${message}`);
    if (at) lines.push(`  at ${place(at)}`);
    if (fix) lines.push(`  → ${fix}`);
  } else lines.push(...measured(report));
  if (report.notes.length) lines.push("", ...report.notes.map((note) => paint("dim", `  note: ${note}`)));
  // A line break inside a component's text must not pass for a line of ours.
  return withoutPaint(lines.map((line) => line.replaceAll("\n", "\n    ")).join("\n"), color);
}

function measured(report: Report): string[] {
  const scene = report.scene === "default" ? "" : `, scene "${report.scene}"`;
  const nodes = `${count(report.domNodes)} DOM node${report.domNodes === 1 ? "" : "s"}`;
  const lines = [paint("dim", `  props ${report.props}${scene} · ${nodes}`), ""];
  for (const metric of shownMetrics(report)) {
    const texts = remarks(metric).map(([style, text]) => `  ${paint(style, text)}`);
    lines.push(`  ${short(metric.name).padEnd(MAX_NAME)} ${ms(metric.total).padStart(9)}${texts.join("")}`);
  }
  if (report.scaling) lines.push(`  ${scalingText(report.scaling)}`);
  const findings = report.findings.slice(0, MAX_FINDINGS);
  if (findings.length) lines.push("");
  for (const [index, { title, at, fix, ms: cost, metric }] of findings.entries()) {
    const costs = cost >= 1 ? `~${ms(cost)} of ${metric}` : metric;
    lines.push(`  ${paint("bold", `${index + 1}. ${title}`)}`, `     ${at ? `${place(at)}  ` : ""}${costs}`);
    lines.push(`     → ${fix}`);
  }
  if (report.findings.length > findings.length)
    lines.push(`  … ${report.findings.length - findings.length} smaller findings in --json`);
  return lines;
}

/** The end of a run: how many of each, and what did not pass, the worst first. */
export function formatSummary(reports: Report[], base?: string, color = false): string {
  const open = worstFirst(reports).filter(({ verdict }) => verdict !== "pass");
  const lines = open.map(
    (report) => `${titleOf(report, 5)}  ${(problems(report)[0] ?? report.findings[0]!.title).split("\n")[0]}`,
  );
  if (open.length > MAX_LISTED) lines.splice(MAX_LISTED, Infinity, `… ${open.length - MAX_LISTED} more in --json`);
  return withoutPaint([countsOf(reports, base), ...lines].join("\n"), color);
}

/** Markdown for the GitHub job summary. */
export function formatMarkdown(reports: Report[], base?: string): string {
  const rows = worstFirst(reports).map((report) => {
    const [finding] = report.findings;
    const cause = finding ? `${finding.title}${finding.at ? ` (\`${place(finding.at)}\`)` : ""}` : "";
    const verdict = { pass: "✅ PASS", fail: "❌ FAIL", skip: "➖ SKIP", error: "⚠️ ERROR" }[report.verdict];
    const cells = [verdict, `\`${nameOf(report)}\``, problems(report).join("<br>"), cause];
    return `| ${cells.map((cell) => cell.replaceAll("|", "\\|").replaceAll("\n", " ")).join(" | ")} |`;
  });
  return `### 120fps\n\n${countsOf(reports, base)}\n\n| Verdict | Component | Problem | Main finding |\n|---|---|---|---|\n${rows.join("\n")}\n`;
}

function countsOf(reports: Report[], base?: string): string {
  const counts = WORST_FIRST.map((verdict) => `${reports.filter((one) => one.verdict === verdict).length} ${verdict}`);
  return `${reports.length} component${reports.length === 1 ? "" : "s"}${base ? ` compared with ${base}` : ""}: ${counts.join(", ")}`;
}

/** Times the limit, or times the old number. */
const excess = ({ total, budget, before, change, fails }: Metric) =>
  fails ? total / (change === "slower" ? Math.max(before!, 0.1) : budget) : 0;

function worstFirst(reports: Report[]): Report[] {
  const worst = ({ metrics }: Report) => Math.max(0, ...metrics.map(excess));
  return WORST_FIRST.flatMap((verdict) =>
    reports.filter((report) => report.verdict === verdict).sort((a, b) => worst(b) - worst(a)),
  );
}

/** What could not be measured or is too slow, the worst first. */
function problems({ error, metrics }: Report): string[] {
  if (error) return [error.message];
  return metrics
    .filter(({ fails }) => fails)
    .sort((a, b) => excess(b) - excess(a))
    .map((metric) => [metric.name, ms(metric.total), ...remarks(metric).map(([, text]) => text)].join(" "));
}

/** Mount and update always; of the interactions the slowest ones, which is where a user feels it. */
function shownMetrics({ metrics, verdict }: Report): Metric[] {
  const interactions = metrics.filter(({ kind }) => kind === "interaction").sort((a, b) => b.total - a.total);
  return [
    ...metrics.filter(({ kind }) => kind !== "interaction"),
    ...interactions.filter((metric, index) => index < (verdict === "fail" ? 5 : 3) || metric.fails),
  ];
}

/** What the number means next to its limit and next to the old one. */
function remarks({ total, budget, before = 0, change, fails }: Metric): [Style, string][] {
  const found: [Style, string][] = [];
  if (change !== "slower" && (fails || total > budget))
    found.push([fails ? "red" : "bold", `${fails ? "" : "still "}over budget (${budget} ms)`]);
  if (change === "same") found.push(["dim", `same as before (${ms(before)})`]);
  else if (change) {
    const ratio = Math.max(total, before) / Math.max(Math.min(total, before), 0.1);
    const times =
      ratio < 1.95 ? `${Math.round((ratio - 1) * 100)}%` : `${Number(ratio.toFixed(ratio < 9.95 ? 1 : 0))}×`;
    found.push([change === "slower" ? "red" : "green", `${times} ${change} than before (${ms(before)})`]);
  }
  return found;
}

/** A verdict this close to the budget may flip in the next run; next to an older version the comparison decides. */
export function closeCalls(metrics: Metric[]): string | false {
  const texts = metrics
    .filter(({ total, budget, spread, change }) => !change && Math.abs(total - budget) <= spread)
    .map(({ name, total, budget }) => `${name} is within ${Math.ceil(Math.abs(total - budget)) || 1} ms of its budget`);
  return texts.length > 0 && `${texts.join(", ")}, so another run may decide otherwise.`;
}

function scalingText({ prop, points, growth }: Scaling): string {
  const costs = points.map((point) => `${ms(point.ms)} with ${point.count}`).join(", ");
  const trend = { flat: "does not grow", linear: "grows with them", superlinear: "grows faster than they do" }[growth];
  return `mount by number of \`${prop}\`: ${costs} (${trend})`;
}

/** Of a control that another one reveals only the last step; the end stays, since it may be a number. */
function short(name: string): string {
  const step = name.replace(/^.* → /, "→ ");
  return step.length > MAX_NAME ? `${step.slice(0, MAX_NAME - 7)}…${step.slice(-6)}` : step;
}

const place = ({ file, line }: Location) => `${file}:${line}`;
const count = (value: number) => Math.round(value).toLocaleString("en-US");
const ms = (value: number) => `${value < 9.95 ? value.toFixed(1) : count(value)} ms`;

/** Goes on below the start of the text and breaks only between words, so a `file:line` stays in one piece. */
export function wrap(text: string, width: number): string {
  const lengthOf = (part: string) => stripVTControlCharacters(part).length;
  return text.replace(/^.+$/gm, (line) => {
    const indent = " ".repeat(/^ *(\d+\. |→ |note: )?/.exec(stripVTControlCharacters(line))![0].length);
    const lines = [""];
    for (const word of line.match(/ *\S+/g) ?? []) {
      const isFull = lines.at(-1)!.trim() && lengthOf(lines.at(-1)! + word) > width;
      if (isFull) lines.push(indent + word.trimStart());
      else lines[lines.length - 1] += word;
    }
    return lines.join("\n");
  });
}
