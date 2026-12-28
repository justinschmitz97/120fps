import { readFileSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters, styleText } from "node:util";
import type { Secrets } from "./env.js";
import { CLOSE_CALL } from "./limits.js";
import {
  UserError,
  type Budgets,
  type Finding,
  type Location,
  type Metric,
  type Report,
  type Scaling,
} from "./types.js";

const MAX_FINDINGS = 6;
const MAX_LISTED = 40;
const MAX_UNTRIED = 10;
const MAX_NAME = 26;
const MAX_COLUMN = 42;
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
  requests: [],
  next: [],
});

export const reportAt = () =>
  `https://github.com/justinschmitz97/120fps/issues (120fps ${VERSION}, Node ${process.version}, ${process.platform})`;

/** What the system refuses says nothing about the component. */
const SYSTEM_ERRORS: Record<string, string> = {
  ENAMETOOLONG: "The path is too long for Windows: move the project to a shorter folder.",
  ENOSPC: "The disk is full: free some space, then run it again.",
  EACCES: "No permission: give your user access to that file or folder, then run it again.",
  ENOTDIR: "One of its folders is a file: correct the path. For the temp folder that is TEMP or TMPDIR.",
  EROFS: "The disk is read-only: run it where you may write, and have TEMP or TMPDIR point to such a folder.",
  EPERM:
    "The system refused: close what holds that file, or make sure you may write there (temp folder: TEMP or TMPDIR).",
};

export function describeError(error: unknown): NonNullable<Report["error"]> {
  const { code = "", path: refused = code } = (error ?? {}) as NodeJS.ErrnoException;
  const system = SYSTEM_ERRORS[code];
  if (!(error instanceof UserError) && !system) {
    // Playwright leaves the stack empty where none of its callers is on it.
    const stack = String((error as Error)?.stack || error).split("\n");
    const message = `120fps itself failed: ${stack.slice(0, 4).join("\n")}`;
    return { kind: "internal", message, fix: `Report it: ${reportAt()}` };
  }
  const known: NonNullable<Report["error"]> =
    error instanceof UserError
      ? { message: error.message, ...error.details }
      : { kind: "setup", message: `${system} (${refused})` };
  if (known.kind !== "setup") return known;
  const whose = `This is about this machine or installation, not your component. If 120fps is wrong, report it: ${reportAt()}`;
  return { ...known, fix: known.fix ? `${known.fix}\n${whose}` : whose };
}

/** What an address carries after `?` may let somebody in. */
const QUERY = /((?:\b(?:https?|wss?):\/\/|(?<![\w.])\/)[^\s"'`<>?#]*)\?[^\s"'`<>#)]*=[^\s"'`<>#)]*/g;

/** A part of an address that no person would write: long, or going back and forth between digits and letters, or a long number. */
const TOKEN =
  /(?<=\/)(?:(?=[^/]*\d)(?=[^/]*[a-z])(?![^/]*\.[a-z]\w{1,4}(?:\/|$))[^/]{20,}|(?=(?:[a-z]*\d+[a-z]+){2})[a-z\d]{10,}(?![a-z\d])|\d{9,}(?![a-z\d]))/gi;
export const withoutTokens = (address: string) => address.replace(TOKEN, "…");

/** `user:password@` of an address. */
const LOGIN = /\b([a-z][\w+.-]*:\/\/)[^\s"'`<>/?#@:]*:[^\s"'`<>/?#]*@/gi;

/** A number is not looked for inside another one, nor where the report gives a time or a size. */
function without(text: string, secret: string, isWord: boolean): string {
  if (/^[\d.]+$/.test(secret))
    return text.replace(
      RegExp(`(?<![\\d.])${secret.replaceAll(".", "\\.")}(?!\\.?\\d| ?(ms|s|kB|MB)\\b| ?[%×])`, "g"),
      "***",
    );
  // The setting "info" is no part of "information".
  if (isWord && /^[a-z]+$/i.test(secret)) return text.replace(RegExp(`(?<![a-z])${secret}(?![a-z])`, "gi"), "***");
  return text.replaceAll(secret, "***");
}

/** The one rounding of what is printed, or a note and the table give two numbers; one over its budget stays over it. */
const tenth = (value: number, budget = Infinity) =>
  Math.round((value > budget ? Math.max(value, budget + 0.1) : value) * 10) / 10;

/** Also the beginning that is left of a secret where a text was cut short. */
function hide(text: string, secrets: string[], areWords = false): string {
  const left = (cut: string, secret: string) =>
    secret.split("").findLastIndex((_, end) => end > 2 && cut.endsWith(secret.slice(0, end + 1))) + 1;
  return secrets
    .reduce((text, secret) => without(text, secret, areWords), text)
    .replace(/[^…]+(?=…)/g, (cut) => {
      const length = Math.max(0, ...secrets.map((secret) => left(cut, secret)));
      return length ? `${cut.slice(0, -length)}***` : cut;
    });
}

/** The path of an address, or that of a request to the app's own server. */
const REQUESTED = /(?<=\w:\/\/[^\s"'`<>/]+|\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) )\/[^\s"'`<>,]+/g;

/** What the project says stands in quotes or after a failure. */
const OF_PROJECT =
  /"(?!use (?:client|server)")[^"]*"(?: does not resolve)?|(?<=\b(?:failed|fails|[Ee]rror|built without it|of the app|finished files|style options of \S+|stopped): ).+/gs;

const hideOfProject = (text: string, words: string[]) =>
  [OF_PROJECT, REQUESTED].reduce(
    (text, where) =>
      text.replace(where, (part) => (part.endsWith('" does not resolve') ? part : hide(part, words, true))),
    text,
  );

/** The component's own texts end up in names and messages, so they must not redraw the terminal or flood it. */
export function tidy(report: Report, { known, possible }: Secrets = { known: [], possible: [] }): Report {
  // A path that holds a value of a .env file still has to lead to the file.
  const places = new Set([report, report.error?.at, ...report.findings.map(({ at }) => at)].map((one) => one?.file));
  const given = JSON.stringify(report.given ?? null, (_, value) =>
    typeof value === "string" ? hide(value, possible, true) : value,
  );
  return JSON.parse(
    JSON.stringify(
      { ...report, ...(report.given && { given: JSON.parse(given) }) },
      function (this: { budget?: number }, key, value) {
        if (typeof value === "number") return tenth(value, key === "total" ? this.budget : undefined);
        if (typeof value !== "string") return value;
        const isPlace = places.has(value);
        // A fix is all advice, and its code to copy has quotes.
        const own = isPlace || key === "fix" ? value : hideOfProject(value, possible);
        const shown = isPlace
          ? value
          : hide(own, known).replace(LOGIN, "$1***@").replace(QUERY, "$1?***").replace(REQUESTED, withoutTokens);
        const text = stripVTControlCharacters(shown).replace(/(?!\n)[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ");
        // A fix can hold a whole setup file to copy.
        const line = key === "fix" ? text : text.replace(/\s*\n\s*/g, " ");
        return line.length > MAX_TEXT && key !== "fix" ? `${line.slice(0, MAX_TEXT)}…` : line;
      },
    ),
  );
}

type Style = Parameters<typeof styleText>[0];

const paint = (style: Style, text: string) => styleText(style, text, { validateStream: false });
const withoutPaint = (text: string, color: boolean) => (color ? text : stripVTControlCharacters(text));

const BAD = "redBright";
const COLORS = { fail: BAD, error: BAD, skip: "bold", pass: "bold" } as const;
const WORST_FIRST: Report["verdict"][] = ["fail", "error", "skip", "pass"];

export function nameOf({ file, component }: Report): string {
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
  } else lines.push(...measured(report), ...untriedLines(report));
  const notes = [...report.notes, ...report.next];
  if (notes.length) lines.push("", ...notes.map((note) => `  note: ${note}`));
  // A line break inside a component's text must not pass for a line of ours.
  return withoutPaint(lines.map((line) => line.replaceAll("\n", "\n    ")).join("\n"), color);
}

const STATUS = {
  new: "Added by this change",
  worse: "Costs more since this change",
  remaining: "There before this change too",
  fixed: "Fixed by this change",
};
export const labelled = ({ title, status }: Finding) => (status ? `${STATUS[status]}: ${title}` : title);

/** What a finding explains. */
function groupOf({ id, status, metric, also = [] }: Finding, metrics: Metric[]): string {
  // An exception explains no time.
  const names = id === "error" ? [] : [metric, ...also];
  const failing = names.flatMap((of) => metrics.filter(({ name, fails }) => fails && name === of))[0];
  if (failing && !/remaining|fixed/.test(status ?? ""))
    return `Why ${failing.name} is ${failing.change === "slower" ? "slower" : "over budget"}`;
  return status ? STATUS[status] : "Also found";
}

const byReason = ({ untried }: Report) =>
  Map.groupBy(untried, ({ reason }) => reason.replace(/, so .*| \(\d+ alike\)$/g, ""));

const kindOf = ({ control }: Report["untried"][number]) => control.replace(/^.* → /, "").split(" ")[0];

/** By reason, with what the controls would have been used for; one alone by its name. */
export function untriedLines(report: Report): string[] {
  const groups = byReason(report);
  const texts = [...groups].map(([reason, many]) => {
    const counts = Array.from(Map.groupBy(many, kindOf), ([kind, { length }]) => `${length} ${kind}`).join(", ");
    return `${many.length > 1 ? counts : many[0]?.control} (${reason})`;
  });
  return texts.length ? ["", `  not tried: ${texts.join("; ")}`] : [];
}

function measured(report: Report): string[] {
  const scene = report.scene === "default" ? "" : `, scene "${report.scene}"`;
  const nodes = `${count(report.domNodes)} DOM node${report.domNodes === 1 ? "" : "s"}`;
  const { scaling: by, given } = report;
  const scaling = by ? [`  ${scalingText(by, given?.[by.prop])}`] : [];
  return [
    `  props ${report.props}${scene} · ${nodes}`,
    "",
    ...metricLines(report),
    ...scaling,
    ...findingLines(report),
  ];
}

function metricLines(report: Report): string[] {
  const shown = shownMetrics(report);
  const isCompared = report.metrics.some(({ change }) => change);
  // As the findings call it; a column for the longest, up to a width that still shows the numbers beside it.
  const names = shown.map((metric) => (metric.kind === "update" ? calledAs(metric, report) : metric.name));
  const width = Math.min(MAX_COLUMN, Math.max(MAX_NAME, ...names.map(({ length }) => length)));
  return shown.map((metric, index) => {
    const row = `  ${names[index]?.padEnd(width)}`;
    if (throwsAt(report.findings, metric.name)) return `${row}    ${paint(BAD, "throws")}`;
    const texts = remarks(metric).map(([style, text]) => `  ${paint(style, text)}`);
    if (isCompared && !metric.change) texts.push("  new, no old value");
    return `${row} ${msOf(metric).padStart(9)}${texts.join("")}`;
  });
}

type Ranked = Finding & { group: string; isMinor: boolean };

/** By what they belong to, each group in the order in which the verdict has put its findings. */
export function rankedFindings(report: Report): Ranked[] {
  const { findings, metrics } = report;
  const isMinor = minorIn(report);
  return [...Map.groupBy(findings, (finding) => groupOf(finding, metrics))].flatMap(([group, all]) =>
    all.map((one) => ({ ...one, group, isMinor: isMinor(one) })),
  );
}

function minorIn({ metrics, verdict }: Report): (finding: Finding) => boolean {
  const isFine = verdict === "pass" && metrics.every(({ total, budget }) => total <= budget);
  const mountBudget = metrics.find(({ name }) => name === "mount")?.budget ?? 0;
  // With more data than the few made-up rows it would fail.
  return ({ id, ms }) => isFine && !(id === "superlinear" && ms > mountBudget);
}

function findingLines(report: Report): string[] {
  const all = rankedFindings(report);
  const isGrouped = new Set(all.map(({ group }) => group)).size > 1;
  const findings = all.slice(0, MAX_FINDINGS);
  const lines = findings.flatMap((finding, index) => {
    const isFirst = finding.group !== findings[index - 1]?.group && (finding.status || isGrouped);
    const title = paint("bold", `${finding.isMinor ? "minor: " : `${index + 1}. `}${finding.title}`);
    return [...(isFirst ? [`  ${finding.group}:`] : []), `  ${title}`, ...whatToDo(finding)];
  });
  const left = all.length - findings.length;
  return [...(lines.length ? [""] : []), ...lines, ...(left > 0 ? [`  … ${left} more findings in --json`] : [])];
}

export function whatToDo({ at, fix, ms: cost, metric, also, status, edited }: Finding, placeOf = place): string[] {
  // Its line is one of the old version, and nothing is left to do.
  if (status === "fixed") return [];
  const costs = cost >= 1 ? `~${ms(cost)} ${UNITS[metric] ?? `of ${metric}`}` : metric;
  return [
    `     ${at ? `${placeOf(at)}  ` : ""}${costs}${also?.length ? ` (also slows ${also.join(", ")})` : ""}`,
    ...(edited?.length ? [`     costs more since this changed: ${edited.map(placeOf).join(", ")}`] : []),
    `     → ${fix}`,
  ];
}

export function rowsOf(reports: Report[]): { report: Report; names: string }[] {
  const groups = Map.groupBy(worstFirst(reports), (one) => (one.verdict === "skip" ? one.error?.message : one));
  return [...groups.values()].flatMap((group) => {
    const [report] = group;
    const names = group.slice(0, 3).map(nameOf).join(", ");
    return report ? { report, names: group.length > 3 ? `${names} and ${group.length - 3} more` : names } : [];
  });
}

export function formatSummary(reports: Report[], base?: string, color = false): string {
  const open = reports.filter(({ verdict }) => verdict !== "pass");
  const lines = rowsOf(open).map(
    ({ report, names }) =>
      `${titleOf(report, 5, names)}  ${(problems(report)[0] ?? (report.findings[0] && labelled(report.findings[0])) ?? "").split("\n")[0]}`,
  );
  if (lines.length > MAX_LISTED) lines.splice(MAX_LISTED, Infinity, `… ${lines.length - MAX_LISTED} more in --json`);
  return withoutPaint([countsOf(reports, base), ...lines].join("\n"), color);
}

export function environmentLine(reports: Report[]): string {
  const { version, environment: by } = reports.find(({ environment }) => environment) ?? {};
  if (!by) return "";
  return `120fps ${version} · browser ${by.browserVersion} · ${by.build} build · times of a mid-range phone, ${by.deviceFactor}× those of this machine`;
}

const TEXT = String.raw`"(?:[^"\\\n]|\\.)*"`;
const FLAT = RegExp(String.raw`\{(?:\n *${TEXT}: (?:${TEXT}|[\w.+-]+|\[\]|\{\}),?)+\n *\}`, "g");

export function toJson(reports: Report[], base?: string): string {
  const missing = { kind: "usage", at: null, fix: null };
  // What the text calls by its name has to be among the few that are listed.
  const namedFirst = (report: Report) => {
    const alone = new Set([...byReason(report).values()].flatMap((many) => (many.length === 1 ? many : [])));
    return [...alone, ...report.untried.filter((one) => !alone.has(one))];
  };
  const complete = worstFirst(reports).map((report) => ({
    ...report,
    base: base ?? null,
    environment: report.environment ?? null,
    given: report.given ?? null,
    update: report.update ?? null,
    scaling: report.scaling ?? null,
    error: report.error ? { ...missing, ...(report.verdict === "skip" && { kind: "skip" }), ...report.error } : null,
    metrics: report.metrics.map((metric) => ({ before: null, change: null, ...metric })),
    findings: report.findings.map((finding) => ({
      also: [],
      at: null,
      status: null,
      edited: [],
      ...finding,
      minor: minorIn(report)(finding),
    })),
    untried: namedFirst(report).slice(0, MAX_UNTRIED),
    untriedCount: report.untried.length,
    untriedReasons: Object.fromEntries(
      Array.from(byReason(report), ([reason, many]) => [
        reason,
        Object.fromEntries(Array.from(Map.groupBy(many, kindOf), ([kind, { length }]) => [kind, length])),
      ]),
    ),
  }));
  // An entry of plain values goes on one line: an agent pays for every byte of the indentation.
  return JSON.stringify(complete, null, 2).replace(FLAT, (entry) => entry.replace(/\n */g, " "));
}

export function formatMarkdown(reports: Report[], base?: string): string {
  // GitHub drops what looks like a tag.
  const plain = (text: string) => text.replaceAll("<", "&lt;");
  const rows = rowsOf(reports).map(({ report, names }) => {
    const [finding] = report.findings;
    const { at } = finding?.status === "fixed" ? {} : (finding ?? {});
    const cause = finding ? `${plain(labelled(finding))}${at ? ` (\`${place(at)}\`)` : ""}` : "";
    const verdict = { pass: "✅ PASS", fail: "❌ FAIL", skip: "➖ SKIP", error: "⚠️ ERROR" }[report.verdict];
    const cells = [verdict, `\`${names}\``, problems(report).map(plain).join("<br>"), cause];
    return `| ${cells.map((cell) => cell.replaceAll("|", "\\|").replaceAll("\n", " ")).join(" | ")} |`;
  });
  return `### 120fps\n\n${countsOf(reports, base)}\n\n| Verdict | Component | Problem | Main finding |\n|---|---|---|---|\n${rows.join("\n")}\n\n${environmentLine(reports)}\n`;
}

export function countsOf(reports: Report[], base?: string): string {
  const of = (verdict: Report["verdict"]) => reports.filter((one) => one.verdict === verdict).length;
  const compared = base ? ` compared with ${base}` : "";
  const measured = reports.length - of("skip");
  const head = measured
    ? `${measured} component${measured === 1 ? "" : "s"}${compared}: ${of("fail")} fail, ${of("error")} error, ${of("pass")} pass`
    : `No component to measure${compared}`;
  return of("skip") ? `${head}; ${of("skip")} skipped` : head;
}

/** Times the limit, or times the old number. */
const excess = ({ total, budget, before, change, fails }: Metric) =>
  fails ? total / (change === "slower" ? Math.max(before ?? 0, 0.1) : budget) : 0;

function worstFirst(reports: Report[]): Report[] {
  const worst = ({ metrics }: Report) => Math.max(0, ...metrics.map(excess));
  return WORST_FIRST.flatMap((verdict) =>
    reports.filter((report) => report.verdict === verdict).sort((a, b) => worst(b) - worst(a)),
  );
}

export function problems(report: Report): string[] {
  const { error, metrics, verdict } = report;
  if (error) return [error.message];
  return metrics
    .filter(({ name }) => !throwsAt(report.findings, name))
    .filter(({ fails, total, budget }) => fails || (verdict === "pass" && total > budget))
    .sort((a, b) => excess(b) - excess(a))
    .map((metric) => metricText(metric, report));
}

/** What a step that throws took says nothing about how fast it is. */
export const throwsAt = (findings: Finding[], step: string) =>
  findings.some(({ id, metric, status }) => id === "error" && metric === step && status !== "fixed");

/** As it is called in every output. */
const calledAs = ({ name, kind }: Metric, { update = "same props" }: Pick<Report, "update"> = {}) =>
  kind === "update" ? `update (${update})` : name;

export const metricText = (metric: Metric, report?: Pick<Report, "update">) =>
  [calledAs(metric, report), msOf(metric), ...remarks(metric).map(([, text]) => text)].join(" ");

/** Mount and update always; of the interactions the slowest ones, which is where a user feels it. */
function shownMetrics({ metrics, verdict }: Report): Metric[] {
  const interactions = metrics.filter(({ kind }) => kind === "interaction").sort((a, b) => b.total - a.total);
  return [
    ...metrics.filter(({ kind }) => kind !== "interaction"),
    ...interactions.filter((metric, index) => index < (verdict === "fail" ? 5 : 1) || metric.fails),
  ];
}

function remarks({ total, budget, before = 0, change, fails }: Metric): [Style, string][] {
  const found: [Style, string][] = [];
  if (change !== "slower" && (fails || total > budget))
    found.push([fails ? BAD : "bold", `${fails ? "" : change ? "still " : "barely "}over budget (${budget} ms)`]);
  if (change === "same") found.push(["reset", `same as before (${ms(before)})`]);
  else if (change) {
    const ratio = Math.max(total, before) / Math.max(Math.min(total, before), 0.1);
    const times =
      ratio < 1.95 ? `${Math.round((ratio - 1) * 100)}%` : `${Number(ratio.toFixed(ratio < 9.95 ? 1 : 0))}×`;
    found.push([change === "slower" ? BAD : "bold", `${times} ${change} than before (${ms(before)})`]);
  }
  return found;
}

/** Next to an older version the default budgets do not count, so a slow legacy component does not block every change. */
export const hasBudget = ({ kind, change }: Pick<Metric, "kind" | "change">, budgets: Partial<Budgets>) =>
  !change || budgets[kind] !== undefined;

export function closeCalls(metrics: Metric[], budgets: Partial<Budgets>): string | false {
  const texts = metrics
    .filter((metric) => hasBudget(metric, budgets) && metric.change !== "slower")
    .filter(({ total, budget }) => total > budget / CLOSE_CALL && total <= budget * CLOSE_CALL)
    .map((metric) => `${metric.name} ${msOf(metric)} of ${metric.budget} ms`);
  return texts.length > 0 && `Close to budget, so another run may decide otherwise: ${texts.join(", ")}.`;
}

function scalingText({ prop, points, growth }: Scaling, given?: unknown): string {
  // A list is given as its first item and `… N more`.
  const [, rest] = Array.isArray(given) ? (/^… (\d+) more$/.exec(String(given[1])) ?? []) : [];
  const mounted = rest ? Number(rest) + 1 : given;
  const above = typeof mounted === "number" ? ` (${count(mounted)} above)` : "";
  const costs = points.map((point) => `${ms(point.ms)} with ${point.count}`).join(", ");
  const trend = { flat: "does not grow", linear: "grows with them", superlinear: "grows faster than they do" }[growth];
  return `mount by number of items in \`${prop}\`${above}: ${costs} (${trend})`;
}

const UNITS: Record<string, string> = { load: "of load time, in no step", idle: "per second without input" };

export const place = ({ file, line }: Location) => `${file}:${line}`;
const count = (value: number) => Math.round(value).toLocaleString("en-US");
/** With a decimal when it would look the same as the budget that it is over. */
export function msOf({ total, budget }: Metric): string {
  const shown = tenth(total, budget);
  return shown > budget && Math.round(shown) === budget ? `${shown.toFixed(1)} ms` : ms(shown);
}
const ms = (value: number) =>
  value < 999.5 ? `${value < 9.95 ? value.toFixed(1) : count(value)} ms` : `${(value / 1000).toPrecision(3)} s`;

/** What has to stay on one line: a command to copy, a number with its unit, a limit with what it limits. */
const WHOLE =
  /(?:npx|pnpm|yarn|bunx) 120fps(?: (?:--vs \S+|--budget \S+|--[\w-]+|"[^"]*"|'[^']*'|<file>|\S*[./]\S*))*|(?:(?:(?:barely |still )?over budget|than before|same as before) \()?\d[\d,.]* (?:m?s|kB|MB|DOM)\b\)?/g;
const GLUE = "\u0001";

/** Goes on below the start of the text and breaks only between words, so a `file:line` stays in one piece. */
export function wrap(text: string, width: number): string {
  const lengthOf = (part: string) => stripVTControlCharacters(part).length;
  return text.replace(/^.+$/gm, (padded) => {
    // Columns leave no room on a narrow screen.
    const line = width < 60 ? padded.replace(/(\S) {3,}(?=[\d,.]+ m?s\b)/, "$1  ") : padded;
    const [lead = ""] =
      /^ *(\d+\. |→ |note: |[A-Z]{4,5} +|\S.*? {2,}(?=[\d,.]+ m?s\b))?/.exec(stripVTControlCharacters(line)) ?? [];
    // Under the number of a row, unless that leaves no room on a narrow screen.
    const indent = " ".repeat(lead.length > width / 2 ? 4 : lead.length);
    const lines: string[] = [];
    let last = "";
    const glued = line.replace(WHOLE, (whole) => whole.replaceAll(" ", GLUE));
    for (const word of glued.match(/ *\S+/g) ?? []) {
      const isFull = lengthOf(last.trimEnd()) > indent.length && lengthOf(last + word) > width;
      if (isFull) lines.push(last);
      last = isFull ? indent + word.trimStart() : last + word;
    }
    return [...lines, last].join("\n").replaceAll(GLUE, " ");
  });
}
