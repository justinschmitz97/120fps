import { existsSync } from "node:fs";
import path from "node:path";
import { CRASHED, HangError, median, Stage, type Device, type Sample } from "./browser.js";
import { bundle, type BundleInput } from "./bundle.js";
import { compareSamples, looksSlower, type Overlay } from "./compare.js";
import { runChecks } from "./checks.js";
import { diagnose, type Work } from "./diagnose.js";
import { discover, lookAt, perform, prepare, type Interaction } from "./interact.js";
import { Loader, SERVER_ONLY } from "./load.js";
import { locateStack } from "./locate.js";
import { checkInstalled, findProject, findSetup, findSidecar, posix } from "./project.js";
import { librariesOf, synthesizeProps } from "./props.js";
import { missingParent, outerProviders } from "./providers.js";
import { closeCalls, describeError, emptyReport } from "./report.js";
import {
  DEFAULT_BUDGETS,
  ENDLESS_LOOP,
  NothingToMeasure,
  UserError,
  type Budgets,
  type Finding,
  type Metric,
  type MetricKind,
  type Report,
} from "./types.js";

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

const ROUNDS = 12;
const WARMUP_ROUNDS = 2;
const PHASE_LIMIT_MS = 4000;
const MAX_CONTROLS = 8;
const MAX_REVEALED = 3;
/** Counts, not the clock, decide what is tried, so that every run measures the same. */
const MAX_TRIED = 12;
const INTERACTIONS_LIMIT_MS = 60_000;
const INTERACTION_ROUNDS = 5;
const DIAGNOSED_INTERACTIONS = 2;
/** Beyond, every mount takes seconds and gigabytes. */
const MAX_NODES = 100_000;
/** Certain bugs, whatever the numbers say. */
const ALWAYS_FAILS: Finding["id"][] = ["error", "hang", "leak"];
/** What a fix has to save to be worth it, in a metric that passes. */
const relevantMs = (budget: number) => Math.min(10, budget / 4);

export async function measure(target: string, options: MeasureOptions): Promise<Report> {
  const report = await attempt(target, options);
  // The system also ends pages when memory is short, so once says nothing about the component.
  return report.error?.message === CRASHED ? attempt(target, options) : report;
}

async function attempt(target: string, options: MeasureOptions): Promise<Report> {
  const file = path.resolve(target);
  const report = emptyReport(posix(path.relative(process.cwd(), file)));
  const cwd = process.cwd();
  const run = new Run(file, options, report);
  try {
    if (!existsSync(file)) throw new UserError(`${target} does not exist.`);
    await run.execute();
  } catch (error) {
    // One component that breaks the tool must not cost the results of the others.
    if (error instanceof NothingToMeasure) report.verdict = "skip";
    else report.notes = [...new Set([...report.notes, ...run.buildNotes])];
    const cause = run.failure ?? error;
    report.error = cause instanceof HangError ? { kind: "hang", message: cause.message } : describeError(cause);
  } finally {
    process.chdir(cwd);
    // After an early error the browser may still be starting, and nobody should wait for that.
    const device = await Promise.race([options.device, undefined]);
    if (device) {
      const rounds = { mount: ROUNDS, update: ROUNDS, interaction: INTERACTION_ROUNDS };
      const browserVersion = device.browser.version();
      report.environment = { browserVersion, deviceFactor: device.factor, build: "production", rounds };
    }
    if (device?.note) report.notes.unshift(device.note);
    await device?.closePages();
  }
  for (const entry of [report.error, ...report.findings])
    if (entry?.at) entry.at = { ...entry.at, file: posix(path.relative(cwd, entry.at.file)) };
  return report;
}

interface Measured extends Work {
  kind: MetricKind;
  after: Sample[];
  before: Sample[];
}

function unmeasured(kind: MetricKind, name: string, prepare: Work["prepare"], work: Work["work"]): Measured {
  return { kind, name, prepare, work, after: [], before: [] };
}

class Run {
  private current!: Stage;
  private before?: Stage;
  private nodesBefore = 0;
  private readonly oldControls = new Map<string, Interaction>();
  buildNotes: string[] = [];
  private readonly untried: Report["untried"] = [];
  /** A click does not add to the list what was there before it. */
  private atStart: string[] = [];

  constructor(
    private readonly file: string,
    private readonly options: MeasureOptions,
    private readonly report: Report,
  ) {}

  get failure(): UserError | undefined {
    return this.current?.failure ?? this.before?.failure;
  }

  async execute(): Promise<void> {
    const { file, options, report } = this;
    const { device, exportName, budgets, progress = () => {} } = options;
    const project = findProject(file);
    checkInstalled(project);
    // Tailwind 3, browserslist and friends look for their config in the working directory.
    process.chdir(project.root);
    progress("reading props");
    const sidecar = findSidecar(file, "120fps", exportName);
    const stories = sidecar ? undefined : findSidecar(file, "stories", exportName);
    const made = synthesizeProps(file, exportName, project, { hasScenes: !!(sidecar ?? stories) });
    report.component = made.exportName === "default" ? path.basename(file).replace(/\..*$/, "") : made.exportName;

    progress("building");
    const open = async (input: BundleInput) => {
      this.buildNotes = [];
      const providers = [...outerProviders(input), ...input.providers];
      const built = await bundle({ ...input, providers }, this.buildNotes);
      return Stage.open(await device, built);
    };
    const loader = new Loader(open, made, report);
    const setup = findSetup(file, project);
    const libraries = librariesOf(made.source);
    const input = { file, project, exportName: made.exportName, setup, sidecar, stories, libraries, providers: [] };
    const mounted = await loader.load(input);
    if (report.domNodes > MAX_NODES) {
      const title = `Renders ${report.domNodes.toLocaleString("en-US")} DOM nodes, too many to measure`;
      const fix = "Render only the rows in view (virtualize) or a page of them.";
      report.findings.push({ id: "large-dom", metric: "mount", ms: 0, title, fix, at: { file, line: 1 } });
      report.verdict = "fail";
      return;
    }
    const before = options.before && (await loader.loadBefore(mounted, options.before));
    this.current = mounted.stage;
    this.before = before?.stage;
    this.nodesBefore = before?.nodes ?? 0;

    progress("measuring");
    const measured = await this.sampleRenders();
    progress("interacting");
    measured.push(...(await this.sampleInteractions()));

    progress("finding causes");
    if (this.before) await this.confirm(measured.filter(({ after, before }) => looksSlower(after, before)));
    else await this.recheck(measured);
    report.metrics = measured.map((one) => toMetric(one, budgets));
    await this.explain(measured).catch((error: Error) => {
      const { message } = this.failure ?? error;
      report.notes.push(`Some causes may be missing, since the search for them stopped: ${message.split("\n")[0]}`);
    });
    this.finish();
  }

  /** Both versions in turns, so that a busy moment of the machine hits both. */
  private sides(round: number): Stage[] {
    if (!this.before) return [this.current];
    return round % 2 ? [this.before, this.current] : [this.current, this.before];
  }

  /** A new page in place of one that is stuck or worn out. */
  private async replace(stage: Stage): Promise<Stage> {
    const fresh = await stage.reopen();
    if (stage === this.before) this.before = fresh;
    else this.current = fresh;
    return fresh;
  }

  private async sample(one: Measured): Promise<void> {
    const deadline = Date.now() + PHASE_LIMIT_MS;
    const needed = this.before ? 5 : 3;
    for (let round = -WARMUP_ROUNDS; round < ROUNDS && (round < needed || Date.now() < deadline); round++)
      for (const stage of this.sides(round)) {
        if ((await one.prepare(stage)) === false) continue;
        const cost = await stage.cost(() => one.work(stage));
        if (round >= 0) one[stage === this.current ? "after" : "before"].push(cost);
      }
  }

  /** The samples of another try, none when the page hangs. */
  private async resample(one: Measured): Promise<Pick<Measured, "after" | "before">> {
    const again: Measured = { ...one, after: [], before: [] };
    try {
      await this.sample(again);
      return again;
    } catch (error) {
      if (!(error instanceof HangError)) throw error;
      for (const stage of this.sides(0)) await this.replace(stage);
      return { after: [], before: [] };
    }
  }

  /** A busy moment of the machine only ever adds time, so the lower one of two numbers over the limit is the better one. */
  private async recheck(measured: Measured[]): Promise<void> {
    for (const one of measured) {
      const { total, budget, fails } = toMetric(one, this.options.budgets);
      if (!fails || total > budget * 2) continue;
      const { after } = await this.resample(one);
      if (after.length && summarize(after).total < total) one.after = after;
    }
  }

  /** Two pages with the same code can differ, so a slowdown has to show up again on new ones, whose samples replace the first. */
  private async confirm(suspects: Measured[]): Promise<void> {
    if (suspects.length) for (const stage of this.sides(0)) await this.replace(stage);
    for (const suspect of suspects) {
      const { after, before } = await this.resample(suspect);
      if (after.length && before.length) Object.assign(suspect, { after, before });
      else
        this.report.notes.push(`${suspect.name} could not be measured a second time, so its change is not confirmed.`);
    }
  }

  private async sampleRenders(): Promise<Measured[]> {
    const mount = unmeasured("mount", "mount", unmount, render);
    const update = unmeasured("update", "update", remount, (stage) => stage.step("update"));
    const measured: Measured[] = [];
    for (const one of this.report.notes.includes(SERVER_ONLY) ? [mount] : [mount, update])
      try {
        await this.sample(one);
        await this.reportErrors(one.name);
        measured.push(one);
      } catch (error) {
        if (!(error instanceof HangError)) throw error;
        await this.reportHang(one, !!this.before);
        break;
      }
    return measured;
  }

  private async sampleInteractions(): Promise<Measured[]> {
    await remount(this.current);
    const { controls, untried } = await discover(this.current);
    const queue = controls.slice(0, MAX_CONTROLS);
    this.leaveOut(controls.slice(MAX_CONTROLS), `only the first ${MAX_CONTROLS} controls are measured`);
    this.untried.push(...untried);
    this.atStart = [...controls.map(({ name }) => name), ...untried.map(({ control }) => control)];
    const keysOf = ({ id, label, path }: Interaction) => [`${id} ${label || path}`, `${id} ${path}`];
    const known = new Set(controls.flatMap(keysOf));
    if (this.before) {
      await remount(this.before);
      for (const control of (await discover(this.before)).controls) this.oldControls.set(control.name, control);
    }
    const measured: Measured[] = [];
    const deadline = Date.now() + INTERACTIONS_LIMIT_MS;
    for (const interaction of queue) {
      if (Date.now() > deadline) {
        this.leaveOut([interaction], "the interactions took over a minute; run this file on its own");
        continue;
      }
      const result = unmeasured(
        "interaction",
        interaction.name,
        (stage) => remount(stage).then(() => prepare(stage, this.controlOn(stage, interaction)!)),
        (stage) => perform(stage, this.controlOn(stage, interaction)!),
      );
      const revealed = await this.interact(result, interaction);
      // "Next" can turn into "Finish" at the same place, while a click on "Sort" only gives a row another text.
      const fresh = revealed.filter((one) => !keysOf(one).some((key, at) => (!at || one.isInRow) && known.has(key)));
      const added = fresh.splice(0, Math.min(MAX_REVEALED, MAX_TRIED - queue.length));
      for (const key of added.flatMap(keysOf)) known.add(key);
      queue.push(...added);
      this.leaveOut(fresh, `only ${MAX_REVEALED} controls that an action reveals and ${MAX_TRIED} in all are measured`);
      if (result.after.length) measured.push(result);
    }
    this.report.untried = [...new Map(this.untried.map((one) => [`${one.control} ${one.reason}`, one])).values()];
    await this.current.takeErrors();
    return measured;
  }

  private leaveOut(controls: Interaction[], reason: string): void {
    this.untried.push(...controls.map(({ name }) => ({ control: name, reason })));
  }

  /** Matched by name, since the change may have moved or added controls. */
  private controlOn(stage: Stage, interaction: Interaction): Interaction | undefined {
    const old = this.oldControls.get(interaction.name);
    return stage === this.before ? old && { ...old, key: interaction.key, text: interaction.text } : interaction;
  }

  /** Samples one control on both versions and returns the controls that only show up after it. */
  private async interact(result: Measured, interaction: Interaction): Promise<Interaction[]> {
    const { name } = interaction;
    const revealed: Interaction[] = [];
    let isUnchanged = false;
    for (let round = 0; round < INTERACTION_ROUNDS; round++)
      for (let stage of this.sides(round)) {
        if (!this.controlOn(stage, interaction)) continue;
        try {
          let state = await result.prepare(stage);
          // An earlier control left something behind that outlives the component, like a dismissed banner.
          if (!state) state = await result.prepare((stage = await this.replace(stage)));
          if (state !== true && stage === this.before) {
            this.oldControls.delete(name);
            continue;
          }
          if (state !== true) {
            const reason = typeof state === "string" ? state : "its text or its place changes with each page load";
            this.leaveOut([interaction], reason);
            result.after = [];
            return revealed;
          }
          // A key that nothing reads, or a handler that does nothing, would pass for a fast interaction.
          const isDoubtful = !round && stage === this.current && /click|press|drag/.test(interaction.kind);
          const look = () => stage.run(lookAt, interaction.kind === "press");
          const seen = isDoubtful && (await look());
          const cost = await stage.cost(() => result.work(stage));
          if (seen) isUnchanged = seen === (await look());
          result[stage === this.current ? "after" : "before"].push(cost);
          if (round) continue;
          if (stage === this.current && interaction.kind === "type") await this.tryMoreText(result, interaction);
          if (!interaction.after) revealed.push(...(await this.findRevealed(stage, interaction)));
        } catch (error) {
          if (!(error instanceof HangError)) throw error;
          if (stage === this.current) {
            await this.reportHang(result, this.oldControls.has(name));
            result.after = [];
            return revealed;
          }
          this.report.notes.push(`${name} froze the old version.`);
          await this.replace(stage);
          this.oldControls.delete(name);
        }
      }
    if (!this.oldControls.has(name)) result.before = [];
    await this.reportErrors(name);
    // One round alone is too noisy to decide this, and work that shows nothing still counts.
    if (isUnchanged && summarize(result.after).total < DEFAULT_BUDGETS.update) {
      result.after = [];
      this.leaveOut([interaction], "nothing in the document changed, so there is nothing to time");
    }
    return revealed;
  }

  /** Controls to try after this one; the old version only remembers its own. */
  private async findRevealed(stage: Stage, interaction: Interaction): Promise<Interaction[]> {
    const after = this.controlOn(stage, interaction);
    const { controls, untried } = await discover(stage);
    const revealed = controls.map((next) => ({ ...next, name: `${interaction.name} → ${next.name}`, after }));
    if (stage === this.current) {
      this.untried.push(...untried.filter(({ control }) => !this.atStart.includes(control)));
      return revealed;
    }
    for (const control of revealed) this.oldControls.set(control.name, control);
    return [];
  }

  /** Some fields only react from the third letter on: goes on with it, and leaves its page, when it shows more or costs more. */
  private async tryMoreText(result: Measured, interaction: Interaction): Promise<void> {
    const first = { key: interaction.key, text: undefined };
    const countNodes = () => this.current.run(() => window.__fps.domNodes());
    const nodes = await countNodes();
    Object.assign(interaction, first.key === "a" ? { key: "n", text: "an" } : { key: "3", text: "12" });
    if ((await result.prepare(this.current)) === true) {
      const cost = await this.current.cost(() => result.work(this.current));
      const added = (await countNodes()) - nodes;
      const isSlower = cost.total > result.after[0]!.total * 1.25 + 4;
      if (added > 0 || (!added && isSlower)) return void (result.after = [cost]);
    }
    Object.assign(interaction, first);
    await result.prepare(this.current);
    await result.work(this.current);
  }

  /** Errors the old version throws as well are not the change's fault. */
  private async reportErrors(metric: string): Promise<void> {
    const { notes, findings } = this.report;
    const [error] = await this.current.takeErrors();
    const known = (await this.before?.takeErrors()) ?? [];
    if (!error || known.some(({ message }) => message === error.message)) return;
    const { stack } = error;
    // Validators throw their findings as formatted JSON.
    const message = error.message.length > 200 ? `${error.message.slice(0, 199)}…` : error.message;
    if (missingParent(message).name)
      return void notes.push(`${metric} needs what the app has around it, so its number is not usable: ${message}`);
    // Forms and clients check what they get, and that was made up.
    if (/\binvalid|\bmust be\b|\bis required\b/i.test(message))
      return void notes.push(
        `${metric} does not accept the made-up values, so its number is not usable. Give it real ones with --init: ${message}`,
      );
    const at = locateStack(this.current, stack);
    if (!at)
      return void notes.push(
        `${metric} throws inside a library, maybe since the app around it is missing, so its number is not usable: ${message}`,
      );
    const fix = "Fix the exception; the numbers for this step are not usable.";
    const title = `${metric} throws: ${message || "an error without a message"}`;
    findings.push({ id: "error", metric, ms: 0, title, fix, at });
  }

  /** The page is stuck, so it is replaced; a second try under the debugger shows where it loops. */
  private async reportHang({ name, prepare, work }: Measured, hasOldVersion: boolean): Promise<void> {
    const attempt = async (stage: Stage) => {
      if ((await prepare(stage)) !== false) await work(stage);
    };
    await this.replace(this.current);
    const thrown = hasOldVersion && (await attempt(this.before!).catch((error: unknown) => error));
    if (thrown instanceof HangError) {
      await this.replace(this.before!);
      return void this.report.notes.push(`${name} never finishes, in the old version neither.`);
    }
    const at = await this.current.stuckAt(() => attempt(this.current));
    const title = `${name} never finishes`;
    this.report.findings.push({ id: "hang", metric: name, ms: 0, title, fix: ENDLESS_LOOP, at });
    await this.replace(this.current);
  }

  private async explain(measured: Measured[]): Promise<void> {
    const { metrics, findings } = this.report;
    const worst = ({ total, before = 0 }: Metric) => Math.max(total, before);
    const slowest = metrics
      .filter(({ kind }) => kind === "interaction")
      .sort((a, b) => worst(b) - worst(a))
      .slice(0, DIAGNOSED_INTERACTIONS);
    const rendersFaster = metrics.some(({ kind, change }) => kind !== "interaction" && change === "faster");
    for (const [index, metric] of metrics.entries()) {
      const { kind, total, budget, fails, change } = metric;
      // Explaining the old version takes time. A faster render already shows what interactions gained.
      const isFaster = change === "faster" && !(kind === "interaction" && rendersFaster);
      const isAsked = this.before ? isFaster || total > budget : total > relevantMs(budget);
      if (fails || (isAsked && (kind !== "interaction" || slowest.includes(metric))))
        findings.push(...(await this.findCauses(measured[index]!, metric)));
    }
    const checks = await runChecks(this.current);
    this.report.scaling = checks.scaling;
    if (!this.before) return void findings.push(...checks.findings);
    const known = (await runChecks(this.before, 0.6)).findings;
    let compared = withStatus(checks.findings, known);
    // The old side was also asked what is only close to a limit, so "fixed" needs the new one asked alike.
    if (compared.some(isFixed)) {
      const near = withStatus((await runChecks(this.current, 0.6)).findings, known);
      compared = [...compared.filter((one) => !isFixed(one)), ...near.filter(isFixed)];
    }
    findings.push(...compared);
    // What one metric lost and another still has is not fixed.
    this.report.findings = findings.filter(
      (gone) => !isFixed(gone) || !findings.some((one) => !isFixed(one) && isSame(one, gone)),
    );
  }

  /** Next to an older version each cause is new, remaining or fixed. */
  private async findCauses(measured: Measured, { total, budget, fails, change }: Metric): Promise<Finding[]> {
    const { after, before } = measured;
    const subject = { ...measured, fails, relevantMs: fails ? 1 : relevantMs(budget) };
    // A metric this fast has no cause that would be listed.
    const found =
      total > subject.relevantMs
        ? await diagnose(this.current, { ...subject, cost: summarize(after) })
        : { causes: [], rest: undefined };
    if (found.rest) this.report.notes.push(found.rest);
    if (!this.before) return found.causes;
    // Explaining the old version takes time, and behind a number that did not move there is nothing new or fixed.
    const isCompared = before.length && change !== "same";
    const known = isCompared ? await diagnose(this.before, { ...subject, cost: summarize(before) }) : undefined;
    const causes = withStatus(found.causes, known?.causes);
    const hasGrown = this.report.domNodes > this.nodesBefore * 1.1;
    const hasNew = causes.some(({ status }) => status === "new");
    // Only a number that moved tells a change from what the profiler happened to see this time.
    return causes.flatMap((cause): Finding[] => {
      if (isFixed(cause)) return change === "faster" || (change !== "same" && hasNew) ? [cause] : [];
      const wasThere = change === "same" || (cause.id === "large-dom" && !hasGrown);
      return [wasThere ? { ...cause, status: "remaining" } : cause];
    });
  }

  private finish(): void {
    const { report, current } = this;
    const { metrics } = report;
    const notes = [
      ...report.notes,
      (current.hasFallbackFonts || this.before?.hasFallbackFonts) &&
        "Fonts did not load within 2 s, so the numbers were taken with fallback fonts.",
      closeCalls(metrics),
      ...metrics.map(
        ({ name, total, spread }) =>
          spread > Math.max(4, total * 0.4) &&
          `${name} varies by ${Math.round(spread)} ms from round to round, so take its number as a rough one. Does it show random data?`,
      ),
      ...current.gaps,
    ];
    report.notes = [...new Set(notes.filter((note) => typeof note === "string"))];
    const failing = metrics.filter(({ fails }) => fails).map(({ name }) => name);
    const found = report.findings;
    if (this.before) for (const finding of found) finding.status ??= "new";
    report.findings = mergeFindings(found, failing);
    const isBug = ({ id, at }: Finding) => ALWAYS_FAILS.includes(id) || (id === "idle-work" && at);
    // Next to an older version the causes of a metric fail through its number, the rest when it is new.
    const isAdded = ({ id, metric, status }: Finding) =>
      status === "new" && (ALWAYS_FAILS.includes(id) || !metrics.some(({ name }) => name === metric));
    const fails = failing.length || found.some(this.before ? isAdded : isBug);
    report.findings.sort((a, b) => STATUS.indexOf(a.status) - STATUS.indexOf(b.status));
    report.verdict = fails ? "fail" : "pass";
  }
}

const unmount = (stage: Stage) => stage.step("unmount");
const render = (stage: Stage) => stage.step("render", stage.scene);
const remount = (stage: Stage) => unmount(stage).then(() => render(stage));

function spreadOf(samples: Sample[]): number {
  const sorted = samples.map(({ total }) => total).sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.75) - 1]! - sorted[Math.floor(sorted.length * 0.25)]!;
}

function toMetric({ name, kind, after, before }: Measured, budgets: Partial<Budgets>): Metric {
  const { total, layout } = summarize(after);
  const comparison = before.length > 2 ? compareSamples(after, before) : undefined;
  const budget = budgets[kind] ?? DEFAULT_BUDGETS[kind];
  // Next to an older version the default budgets do not count, so a slow legacy component does not block every change.
  const hasBudget = !comparison || budgets[kind] !== undefined;
  return {
    name,
    kind,
    total,
    layout,
    spread: spreadOf(after),
    budget,
    ...comparison,
    fails: comparison?.change === "slower" || (hasBudget && total > budget),
  };
}

function summarize(samples: Sample[]): Sample {
  const of = (key: keyof Sample) => median(samples.map((sample) => sample[key]));
  return { total: of("total"), script: of("script"), layout: of("layout"), layouts: of("layouts") };
}

/** There can only be one of these per component, wherever it is located this time. */
const SINGLE: Finding["id"][] = ["superlinear", "idle-work", "large-dom"];

/** Their titles start with the function, and another one in the same file is another cause. */
const NAMED: Finding["id"][] = ["hot-function", "layout-thrash", "style-injection"];
const STATUS: Finding["status"][] = ["new", "remaining", "fixed"];
const isFixed = ({ status }: Finding) => status === "fixed";

function isSame(a: Finding, b: Finding): boolean {
  if (a.id !== b.id || SINGLE.includes(a.id)) return a.id === b.id;
  return a.at?.file === b.at?.file && (!NAMED.includes(a.id) || a.title.split(" ")[0] === b.title.split(" ")[0]);
}

/** Each finding as new or remaining, then those of the old version that are gone, as fixed. */
function withStatus(findings: Finding[], known: Finding[] = []): Finding[] {
  const left = [...known];
  const wasThere = (finding: Finding) => known.some(({ title }) => title === finding.title);
  const current = findings
    .toSorted((a, b) => Number(wasThere(b)) - Number(wasThere(a)))
    .map((finding): Finding => {
      const index = left.findIndex((old) => isSame(finding, old) && finding.ms <= old.ms * 1.5 + 2);
      // Without a cost it is the number that tells: one leak more in the same file is a new one.
      if (index >= 0 && !finding.ms) left.splice(index, 1);
      return { ...finding, status: index < 0 ? "new" : "remaining" };
    });
  const gone = left.filter((old) => !old.ms || !findings.some((finding) => isSame(finding, old)));
  return [...current, ...gone.map((old): Finding => ({ ...old, status: "fixed" }))];
}

/** The same cause shows up in several metrics; it is one thing to fix. What makes the component fail comes first. */
function mergeFindings(findings: Finding[], failing: string[]): Finding[] {
  const rank = ({ id, metric }: Finding) => {
    if (id === "error" || id === "hang") return 2;
    return Number(ALWAYS_FAILS.includes(id) || failing.includes(metric));
  };
  const groups = Map.groupBy(findings, ({ id, at, title }) => `${id} ${at ? `${at.file}:${at.line}` : title}`);
  return [...groups.values()]
    .map((group) => {
      const worst = group.reduce((a, b) => (b.ms > a.ms ? b : a));
      const metric = [...new Set(group.map(({ metric }) => metric))].join(", ");
      return { finding: { ...worst, metric }, rank: Math.max(...group.map(rank)) };
    })
    .sort((a, b) => b.rank - a.rank || b.finding.ms - a.finding.ms)
    .map(({ finding }) => finding);
}
