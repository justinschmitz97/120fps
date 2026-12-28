import { appendFileSync, existsSync } from "node:fs";
import path from "node:path";
import type { Device } from "./browser.js";
import { shellArgument, COMMAND, relative, splitTarget } from "./command.js";
import { isFile } from "./files.js";
import { writtenByBuilds } from "./guard.js";
import { HELP, parseCommand } from "./options.js";
import { readAhead } from "./props-ahead.js";
import * as format from "./report.js";
import { closeBrowser, measureAll } from "./run.js";
import { remove, useScratch } from "./scratch.js";
import { ShortText } from "./short-report.js";
import type { Target } from "./targets.js";
import { hasColor, isForAgent, print, show, silenceOthers, status, toStderr, toStdout } from "./terminal.js";
import { UserError, type Report } from "./types.js";

let device: Promise<Device> | undefined;

async function main(): Promise<number> {
  const { help, version, json, vs, init, budgets, positionals } = parseCommand();
  if (help) return print(HELP.replaceAll("npx 120fps", COMMAND));
  if (version) return print(format.VERSION);
  // The start of both takes as long as loading the compiler, which the texts above should not wait for.
  if (!init) {
    const named = positionals.map(splitTarget);
    if (named[0] && isFile(named[0].name)) readAhead(path.resolve(named[0].name), vs, named[0].exportName);
    if (named.some(({ name }) => existsSync(name))) await startBrowser(true);
  }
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
  const reports = await measureAll(selection, budgets, device!, (report) => {
    if (json) return;
    const text = short ? short.add(report) : `${format.formatReport(report, hasColor())}\n`;
    if (text) show(text);
  });
  if (json) {
    // Who reads only the JSON has to learn it too.
    const changed = await changedWhileRan();
    if (changed) reports[0]?.notes.push(changed);
    print(format.toJson(reports, base));
  } else {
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

let written: Promise<string> | undefined;

function changedWhileRan(): Promise<string> {
  // Only a hint, for which no result may be lost.
  return (written ??= writtenByBuilds()
    .catch(() => ({ files: [], programs: [] }))
    .then(({ files, programs }) => {
      const names = files.length > 5 ? [...files.slice(0, 5), `${files.length - 5} more`] : files;
      const started = programs.length ? `, maybe ${programs.slice(0, 3).join(" or ")}` : "";
      const why = `If nobody saved them, a plugin or config started a program that did${started}.`;
      return files.length ? `Changed while this ran: ${names.join(", ")}. ${why}` : "";
    }));
}

/** Apart from the results, which may go into a file. */
async function tellWritten(): Promise<void> {
  const changed = await changedWhileRan();
  if (changed) toStderr(`${changed}\n`);
}

async function writeSidecars(targets: Target[]): Promise<number> {
  const { writeSidecar } = await import("./sidecar.js");
  let code = 0;
  for (const { file, exportName } of targets) {
    try {
      const sidecar = relative(writeSidecar(file, exportName));
      print(`Wrote ${sidecar}. Edit the props, then: ${COMMAND} ${shellArgument(file, exportName)}`);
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
    // Everything is printed by now.
    await Promise.all([device && tellWritten(), closeBrowser(device)]);
    // A pipe may still be busy with a long report.
    toStdout("", () => exit(code));
  });
