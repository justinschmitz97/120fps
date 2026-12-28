import path from "node:path";
import { Device } from "./browser.js";
import { shellArgument, COMMAND, relative } from "./command.js";
import { foldersUpTo } from "./files.js";
import { removeCreated } from "./guard.js";
import { whenAlone } from "./keeper.js";
import { isStopped } from "./measure.js";
import { findProject } from "./find-project.js";
import { describeError, formatReport, formatSummary } from "./report.js";
import { closeBrowser, measureAll } from "./run.js";
import { remove, useScratch } from "./scratch.js";
import { forgetSearched } from "./sheets.js";
import { ShortText } from "./short-report.js";
import { forgetTemporary, isStale, recordLoaded, whileMeasuring } from "./stale.js";
import { selectTargets, whatElse, type Target } from "./targets.js";

export interface Job {
  files: string[];
  vs?: string;
  isFull: boolean;
}

/** Without a text the job is still to be done, by another process. */
export interface Answer {
  text?: string;
  isError?: boolean;
  /** This process is not fit for another job. */
  isLast?: boolean;
}

/** Codex gives up after 60 s, and what has started by then still has to end. */
const START_MS = 30_000;
const LATE = "Not started, since the time was up.";
const MAX_BYTES = 2e9;

const hasRecord = recordLoaded();

function foldersOf(targets: Target[]): string[] {
  const directories = [...new Set(targets.map(({ file }) => path.dirname(file)))];
  const folders = directories.flatMap((directory) => {
    try {
      return foldersUpTo(findProject(path.join(directory, "any.tsx")).workspace, directory);
    } catch {
      // It says so when it is measured.
      return [];
    }
  });
  return [...new Set(folders)];
}

/** The names of many cost more than they are worth, since the agent would have to send them back. */
const howToGoOn = (late: string[], files: string[], vs?: string) =>
  late.length <= 10
    ? `Call again with files: ${JSON.stringify(late)}${vs ? ` and vs: "${vs}"` : ""}`
    : `For so many, run: ${[COMMAND, ...files.map((file) => shellArgument(file)), ...(vs ? ["--vs", vs] : [])].join(" ")}`;

const scratch = useScratch();
const device = Device.start();
let hasBrowser = true;
// Added after the browser driver's own exit handler, which ends the browser first.
void device.then(() => process.on("exit", () => remove(scratch))).catch(() => (hasBrowser = false));

async function work({ files, vs, isFull }: Job): Promise<Answer> {
  const start = performance.now();
  forgetSearched();
  const selection = selectTargets(files, vs);
  const { targets, skipped, base } = selection;
  if (isStale(foldersOf(targets))) return { isLast: true };
  if (!targets.length && !skipped.length) return { text: `No component changed since ${base}.\n${whatElse(vs)}` };
  for (const target of targets) {
    const [limit = Infinity, why = ""] = target.latest ?? [];
    target.latest = [start + Math.min(limit, START_MS), limit < START_MS ? why : LATE];
  }

  const short = new ShortText(targets.length === 1);
  const texts: (string | undefined)[] = [];
  const all = await measureAll(selection, {}, device, (report) => {
    texts.push(isFull ? formatReport(report, false) : short.add(report));
  });
  const isLate = (index: number) => all[index]?.error?.message === LATE;
  const reports = all.filter((_, index) => !isLate(index));
  if (all.length > 1 || !files.length)
    texts.push(isFull ? formatSummary(reports, base, false) : short.summary(reports, base));
  const late = targets
    .filter((_, index) => isLate(index))
    .map(({ file, exportName }) => [relative(file), ...(exportName ? [exportName] : [])].join("#"));
  if (late.length)
    texts.push(
      `${late.length} not started within ${START_MS / 1000} s. ${howToGoOn(late, files, vs ?? (files.length ? undefined : "HEAD"))}`,
    );
  return {
    text: texts.filter(Boolean).join("\n"),
    isError: reports.every(({ verdict }) => verdict === "error"),
    // Node.js keeps an import that failed, even when the file or package is there later.
    isLast: reports.some(({ verdict }) => verdict === "error"),
  };
}

// While a config of the project loads, `process.exit` is another one.
const { exit } = process;
whenAlone(() => void closeBrowser(device).finally(() => exit()));
process.on("message", (job: Job) => {
  // Without them the keeper ends this process.
  const signs = setInterval(() => process.connected && process.send?.({ isAlive: true }), 1000);
  void whileMeasuring(() => work(job))
    .catch((error: unknown): Answer => {
      const { message, fix } = describeError(error);
      return { text: `${message}${fix ? `\n→ ${fix}` : ""}`, isError: true };
    })
    .then((answer) => {
      clearInterval(signs);
      // Whatever created them may take them for done.
      const hasCreated = removeCreated();
      const isFit = hasRecord && hasBrowser && !hasCreated && !isStopped() && process.memoryUsage.rss() < MAX_BYTES;
      if (process.connected) process.send?.({ ...answer, isLast: !isFit || answer.isLast });
      forgetTemporary();
    });
});
