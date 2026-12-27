import { appendFileSync, existsSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import type { Device } from "./browser.js";
import { argument, COMMAND, relative } from "./command.js";
import { secretsAbove } from "./env.js";
import { HELP, parseCommand } from "./options.js";
import * as format from "./report.js";
import { remove, useScratch } from "./scratch.js";
import { ShortText } from "./short-report.js";
import type { Selection, Target } from "./targets.js";
import { hasColor, isForAgent, print, show, silenceOthers, status, toStderr, toStdout } from "./terminal.js";
import { UserError, type Budgets, type Report } from "./types.js";

let device: Promise<Device> | undefined;

async function main(): Promise<number> {
  const { help, version, json, vs, init, budgets, positionals } = parseCommand();
  if (help) return print(HELP.replaceAll("npx 120fps", COMMAND));
  if (version) return print(format.VERSION);
  // Its start takes as long as loading the compiler, which the texts above should not wait for.
  if (!init && positionals.some((name) => existsSync(name.replace(/#[\w$]+$/, "")))) await startBrowser(true);
  const { measureOne, selectTargets, whatElse } = await import("./targets.js");
  const selection = selectTargets(positionals, vs);
  const { targets, skipped, base } = selection;
  if (!targets.length && !skipped.length) {
    const error = { message: `No component changed since ${base}.`, fix: whatElse(vs) };
    if (json) return print(format.toJson([{ ...format.emptyReport(""), verdict: "skip", error }], base));
    return print(`${error.message}\n\n${error.fix}`);
  }
  if (init) return writeSidecars(targets);

  silenceOthers();
  if (!device) await startBrowser(targets.length > 0);
  const short = isForAgent && new ShortText(targets.length === 1);
  const reports = await measureAll(selection, budgets, (report) => {
    if (json) return;
    const text = short ? short.add(report) : `${format.formatReport(report, hasColor())}\n`;
    if (text) show(text);
  });
  if (json) print(format.toJson(reports, base));
  else {
    if (reports.length > 1 || !positionals.length)
      show(short ? short.summary(reports, base) : format.formatSummary(reports, base, hasColor()));
    const details = short ? "All details: --json" : format.environmentLine(reports);
    show(targets.length ? details : measureOne());
  }
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, format.formatMarkdown(reports, base));
  return exitCode(reports, targets, positionals.length > 0);
}

function exitCode(reports: Report[], targets: Target[], isNamed: boolean): number {
  const verdicts = new Set(reports.map(({ verdict }) => verdict));
  if (verdicts.has("fail")) return 1;
  const isMissing = reports.some(({ verdict }, index) => verdict === "skip" && targets[index]?.isNamed);
  // A folder may hold files without a component, but not only those.
  const isEmpty = isNamed && !verdicts.has("pass");
  return verdicts.has("error") || isMissing || isEmpty ? 2 : 0;
}

async function writeSidecars(targets: Target[]): Promise<number> {
  const { writeSidecar } = await import("./sidecar.js");
  let code = 0;
  for (const { file, exportName } of targets) {
    try {
      const sidecar = relative(writeSidecar(file, exportName));
      print(`Wrote ${sidecar}. Edit the props, then: ${COMMAND} ${argument(file, exportName)}`);
    } catch (error) {
      code = 2;
      toStderr(`${relative(file)}: ${explain(format.describeError(error))}`);
    }
  }
  return code;
}

async function startBrowser(isNeeded: boolean): Promise<void> {
  const browser = await import("./browser.js");
  const scratch = useScratch();
  if (isNeeded) device = browser.Device.start();
  // Added after the browser driver's own exit handler, which ends the browser first.
  // A failed start is told where the browser is used; here it only leaves nothing to clean up after.
  void Promise.resolve(device)
    .then(() => process.on("exit", () => remove(scratch)))
    .catch(() => {});
}

async function measureAll(
  { targets, skipped, overlay, leftOut }: Selection,
  budgets: Partial<Budgets>,
  onReport: (report: Report) => void,
): Promise<Report[]> {
  const skip = (file: string, message: string): Report => ({
    ...format.emptyReport(relative(file)),
    verdict: "skip",
    error: { message },
  });
  const reports: Report[] = [];
  for (const [index, target] of targets.entries()) {
    const { file, exportName, latest } = target;
    if (latest && performance.now() > latest[0]) {
      reports.push(skip(file, latest[1]));
      continue;
    }
    const label = `${targets.length > 1 ? `${index + 1} of ${targets.length} ` : ""}${relative(file)}`;
    status(`${label}…`, true);
    const { measure } = await import("./measure.js");
    const progress = (step: string) => status(`${label}: ${step}…`);
    const options = { device: device!, budgets, exportName, before: overlay, progress };
    const report = format.tidy(await measure(file, options), secretsAbove(file));
    status("");
    if (!index && leftOut) report.notes.push(`Not measured: ${leftOut} tests, stories and 120fps files.`);
    await addHints(report, target, targets.length === 1 && !overlay);
    reports.push(report);
    onReport(report);
  }
  return [...reports, ...skipped.map((one) => skip(...one))];
}

async function addHints(report: Report, target: Target, isAlone: boolean): Promise<void> {
  const { file, exportName, isNamed, isUser, latest } = target;
  const { metrics, findings, notes, next, verdict, error } = report;
  const command = `${COMMAND} ${argument(file, exportName)}`;
  if (isUser) notes.unshift("Measured because it uses code that changed.");
  const isStillOver = metrics.some(({ total, budget, change }) => change && total > budget);
  if (isStillOver && !metrics.some(({ change }) => change === "slower")) {
    const isExplained = findings.some(({ status }) => status !== "fixed");
    notes.push(`Not slower, but still over budget.${isExplained ? "" : ` To see why: ${command}`}`);
  }
  if (!latest && isAlone && metrics.length) {
    if (verdict === "pass" && report.props.startsWith("made up"))
      next.push(`The props were made up. To measure with real ones: ${command} --init`);
    next.push(`After a change: ${command} --vs HEAD`);
  }
  // A file that uses one that only runs on a server does so too.
  if (verdict !== "skip" || !isNamed || !error || error.fix || error.message.includes("client component")) return;
  const { componentUsing } = await import("./targets.js");
  const user = componentUsing(file);
  if (user) error.fix = `Measure a component that uses it: ${COMMAND} ${argument(user)}`;
}

const explain = ({ message, fix }: { message: string; fix?: string }) => `${message}${fix ? `\n→ ${fix}` : ""}\n`;

process.removeAllListeners("warning");
// While a config of the project loads, `process.exit` is another one.
const { exit } = process;
process.on("SIGINT", () => exit(130));
main()
  .catch((thrown) => {
    status("");
    const file = (thrown instanceof UserError && thrown.file) || "";
    // What reaches this place without a kind of its own is about the command.
    const error = { kind: "usage" as const, fix: `All options: ${COMMAND} --help`, ...format.describeError(thrown) };
    const report = format.tidy({ ...format.emptyReport(file), error });
    if (process.argv.includes("--json")) print(format.toJson([report]));
    toStderr(explain(report.error ?? error));
    return 2;
  })
  .then(async (code) => {
    // Everything is printed by now. A browser that has just been started has to be there to leave no files behind.
    const started = await Promise.race([device, setTimeout(3000)]).catch(() => {});
    // Now and then it takes half a minute to end; then the exit handler of its driver does it.
    await Promise.race([started?.browser.close(), setTimeout(3000)]);
    // A pipe may still be busy with a long report.
    toStdout("", () => exit(code));
  });
