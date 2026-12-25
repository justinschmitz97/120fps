import { readFileSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters, styleText } from "node:util";
import { UserError, type Finding, type Location, type Metric, type Report, type Scaling } from "./types.js";

const MAX_FINDINGS = 6;
const MAX_LISTED = 40;
const MAX_NAME = 26;
const MAX_TEXT = 400;

export const VERSION: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

export const emptyReport = (file: string): Report => ({
  version: VERSION,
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

const reportAt = () =>
  `https://github.com/justinschmitz97/120fps/issues (120fps ${VERSION}, Node ${process.version}, ${process.platform})`;

/** What the system refuses says nothing about the component. */
const SYSTEM_ERRORS: Record<string, string> = {
  ENAMETOOLONG: "The path is too long for Windows: move the project to a shorter folder.",
  ENOSPC: "The disk is full: free some space, then run it again.",
  EACCES: "No permission: give your user access to that file or folder, then run it again.",
  EPERM: "The system refused: close what holds that file, then run it again.",
};

export function describeError(error: unknown): NonNullable<Report["error"]> {
  const { code = "", path: refused = code } = (error ?? {}) as NodeJS.ErrnoException;
  const system = SYSTEM_ERRORS[code];
  if (!(error instanceof UserError) && !system) {
    const stack = String((error as Error)?.stack ?? error).split("\n");
    const message = `120fps itself failed: ${stack.slice(0, 4).join("\n")}`;
    return { kind: "internal", message, fix: `Report it: ${reportAt()}` };
  }
  let known: NonNullable<Report["error"]> =
    error instanceof UserError
      ? { message: error.message, ...error.details }
      : { kind: "setup", message: `${system} (${refused})` };
  // A plugin that calls a program of its own, such as a code generator in another language.
  const command = known.kind === "build" && /Command failed: (.+)/.exec(known.message)?.[1];
  if (command) {
    const fix = `Run it in your project folder to see why it fails: ${command}`;
    known = { kind: "setup", message: `A command that your build runs failed: ${command}`, fix };
  }
  if (known.kind !== "setup") return known;
  const whose = `This is about this machine or installation, not your component. If 120fps is wrong, report it: ${reportAt()}`;
  return { ...known, fix: known.fix ? `${known.fix}\n${whose}` : whose };
}

/** Also the beginning that is left of a secret where a text was cut short. */
function hide(text: string, secrets: string[]): string {
  const left = (cut: string, secret: string) =>
    secret.split("").findLastIndex((_, end) => end > 2 && cut.endsWith(secret.slice(0, end + 1))) + 1;
  return secrets
    .reduce((rest, secret) => rest.replaceAll(secret, "***"), text)
    .replace(/[^…]+(?=…)/g, (cut) => {
      const length = Math.max(0, ...secrets.map((secret) => left(cut, secret)));
      return length ? `${cut.slice(0, -length)}***` : cut;
    });
}

/** The component's own texts end up in names and messages, so they must not redraw the terminal or flood it. */
export function tidy(report: Report, secrets: string[] = []): Report {
  // A path that holds a value of a .env file still has to lead to the file.
  const places = new Set([report, report.error?.at, ...report.findings.map(({ at }) => at)].map((one) => one?.file));
  return JSON.parse(
    JSON.stringify(report, (key, value) => {
      if (typeof value === "number") return Math.round(value * 10) / 10;
      if (typeof value !== "string") return value;
      const shown = places.has(value) ? value : hide(value, secrets);
      const text = stripVTControlCharacters(shown).replace(/[^\P{Cc}\n]/gu, " ");
      // A fix can hold a whole setup file to copy.
      const line = key === "fix" ? text : text.replace(/\s*\n\s*/g, " ");
      return line.length > MAX_TEXT && key !== "fix" ? `${line.slice(0, MAX_TEXT)}…` : line;
    }),
  );
}

type Style = Parameters<typeof styleText>[0];

const paint = (style: Style, text: string) => styleText(style, text, { validateStream: false });
const withoutPaint = (text: string, color: boolean) => (color ? text : stripVTControlCharacters(text));

const COLORS = { fail: "red", error: "red", skip: "bold", pass: "bold" } as const;
const WORST_FIRST: Report["verdict"][] = ["fail", "error", "skip", "pass"];

function nameOf({ file, component }: Report): string {
  return ["", path.basename(file).replace(/\..*$/, "")].includes(component) ? file : `${file} #${component}`;
}

function titleOf(report: Report, columns = 0, name = nameOf(report)): string {
  const verdict = paint(["bold", COLORS[report.verdict]], report.verdict.toUpperCase().padEnd(columns));
  return `${verdict} ${paint("bold", name)}`;
}

export function formatReport(report: Report, color = false): string {
  const lines = [titleOf(report)];
  if (report.error) {
    const { message, at, fix } = report.error;
    lines.push(`  ${message}`);
    if (at) lines.push(`  at ${place(at)}`);
    if (fix) lines.push(`  → ${fix}`);
  } else lines.push(...measured({ ...report, findings: report.findings.map(labelled) }), ...untriedLines(report));
  if (report.notes.length) lines.push("", ...report.notes.map((note) => paint("dim", `  note: ${note}`)));
  // A line break inside a component's text must not pass for a line of ours.
  return withoutPaint(lines.map((line) => line.replaceAll("\n", "\n    ")).join("\n"), color);
}

const labelled = ({ title, metric, also, ...finding }: Finding): Finding => ({
  ...finding,
  title: finding.status ? `${finding.status}: ${title}` : title,
  metric: also?.length ? `${metric} (also ${also.join(", ")})` : metric,
});

function untriedLines({ untried }: Report): string[] {
  // Nobody waits for the rest.
  const names = untried.map(({ control }) => control).filter((name) => !/(^|→ )(hover|drop|drag|scroll) /.test(name));
  const list = `${names.slice(0, 3).join(", ")}${names.length > 3 ? ", …" : ""}`;
  return names.length ? ["", `  not tried: ${names.length} (${list}), each with its reason in --json`] : [];
}

function measured(report: Report): string[] {
  const scene = report.scene === "default" ? "" : `, scene "${report.scene}"`;
  const nodes = `${count(report.domNodes)} DOM node${report.domNodes === 1 ? "" : "s"}`;
  const lines = [paint("dim", `  props ${report.props}${scene} · ${nodes}`), ""];
  const shown = shownMetrics(report);
  for (const metric of shown) {
    const texts = remarks(metric).map(([style, text]) => `  ${paint(style, text)}`);
    const alike = shown.filter(({ name }) => short(name) === short(metric.name));
    const name = alike.length > 1 ? metric.name : short(metric.name);
    lines.push(`  ${name.padEnd(MAX_NAME)} ${ms(metric.total).padStart(9)}${texts.join("")}`);
  }
  if (report.scaling) lines.push(`  ${scalingText(report.scaling)}`);
  const findings = report.findings.slice(0, MAX_FINDINGS);
  if (findings.length) lines.push("");
  const isFine = report.verdict === "pass" && report.metrics.every(({ total, budget }) => total <= budget);
  const mountBudget = report.metrics.find(({ name }) => name === "mount")?.budget ?? 0;
  for (const [index, { id, title, at, fix, ms: cost, metric, status }] of findings.entries()) {
    // With more data than the few made-up rows it would fail.
    const isMinor = isFine && !(id === "superlinear" && cost > mountBudget);
    lines.push(`  ${paint("bold", `${isMinor ? "minor: " : `${index + 1}. `}${title}`)}`);
    // Its line is one of the old version, and nothing is left to do.
    if (status === "fixed") continue;
    const costs = cost >= 1 ? `~${ms(cost)} ${UNITS[metric] ?? `of ${metric}`}` : metric;
    lines.push(`     ${at ? `${place(at)}  ` : ""}${costs}`, `     → ${fix}`);
  }
  if (report.findings.length > findings.length)
    lines.push(`  … ${report.findings.length - findings.length} smaller findings in --json`);
  return lines;
}

/** The end of a run: how many of each, and what did not pass, the worst first. */
export function formatSummary(reports: Report[], base?: string, color = false): string {
  const open = worstFirst(reports).filter(({ verdict }) => verdict !== "pass");
  // Files that were not measured for the same reason share a row.
  const groups = Map.groupBy(open, (report) => (report.verdict === "skip" ? report.error?.message : report));
  const lines = [...groups.values()].map((group) => {
    const [report] = group as [Report];
    const names = group.slice(0, 3).map(nameOf).join(", ");
    const title = titleOf(report, 5, group.length > 3 ? `${names} and ${group.length - 3} more` : names);
    return `${title}  ${(problems(report)[0] ?? labelled(report.findings[0]!).title).split("\n")[0]}`;
  });
  if (lines.length > MAX_LISTED) lines.splice(MAX_LISTED, Infinity, `… ${lines.length - MAX_LISTED} more in --json`);
  return withoutPaint([countsOf(reports, base), ...lines].join("\n"), color);
}

export function environmentLine(reports: Report[]): string {
  const { version, environment: by } = reports.find(({ environment }) => environment) ?? {};
  if (!by) return "";
  return `120fps ${version} · browser ${by.browserVersion} · ${by.build} build · times of a mid-range phone, ${by.deviceFactor}× those of this machine`;
}

/** The same shape for every outcome, the worst first. */
export function toJson(reports: Report[], base?: string): string {
  const complete = worstFirst(reports).map((report) => ({
    ...report,
    base: base ?? null,
    environment: report.environment ?? null,
    given: report.given ?? null,
    scaling: report.scaling ?? null,
    error: report.error ? { kind: null, at: null, fix: null, ...report.error } : null,
    metrics: report.metrics.map((metric) => ({ before: null, change: null, ...metric })),
    findings: report.findings.map((finding) => ({ also: [], at: null, status: null, ...finding })),
  }));
  return JSON.stringify(complete, null, 2);
}

/** Markdown for the GitHub job summary. */
export function formatMarkdown(reports: Report[], base?: string): string {
  const rows = worstFirst(reports).map((report) => {
    const [finding] = report.findings.map(labelled);
    const cause = finding
      ? `${finding.title}${finding.at && finding.status !== "fixed" ? ` (\`${place(finding.at)}\`)` : ""}`
      : "";
    const verdict = { pass: "✅ PASS", fail: "❌ FAIL", skip: "➖ SKIP", error: "⚠️ ERROR" }[report.verdict];
    const cells = [verdict, `\`${nameOf(report)}\``, problems(report).join("<br>"), cause];
    return `| ${cells.map((cell) => cell.replaceAll("|", "\\|").replaceAll("\n", " ")).join(" | ")} |`;
  });
  return `### 120fps\n\n${countsOf(reports, base)}\n\n| Verdict | Component | Problem | Main finding |\n|---|---|---|---|\n${rows.join("\n")}\n\n${environmentLine(reports)}\n`;
}

function countsOf(reports: Report[], base?: string): string {
  const of = (verdict: Report["verdict"]) => reports.filter((one) => one.verdict === verdict).length;
  const compared = base ? ` compared with ${base}` : "";
  const measured = reports.length - of("skip");
  const head = measured
    ? `${measured} component${measured === 1 ? "" : "s"}${compared}: ${of("fail")} fail, ${of("error")} error, ${of("pass")} pass`
    : `No component to measure${compared}`;
  return of("skip") ? `${head}; ${of("skip")} not measured` : head;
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
    found.push([change === "slower" ? "red" : "bold", `${times} ${change} than before (${ms(before)})`]);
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

const UNITS: Record<string, string> = { load: "to load the module", idle: "per second without input" };

/** Of a control that another one reveals only the last step; the end stays, since it may be a number. */
function short(name: string): string {
  const step = name.replace(/^.* → /, "then ");
  return step.length > MAX_NAME ? `${step.slice(0, MAX_NAME - 7)}…${step.slice(-6)}` : step;
}

const place = ({ file, line }: Location) => `${file}:${line}`;
const count = (value: number) => Math.round(value).toLocaleString("en-US");
const ms = (value: number) =>
  value < 999.5 ? `${value < 9.95 ? value.toFixed(1) : count(value)} ms` : `${(value / 1000).toPrecision(3)} s`;

/** Goes on below the start of the text and breaks only between words, so a `file:line` stays in one piece. */
export function wrap(text: string, width: number): string {
  const lengthOf = (part: string) => stripVTControlCharacters(part).length;
  return text.replace(/^.+$/gm, (line) => {
    const [lead] = /^ *(\d+\. |→ |note: |[A-Z]{4,5} +|\S.*? {2,}(?=[\d,.]+ m?s\b))?/.exec(
      stripVTControlCharacters(line),
    )!;
    // Under the number of a row, unless that leaves no room on a narrow screen.
    const indent = " ".repeat(lead.length > width / 2 ? 4 : lead.length);
    const lines = [""];
    for (const word of line.match(/ *\S+/g) ?? []) {
      const isFull = lengthOf(lines.at(-1)!.trimEnd()) > indent.length && lengthOf(lines.at(-1)! + word) > width;
      if (isFull) lines.push(indent + word.trimStart());
      else lines[lines.length - 1] += word;
    }
    return lines.join("\n");
  });
}
