import { setTimeout } from "node:timers/promises";
import type { Device } from "./browser.js";
import { shellArgument, COMMAND, relative } from "./command.js";
import { secretsAbove } from "./env.js";
import { emptyReport, tidy } from "./report.js";
import type { Selection, Target } from "./targets.js";
import { status } from "./terminal.js";
import type { Budgets, Report } from "./types.js";

export async function measureAll(
  { targets, skipped, overlay, leftOut }: Selection,
  budgets: Partial<Budgets>,
  device: Promise<Device>,
  onReport: (report: Report) => void,
): Promise<Report[]> {
  const skip = (file: string, message: string): Report => ({
    ...emptyReport(relative(file)),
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
    const options = { device, budgets, exportName, before: overlay, progress };
    const report = tidy(await measure(file, options), secretsAbove(file));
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
  const command = `${COMMAND} ${shellArgument(file, exportName)}`;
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
  if (verdict !== "skip" || !isNamed || !error || error.fix || /component it renders: /.test(error.message)) return;
  const { componentNear, componentUsing } = await import("./targets.js");
  // A file that uses one that only runs on a server does so too.
  const user = /cannot run in a browser/.test(error.message) ? undefined : componentUsing(file);
  const other = user ?? componentNear(file);
  // Said once, and only where there is one.
  const none = other ? "" : " There is no other component here to measure.";
  error.message = error.message.replace(
    / Measure (a component that uses it|the client components it renders)\.$/,
    none,
  );
  if (other)
    error.fix = `Measure ${user ? "a component that uses it" : "another one"}: ${COMMAND} ${shellArgument(other)}`;
}

/** A browser that has just been started has to be there to leave no files behind. */
export async function closeBrowser(device: Promise<Device> | undefined): Promise<void> {
  const started = await Promise.race([device, setTimeout(3000)]).catch(() => {});
  // Now and then it takes half a minute to end; then the exit handler of its driver does it.
  await Promise.race([started?.browser.close(), setTimeout(3000)]);
}
