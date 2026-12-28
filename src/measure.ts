import { existsSync } from "node:fs";
import path from "node:path";
import { CRASHED, HangError, Stage, type Device } from "./browser.js";
import { bundle } from "./bundle.js";
import { shareOfOthers } from "./busy.js";
import { explainMetrics } from "./causes.js";
import { shellArgument, COMMAND } from "./command.js";
import { noteFewer, noteStyles } from "./compare.js";
import { SERVER_ONLY } from "./failure.js";
import { pathIn, posix } from "./files.js";
import { Interactions } from "./interactions.js";
import { BUSY_SHARE, CLOSE_CALL, MAX_NODES, MIN_ROUNDS, ROUGH, ROUNDS } from "./limits.js";
import { Loader, type Mounted } from "./load.js";
import { collectGarbage } from "./memory.js";
import { checkInstalled } from "./packages.js";
import { findProject } from "./find-project.js";
import { findSetup, findSidecar } from "./project.js";
import { endAtStandstill, noteProgress, Standstill } from "./progress.js";
import { synthesizeProps, type Synthesized } from "./props.js";
import { propsAhead } from "./props-ahead.js";
import { librariesOf } from "./value-writer.js";

import { withNewName } from "./renamed.js";
import { closeCalls, describeError, emptyReport, msOf } from "./report.js";
import {
  NothingToMeasure,
  UserError,
  type Budgets,
  type BundleInput,
  type Overlay,
  type Project,
  type Report,
} from "./types.js";
import { GENERATE_PRISMA } from "./unwritten.js";
import { conclude } from "./verdict.js";
import { remount, RENDERS, Versions, type Measured } from "./versions.js";

interface MeasureOptions {
  /** Still starting while the types are read. */
  device: Promise<Device>;
  /** Those the user set; the others have defaults. */
  budgets: Partial<Budgets>;
  exportName?: string;
  /** What the project looked like at the ref to compare with; null for files that did not exist. */
  before?: Overlay;
  progress?(step: string): void;
}

export async function measure(target: string, options: MeasureOptions): Promise<Report> {
  const report = await attempt(target, options);
  // The system also ends pages when memory is short, so once says nothing about the component.
  return report.error?.message === CRASHED ? attempt(target, options) : report;
}

const UNCHANGED = "Both versions build to the same code, so only one was measured.";
let hasMeasured = false;
/** The component at which the run came to a standstill; whatever comes after it would wait as well. */
let stoppedAt = "";
export const isStopped = () => stoppedAt !== "";

async function attempt(target: string, options: MeasureOptions): Promise<Report> {
  const file = path.resolve(target);
  const cwd = process.cwd();
  const env = { ...process.env };
  const report = emptyReport(posix(path.relative(cwd, file)));
  const buildNotes: string[] = [];
  if (hasMeasured) collectGarbage();
  hasMeasured = true;
  try {
    if (!existsSync(file)) throw new UserError(`${target} does not exist.`);
    if (stoppedAt) {
      const fix = `Measure it by itself: ${COMMAND} ${shellArgument(file)}`;
      throw new NothingToMeasure(`Not measured, since the run stopped at ${stoppedAt}.`, { fix });
    }
    await endAtStandstill(() => run(file, options, report, buildNotes));
  } catch (error) {
    // One component that breaks the tool must not cost the results of the others.
    if (error instanceof Standstill) stoppedAt = report.file;
    if (error instanceof NothingToMeasure) report.verdict = "skip";
    else report.notes = [...new Set([...report.notes, ...buildNotes])];
    report.error = error instanceof HangError ? { kind: "hang", message: error.message } : describeError(error);
    if (/Prisma/.test(report.error.message) && report.notes.some((note) => note.endsWith(GENERATE_PRISMA)))
      report.error.fix = GENERATE_PRISMA;
  } finally {
    process.chdir(cwd);
    restoreEnv(env);
    await release(options.device, report);
  }
  const places = [report.error?.at, ...report.findings.flatMap(({ at, edited = [] }) => [at, ...edited])];
  for (const at of new Set(places)) if (at) at.file = posix(path.relative(cwd, at.file));
  return report;
}

/** The next component may have another config, which must not find what this one has set. */
function restoreEnv(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys({ ...env, ...process.env }))
    // These two the guard against writing sets once for the whole run.
    if (/^(NODE_OPTIONS|KEPT_BY_120FPS)$/.test(name)) continue;
    else if (env[name] === undefined) delete process.env[name];
    else process.env[name] = env[name];
}

/** Frees the browser for the next file, and notes what it had to do with this one. */
async function release(starting: Promise<Device>, report: Report): Promise<void> {
  // After an early error the browser may still be starting, and nobody should wait for that.
  const device = await Promise.race([starting, undefined]);
  if (!device) return;
  // It may have died while warming up.
  if (await Promise.race([device.isWarm, false]).catch(() => false)) {
    const browserVersion = device.browser.version();
    report.environment = { browserVersion, deviceFactor: device.factor, build: "production", rounds: ROUNDS };
  }
  if (device.note) report.notes.unshift(device.note);
  if (device.failure && report.error) report.error = describeError(device.failure);
  device.failure = undefined;
  await device.closePages();
}

async function run(file: string, options: MeasureOptions, report: Report, buildNotes: string[]): Promise<void> {
  const { device, budgets, exportName } = options;
  const progress = (step: string) => {
    noteProgress(step);
    options.progress?.(step);
  };
  const project = findProject(file);
  checkInstalled(project);
  report.update = project.framework.words.update;
  // Tailwind 3, browserslist and friends look for their config in the working directory.
  process.chdir(project.root);
  progress("reading props");
  const sidecar = findSidecar(file, "120fps", exportName);
  const stories = sidecar ? undefined : findSidecar(file, "stories", exportName);
  const made = await synthesize(file, project, !!(sidecar ?? stories), options, report);
  report.component = made.exportName === "default" ? path.basename(file).replace(/\..*$/, "") : made.exportName;

  progress("building");
  const open = (input: BundleInput) => {
    // Built next to the new version, the old one must not mix its notes in.
    const notes = input.overlay ? [] : buildNotes;
    notes.length = 0;
    noteProgress("building");
    const built = bundle(input, notes);
    // From here on no plugin of the project is what everything waits for.
    void Promise.resolve(built).then(
      () => noteProgress("opening the page"),
      () => {},
    );
    return Stage.open(device, built);
  };
  const renamed = options.before && withNewName(options.before, file, made.exportName);
  const loader = new Loader(open, made, report, renamed ?? options.before);
  const [setup, libraries] = [findSetup(file, project), librariesOf(made.source)];
  const input = { file, project, exportName: made.exportName, setup, sidecar, stories, libraries, providers: [] };
  const mounted = await loader
    .load(input)
    .catch((error: Error) => throwUnlessOld(error, input, options.before, new Loader(open, made, emptyReport(""))));
  if (report.domNodes > MAX_NODES) {
    const title = `Renders ${report.domNodes.toLocaleString("en-US")} DOM nodes, too many to measure`;
    const fix = "Render only the rows in view (virtualize) or a page of them.";
    report.findings.push({ id: "large-dom", metric: "mount", ms: 0, title, fix, at: { file, line: 1 } });
    report.verdict = "fail";
    return;
  }
  const before = options.before && (await loadOld(loader, mounted, options.before, renamed, report));
  const isUnchanged = before?.stage.bundle.fingerprint === mounted.stage.bundle.fingerprint;
  const old = isUnchanged ? undefined : before?.stage;
  const versions = new Versions(mounted.stage, old, budgets, report, options.before, isUnchanged);
  if (isUnchanged) report.notes.push(UNCHANGED);
  const missed = before?.stage.bundle.missed.map((name) => pathIn(project.root, name)) ?? [];
  if (missed.length)
    report.notes.push(
      `The old version was built with today's ${missed.join(", ")}, so what changed there does not show.`,
    );

  if (before) noteFewer(report, "mount", mounted.nodes, before.nodes);

  progress("measuring");
  const measured: Measured[] = [];
  const busyShare = await shareOfOthers(await device, async () => {
    measured.push(...(await sampleRenders(versions)));
    progress("interacting");
    measured.push(...(await new Interactions(versions).sample()));
    progress("finding causes");
    await versions.confirm(measured);
  });
  report.metrics = measured.map((one) => versions.metricOf(one));
  await explainMetrics(versions, measured, before?.nodes ?? 0).catch(async (error: Error) => {
    const { message } = (await device).failure ?? error;
    report.notes.push(`Some causes may be missing, since the search for them stopped: ${message.split("\n")[0]}`);
  });
  if (isUnchanged) for (const finding of report.findings) finding.status = "remaining";
  if (options.before) noteStyles(report.notes, measured, versions.current.bundle, options.before);
  addNotes(versions, measured, busyShare);
  conclude(report, versions.current.bundle.files, versions.isCompared ? options.before : undefined);
}

/** The same props for both versions, so without those that only one of them has. */
async function synthesize(
  file: string,
  project: Project,
  hasScenes: boolean,
  { before: overlay, exportName }: MeasureOptions,
  report: Report,
): Promise<Synthesized> {
  const made = (await propsAhead(file, exportName)) ?? synthesizeProps(file, exportName, project, { hasScenes });
  if (typeof overlay?.get(file) !== "string") return made;
  try {
    const known = synthesizeProps(file, made.exportName, project, { overlay }).props.map(([name]) => name);
    const added = made.props.map(([name]) => name).filter((name) => !known.includes(name));
    if (!added.length) return made;
    const shared = synthesizeProps(file, exportName, project, { hasScenes, known });
    const left = added.filter((name) => !shared.props.some(([given]) => given === name));
    if (left.length) report.notes.push(`Not given, since the old version has no such prop: ${left.join(", ")}.`);
    return shared;
  } catch (error) {
    // Building the old version says what is wrong with it.
    if (error instanceof UserError) return made;
    throw error;
  }
}

async function loadOld(
  loader: Loader,
  mounted: Mounted,
  changes: Overlay,
  renamed: Overlay | undefined,
  { notes }: Report,
) {
  const old = renamed && (await loader.loadBefore(mounted, renamed));
  if (old) return old;
  // It was another one after all, and what it said about that is of no use.
  if (renamed) notes.pop();
  return loader.loadBefore(mounted, changes);
}

/** An unchanged component that never worked here says nothing about the change. */
async function throwUnlessOld(
  error: Error,
  input: BundleInput,
  overlay: Overlay | undefined,
  loader: Loader,
): Promise<Mounted> {
  const isBroken = error instanceof UserError && /build|render/.test(error.details.kind ?? "");
  if (!overlay || overlay.get(input.file) !== undefined || !isBroken) throw error;
  const known: unknown = await loader.load({ ...input, overlay }).catch((thrown: unknown) => thrown);
  if (!(known instanceof UserError) || known.message !== error.message) throw error;
  throw new NothingToMeasure(`Fails without the change too: ${error.message}`, error.details);
}

async function sampleRenders(versions: Versions): Promise<Measured[]> {
  const measured: Measured[] = [];
  const isStatic = versions.report.notes.includes(SERVER_ONLY);
  for (const work of RENDERS.filter(({ kind }) => kind === "mount" || !isStatic)) {
    const one: Measured = { ...work, after: [], before: [] };
    try {
      if (one.kind === "update" && !(await remount(versions.current))) continue;
      await versions.sample(one);
      await versions.reportErrors(one.name);
      measured.push(one);
    } catch (error) {
      if (!(error instanceof HangError)) throw error;
      await versions.reportHang(one);
      break;
    }
  }
  return measured;
}

function addNotes(versions: Versions, measured: Measured[], busyShare: number): void {
  const { current, before, gone, idle, report, budgets } = versions;
  const added = report.metrics.filter(
    (metric) => metric.kind === "interaction" && metric.before === undefined && !idle.includes(metric.name),
  );
  const rough = report.metrics.filter(
    ({ total, spread }, index) =>
      (measured[index]?.after.length ?? 0) > MIN_ROUNDS.alone && spread > Math.max(ROUGH.ms, total * ROUGH.share),
  );
  // Two versions feel a busy machine alike, and what is far below its budget stays there.
  const isDoubtful = versions.isCompared
    ? rough.length > 0
    : report.metrics.some(({ total, budget }) => total > budget / CLOSE_CALL);
  const notes = [
    ...report.notes,
    (current.hasFallbackFonts || before?.hasFallbackFonts) &&
      "Fonts did not load within 2 s, so the numbers were taken with fallback fonts.",
    gone.length > 0 &&
      added.length > 0 &&
      `New, so not compared: ${added.map((metric) => `${metric.name} (${msOf(metric)})`).join(", ")}. Gone: ${gone.join(", ")}.`,
    idle.length > 0 && `Not compared, since it did nothing in the old version: ${idle.join(", ")}.`,
    closeCalls(report.metrics, budgets),
    busyShare > BUSY_SHARE
      ? isDoubtful &&
        `Other programs kept ${Math.round(busyShare * 100)} % of the processors busy, so the numbers are rough: run it again later.`
      : rough.map(
          ({ name, spread }) =>
            `${name} varies by ${Math.round(spread)} ms from round to round, so take its number as a rough one. Does it show random data?`,
        ),
    ...current.gaps,
  ];
  report.requests = [...current.network.all];
  report.notes = [...new Set(notes.flat().filter((note) => typeof note === "string"))];
}
