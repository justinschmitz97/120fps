import { existsSync } from "node:fs";
import { cpus } from "node:os";
import path from "node:path";
import { CRASHED, HangError, median, Stage, type Device, type Sample } from "./browser.js";
import { bundle } from "./bundle.js";
import { runChecks } from "./checks.js";
import { compareSamples, isSame, isSamePlace, looksChanged, withStatus } from "./compare.js";
import { diagnose, limitOf, type Work } from "./diagnose.js";
import { discover, fileOld, perform, prepare, watch, type Interaction } from "./interact.js";
import { FAR_TOO_SLOW, Loader, MAX_NODES, SERVER_ONLY } from "./load.js";
import { locateCode, locateStack } from "./locate.js";
import { checkInstalled, findProject, findSetup, findSidecar, posix } from "./project.js";
import { librariesOf, synthesizeProps } from "./props.js";
import { missingParent, outerProviders } from "./providers.js";
import { closeCalls, crowded, describeError, emptyReport, hasBudget } from "./report.js";
import {
  DEFAULT_BUDGETS,
  ENDLESS_LOOP,
  NothingToMeasure,
  UserError,
  type Budgets,
  type BundleInput,
  type Finding,
  type Metric,
  type MetricKind,
  type Overlay,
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

const ROUNDS: Record<MetricKind, number> = { mount: 12, update: 12, interaction: 5 };
const WARMUP_ROUNDS = 2;
const PHASE_LIMIT_MS = 4000;
const MAX_CONTROLS = 8;
const MAX_REVEALED = 6;
/** Counts, not the clock, decide what is tried, so that every run measures the same. */
const MAX_TRIED = 12;
const INTERACTIONS_LIMIT_MS = 60_000;
const DIAGNOSED_INTERACTIONS = 2;
/** Certain bugs, whatever the numbers say. */
const ALWAYS_FAILS: Finding["id"][] = ["error", "hang", "leak", "style-injection"];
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
    report.error = error instanceof HangError ? { kind: "hang", message: error.message } : describeError(error);
  } finally {
    process.chdir(cwd);
    // After an early error the browser may still be starting, and nobody should wait for that.
    const device = await Promise.race([options.device, undefined]);
    // It may have died while warming up.
    if (device && (await Promise.race([device.isWarm, false]).catch(() => false))) {
      const browserVersion = device.browser.version();
      report.environment = { browserVersion, deviceFactor: device.factor, build: "production", rounds: ROUNDS };
    }
    if (device?.note) report.notes.unshift(device.note);
    if (device?.failure && report.error) report.error = describeError(device.failure);
    if (device) device.failure = undefined;
    await device?.closePages();
  }
  const places = [report.error?.at, ...report.findings.flatMap(({ at, edited = [] }) => [at, ...edited])];
  for (const at of new Set(places)) if (at) at.file = posix(path.relative(cwd, at.file));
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
  /** Their times when the first round began. */
  private processors = cpus();
  private readonly untried: Report["untried"] = [];
  /** A click does not add to the list what was there before it. */
  private atStart: string[] = [];

  constructor(
    private readonly file: string,
    private readonly options: MeasureOptions,
    private readonly report: Report,
  ) {}

  private readonly budgetOf = (kind: MetricKind) => this.options.budgets[kind] ?? DEFAULT_BUDGETS[kind];
  /** Where the old version had a file that is somewhere else by now. */
  private readonly origin = (file: string) => this.options.before!.origin(file);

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
    const hasScenes = !!(sidecar ?? stories);
    let made = synthesizeProps(file, exportName, project, { hasScenes });
    if (typeof options.before?.get(file) === "string")
      try {
        const old = synthesizeProps(file, made.exportName, project, { overlay: options.before });
        const known = old.props.map(([name]) => name);
        const added = made.props.map(([name]) => name).filter((name) => !known.includes(name));
        if (added.length) made = synthesizeProps(file, exportName, project, { hasScenes, known });
        const left = added.filter((name) => !made.props.some(([given]) => given === name));
        if (left.length) report.notes.push(`Not given, since the old version has no such prop: ${left.join(", ")}.`);
      } catch (error) {
        // Building the old version says what is wrong with it.
        if (!(error instanceof UserError)) throw error;
      }
    report.component = made.exportName === "default" ? path.basename(file).replace(/\..*$/, "") : made.exportName;

    progress("building");
    const open = (input: BundleInput) => {
      this.buildNotes = [];
      const providers = [...outerProviders(input), ...input.providers];
      return Stage.open(device, bundle({ ...input, providers }, this.buildNotes));
    };
    const loader = new Loader(open, made, report);
    const setup = findSetup(file, project);
    const libraries = librariesOf(made.source);
    const input = { file, project, exportName: made.exportName, setup, sidecar, stories, libraries, providers: [] };
    const mounted = await loader.load(input).catch(async (error: UserError) => {
      const { before } = options;
      const isBroken = error instanceof UserError && /build|render/.test(error.details.kind ?? "");
      if (!before || before.get(file) !== undefined || !isBroken) throw error;
      const old = new Loader(open, made, emptyReport("")).load({ ...input, overlay: before });
      const known: unknown = await old.catch((thrown: unknown) => thrown);
      // An unchanged component that never worked here says nothing about the change.
      if (!(known instanceof UserError) || known.message !== error.message) throw error;
      throw new NothingToMeasure(`Fails without the change too: ${error.message}`, error.details);
    });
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
    this.processors = cpus();
    const measured = await this.sampleRenders();
    progress("interacting");
    measured.push(...(await this.sampleInteractions()));

    progress("finding causes");
    const suspects = measured.filter(({ after, before }) => looksChanged(after, before));
    await this.confirm(suspects);
    await this.recheck(measured.filter((one) => !suspects.includes(one)));
    report.metrics = measured.map((one) => toMetric(one, budgets));
    await this.explain(measured).catch(async (error: Error) => {
      const { message } = (await device).failure ?? error;
      report.notes.push(`Some causes may be missing, since the search for them stopped: ${message.split("\n")[0]}`);
    });
    this.finish(measured);
  }

  /** Both versions in turns, so that a busy moment of the machine hits both. */
  private sides(round: number): Stage[] {
    if (!this.before) return [this.current];
    return round % 2 ? [this.before, this.current] : [this.current, this.before];
  }

  private async replace(stage: Stage): Promise<Stage> {
    const fresh = await stage.reopen();
    if (stage === this.before) this.before = fresh;
    else this.current = fresh;
    return fresh;
  }

  private async sample(one: Measured): Promise<void> {
    const deadline = Date.now() + PHASE_LIMIT_MS;
    const needed = this.before ? 5 : 3;
    const isGoing = (round: number) => round < needed || (Date.now() < deadline && round < ROUNDS.mount);
    for (let round = -WARMUP_ROUNDS; isGoing(round) && !this.isClear(one); round++)
      for (const stage of this.sides(round)) {
        if ((await one.prepare(stage)) === false) continue;
        const cost = await stage.cost(() => one.work(stage));
        if (round >= 0 || (!this.before && cost.total > FAR_TOO_SLOW))
          one[stage === this.current ? "after" : "before"].push(cost);
      }
  }

  /** So far from its budget that another round would change nothing. */
  private isClear({ kind, after }: Measured): boolean {
    if (this.before) return false;
    if (after.length < 3) return after.some(({ total }) => total > FAR_TOO_SLOW);
    const budget = this.budgetOf(kind);
    // The first interaction runs cold.
    const warm = after.slice(Number(kind === "interaction"));
    const { total } = summarize(warm);
    const isFar = total > budget * 2 || (kind === "interaction" && total < budget / 4);
    return total < relevantMs(budget) / 2 || (isFar && warm.length > 2 && spreadOf(warm) < Math.max(1, total / 10));
  }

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

  /** A busy moment of the machine only ever adds time, so of several numbers over the limit the lowest is the best one. */
  private async recheck(measured: Measured[]): Promise<void> {
    for (const one of measured)
      for (const reach of [2, 1.5, 1.5]) {
        const { total, budget, fails, change } = toMetric(one, this.options.budgets);
        if (!fails || change === "slower" || total > budget * reach) break;
        const again = await this.resample(one);
        if (again.after.length && summarize(again.after).total < total) Object.assign(one, again);
      }
  }

  /** Two pages with the same code can differ, so a change has to show up again on new ones, whose samples replace the first. */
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
    let nodes = await this.countAnew();
    const { controls, untried } = await discover(this.current);
    const firsts = controls.slice(0, MAX_CONTROLS);
    this.leaveOut(controls.slice(MAX_CONTROLS), `beyond the first ${MAX_CONTROLS}`);
    this.untried.push(...untried);
    this.atStart = [...controls.map(({ name }) => name), ...untried.map(({ control }) => control)];
    const keysOf = ({ look, label, path }: Interaction) => [`${look} ${label || path}`, `${look} ${path}`];
    const known = new Set(controls.flatMap(keysOf));
    // "Next" can turn into "Finish" at the same place, while a click on "Sort" only gives a row another text.
    const isKnown = (one: Interaction) => keysOf(one).some((key, at) => (!at || one.isInRow) && known.has(key));
    if (this.before) {
      await remount(this.before);
      fileOld(this.oldControls, controls, (await discover(this.before)).controls);
    }
    const measured: Measured[] = [];
    const deadline = Date.now() + INTERACTIONS_LIMIT_MS;
    const tryEach = async (interactions: Interaction[]) => {
      const revealed: Interaction[] = [];
      for (const interaction of interactions) {
        if (Date.now() > deadline) {
          this.leaveOut([interaction], "the interactions took over a minute; run this file on its own");
          continue;
        }
        // A toast that an earlier control left would count for this one. A component that never looks the same is let be.
        if (nodes && (await this.countAnew()) !== nodes) {
          for (const stage of this.sides(0)) await this.replace(stage);
          if ((await this.countAnew()) !== nodes) nodes = 0;
        }
        const result = unmeasured(
          "interaction",
          interaction.name,
          async (stage) => {
            // Where the last round left it, it would hover over the new element before anything is timed.
            if (interaction.kind === "hover") await stage.page.mouse.move(-1, -1);
            const control = this.controlOn(stage, interaction);
            return control ? remount(stage).then(() => prepare(stage, control)) : false;
          },
          (stage) => perform(stage, this.controlOn(stage, interaction)!),
        );
        revealed.push(...(await this.interact(result, interaction)).filter((one) => !isKnown(one)));
        if (result.after.length) measured.push(result);
      }
      return revealed;
    };
    const revealed = await tryEach(firsts);
    const seconds: Interaction[] = [];
    while (firsts.length + seconds.length < MAX_TRIED) {
      const takenFrom = ({ after }: Interaction) => seconds.filter((one) => one.after === after).length;
      // What a click opened, before what only changed; and from each first step one in turn.
      const rankOf = (one: Interaction) => Number(known.has(keysOf(one)[1]!)) * MAX_TRIED + takenFrom(one);
      const free = revealed.filter((one) => !isKnown(one) && takenFrom(one) < MAX_REVEALED);
      const [next] = free.sort((a, b) => rankOf(a) - rankOf(b));
      if (!next) break;
      seconds.push(next);
      for (const key of keysOf(next)) known.add(key);
    }
    const rest = revealed.filter((one) => !isKnown(one));
    this.leaveOut(rest, `beyond ${MAX_REVEALED} per action and ${MAX_TRIED} in all`);
    await tryEach(seconds);
    this.report.untried = [...new Map(this.untried.map((one) => [`${one.control} ${one.reason}`, one])).values()];
    await this.current.takeErrors();
    return measured;
  }

  private countAnew = () => remount(this.current).then(() => this.current.run(() => window.__fps.domNodes()));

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
    const { name, kind, other } = interaction;
    const revealed: Interaction[] = [];
    let [isPointless, left] = [false, ""];
    // Work that shows nothing, or leads to another page, still counts when it is much or new.
    const limit = Math.min(this.budgetOf("interaction"), DEFAULT_BUDGETS.interaction);
    for (let round = 0, rounds = ROUNDS.interaction; round < rounds && !this.isClear(result); round++)
      for (let stage of this.sides(round)) {
        if (!this.controlOn(stage, interaction)) continue;
        try {
          let state = await result.prepare(stage);
          // A lazy part had yet to load, or an earlier control left something behind, like a dismissed banner.
          state ||= (await result.prepare(stage)) || (await result.prepare((stage = await this.replace(stage))));
          if (state !== true && stage === this.before) {
            this.oldControls.delete(name);
            continue;
          }
          if (state !== true) {
            const reason =
              typeof state === "string"
                ? state
                : "its text, its place or whether it is disabled changes with each page load";
            this.leaveOut([interaction], reason);
            result.after = [];
            return revealed;
          }
          // A key that nothing reads, or a handler that does nothing, would pass for a fast interaction.
          const isDoubtful = !round && stage === this.current && kind !== "scroll";
          const codes = isDoubtful ? await stage.run(watch, { kind, path: interaction.path }) : [];
          const cost = await stage.cost(() => result.work(stage));
          let isUnchanged = false;
          if (isDoubtful) [isUnchanged, left] = await stage.run(() => [!window.__fps.hasChanged(), window.__fps.left!]);
          if (isUnchanged && other && !interaction.after) {
            // Maybe this row is the chosen one already, so the next one takes its place, in the old version too.
            for (const one of this.untried) if (one.control === other.name) one.control = name;
            const old = this.oldControls.get(name);
            if (old?.other) this.oldControls.set(other.name, { ...old, ...old.other });
            Object.assign(interaction, other, { other: undefined });
            result.name = other.name;
            return this.interact(result, interaction);
          }
          result[stage === this.current ? "after" : "before"].push(cost);
          const isFast = cost.total < relevantMs(this.budgetOf("interaction"));
          // The first one ran cold. When the second is far below the budget, a hover needs no others.
          if (kind === "hover" && round === 1 && isFast && !this.before) [rounds, result.after] = [round, [cost]];
          if (round) continue;
          // Without a body a handler does nothing.
          const isHandled = codes.some((code) => !/\{\s*\}$/.test(code) && locateCode(stage, code));
          if (stage === this.current) isPointless = !!left || (isUnchanged && !isHandled);
          // Cold it takes longest, so this one is enough to leave it out.
          if (isPointless && !this.before && cost.total < limit) rounds = 1;
          if (stage === this.current && kind === "type") await this.tryMoreText(result, interaction);
          if (!interaction.after && kind !== "hover")
            revealed.push(...(await this.findRevealed(stage, interaction, revealed)));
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
    // Next to an old version there are too few to do without the cold one.
    if (!this.before && result.after.length > 2) result.after.shift();
    await this.reportErrors(name);
    if (!isPointless || summarize(result.after).total >= limit || looksChanged(result.after, result.before))
      return revealed;
    result.after = [];
    this.leaveOut([interaction], left ? `it ${left}` : "nothing in the document changed, so there is nothing to time");
    return revealed;
  }

  /** Controls to try after this one; the old version only remembers its own. */
  private async findRevealed(stage: Stage, interaction: Interaction, known: Interaction[]): Promise<Interaction[]> {
    const after = this.controlOn(stage, interaction);
    const { controls, untried } = await discover(stage);
    const revealed = controls.map((next) => ({ ...next, name: `${interaction.name} → ${next.name}`, after }));
    if (stage === this.current) {
      this.untried.push(...untried.filter(({ control }) => !this.atStart.includes(control)));
      return revealed;
    }
    fileOld(this.oldControls, known, revealed);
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
    const thrownBy = async (stage: Stage) =>
      (await stage.takeErrors()).map(({ message, stack }) => ({ message, at: locateStack(stage, stack) }));
    const known = this.before ? await thrownBy(this.before) : [];
    const isKnown = (one: (typeof known)[0]) =>
      known.some((old) => old.message === one.message && isSamePlace(one, old, this.origin));
    const error = (await thrownBy(this.current)).find((one) => !isKnown(one));
    if (!error) return;
    const { message, at } = error;
    if (missingParent(message).name)
      return void notes.push(`${metric} needs what the app has around it, so its number is not usable: ${message}`);
    // Forms and clients check what they get, and that was made up.
    if (/\binvalid|\bmust be\b|\bis required\b/i.test(message))
      return void notes.push(
        `${metric} does not accept the made-up values, so its number is not usable. Give it real ones with --init: ${message}`,
      );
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
      return void this.report.notes.push(`${name} takes over 15 s or never ends, in the old version too.`);
    }
    const at = await this.current.stuckAt(() => attempt(this.current));
    const title = `${name} takes over 15 s or never ends`;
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
    if (!this.before) findings.push(...checks.findings);
    if (checks.failure) throw checks.failure;
    if (!this.before) return;
    const known = (await runChecks(this.before, 0.6)).findings;
    const compared = await this.compare(checks.findings, known, () => runChecks(this.current, 0.6));
    // The first look at the old version may have missed it, or timed it too low.
    const isNew = ({ status, ms }: Finding) => status === "new" && ms > 0;
    const old = compared.some(isNew) ? (await runChecks(this.before, 0.6)).findings : [];
    findings.push(...compared.flatMap((one) => (isNew(one) ? withStatus([one], old, this.origin).slice(0, 1) : one)));
    // What one metric lost and another still has is not fixed, and what is new in one of them is new.
    const has = (status: Finding["status"], cause: Finding) =>
      findings.some((one) => one.status === status && isSame(one, cause, this.origin));
    this.report.findings = findings
      .filter((one) => !isFixed(one) || !(has("new", one) || has("remaining", one)))
      .map((one) => (one.status === "remaining" && one.ms && has("new", one) ? { ...one, status: "new" } : one));
  }

  /** The old side was also asked what is only close to a limit, so "fixed" needs the new one asked alike. */
  private async compare(found: Finding[], known: Finding[], askCloser: () => Promise<{ findings: Finding[] }>) {
    const compared = withStatus(found, known, this.origin);
    if (!compared.some(isFixed)) return compared;
    const near = withStatus((await askCloser()).findings, known, this.origin);
    return [...compared.filter((one) => !isFixed(one)), ...near.filter(isFixed)];
  }

  private async findCauses(measured: Measured, { total, budget, fails, change }: Metric): Promise<Finding[]> {
    const { after, before } = measured;
    // What was tried last may have left something behind here, too.
    if ((await measured.prepare(this.current)) === false) await this.replace(this.current);
    const subject = { ...measured, fails, relevantMs: fails ? 1 : relevantMs(budget) };
    const askCloser = async (stage: Stage, samples: Sample[]) => {
      const { causes } = await diagnose(stage, { ...subject, cost: summarize(samples) }, 0.6);
      return { findings: causes };
    };
    // A metric this fast has no cause that would be listed.
    const found =
      total > subject.relevantMs
        ? await diagnose(this.current, { ...subject, cost: summarize(after) })
        : { causes: [], rest: undefined };
    if (found.rest) this.report.notes.push(found.rest);
    if (!this.before) return found.causes;
    // Explaining the old version takes time, and behind a number that did not move only counted renders can be new.
    const isSteady = change === "same";
    const isCompared = before.length && (!isSteady || found.causes.some(isCounted));
    const known = isCompared ? (await askCloser(this.before, before)).findings : [];
    const causes = isSteady
      ? withStatus(found.causes, known, this.origin)
      : await this.compare(found.causes, known, () => askCloser(this.current, after));
    // What was only close to its limit was no cause to fix.
    const oldLimit = isCompared ? limitOf({ ...subject, cost: summarize(before) }) : 0;
    const hasGrown = this.report.domNodes > this.nodesBefore * 1.1;
    // Only a number that moved tells a change from what the profiler happened to see this time.
    return causes.flatMap((cause): Finding[] => {
      if (isFixed(cause)) return cause.ms >= oldLimit && change === "faster" ? [cause] : [];
      const wasThere = (isSteady && !(isCompared && isCounted(cause))) || (cause.id === "large-dom" && !hasGrown);
      return [wasThere ? { ...cause, status: "remaining" } : cause];
    });
  }

  private finish(measured: Measured[]): void {
    const { report, current } = this;
    const { metrics } = report;
    const notes = [
      ...report.notes,
      (current.hasFallbackFonts || this.before?.hasFallbackFonts) &&
        "Fonts did not load within 2 s, so the numbers were taken with fallback fonts.",
      closeCalls(metrics, this.options.budgets),
      crowded(this.processors, cpus()),
      ...metrics.map(
        ({ name, total, spread }, index) =>
          measured[index]!.after.length > 3 &&
          spread > Math.max(4, total * 0.4) &&
          `${name} varies by ${Math.round(spread)} ms from round to round, so take its number as a rough one. Does it show random data?`,
      ),
      ...current.gaps,
    ];
    report.notes = [...new Set(notes.filter((note) => typeof note === "string"))];
    const failing = metrics.filter(({ fails }) => fails).map(({ name }) => name);
    // Keys only matter when something renders again, which a server component never does.
    const found = report.findings.filter(({ id }) => id !== "remount" || !report.notes.includes(SERVER_ONLY));
    if (this.before) for (const finding of found) finding.status ??= "new";
    report.findings = mergeFindings(found, failing);
    const isBug = ({ id, at, ms }: Finding) => ALWAYS_FAILS.includes(id) || (id === "idle-work" && at && ms);
    // Next to an older version the causes of a metric fail through its number, the rest when it is new.
    const isAdded = ({ id, metric, ms, status }: Finding) =>
      status === "new" && (ALWAYS_FAILS.includes(id) || (ms > 0 && !metrics.some(({ name }) => name === metric)));
    const fails = failing.length || found.some(this.before ? isAdded : isBug);
    report.verdict = fails ? "fail" : "pass";
    const { before } = this.options;
    const edited = current.bundle.files.filter((file) => before?.get(file) !== undefined);
    for (const finding of report.findings)
      if (finding.status === "new" && finding.ms && finding.at && !edited.includes(finding.at.file)) {
        finding.status = "worse";
        finding.edited = edited.slice(0, 3).map((file) => ({ file, line: before!.editedLine(file) }));
      }
  }
}

const unmount = (stage: Stage) => stage.step("unmount");
const render = (stage: Stage) => stage.step("render", stage.scene);
const remount = (stage: Stage) => unmount(stage).then(() => render(stage));

function spreadOf(samples: Sample[]): number {
  const sorted = samples.map(({ total }) => total).sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.75) - 1]! - sorted[Math.floor(sorted.length * 0.25)]!;
}

export function toMetric({ name, kind, after, before }: Measured, budgets: Partial<Budgets>): Metric {
  const { total, layout } = summarize(after);
  const comparison = before.length > 2 ? compareSamples(after, before) : undefined;
  const budget = budgets[kind] ?? DEFAULT_BUDGETS[kind];
  // Two runs on a quiet machine can differ by a tenth, and nobody should have to look into that.
  const isOver = hasBudget({ kind, ...comparison }, budgets) && total > budget * 1.1;
  const fails = comparison?.change === "slower" || isOver;
  return { name, kind, total, layout, spread: spreadOf(after), budget, ...comparison, fails };
}

function summarize(samples: Sample[]): Sample {
  const of = (key: keyof Sample) => median(samples.map((sample) => sample[key]));
  return { total: of("total"), script: of("script"), layout: of("layout"), layouts: of("layouts") };
}

const STATUS: Finding["status"][] = [undefined, "new", "remaining", "fixed"];
/** Causes that are the same in every run, unlike what the profiler happens to see. */
const isCounted = ({ id }: Finding) => id === "wasted-renders" || id === "remount" || id === "cascade";
const isFixed = ({ status }: Finding) => status === "fixed";

/** The same cause shows up in several metrics; it is one thing to fix. What makes the component fail comes first. */
export function mergeFindings(findings: Finding[], failing: string[]): Finding[] {
  const rank = ({ id, metric }: Finding) => {
    if (id === "error" || id === "hang") return 2;
    return Number(ALWAYS_FAILS.includes(id) || failing.includes(metric));
  };
  // Which line of a function is the slowest may change from one metric to the next.
  const about = ({ at, title, subject }: Finding) => subject ?? (at ? `${at.file}:${at.line}` : title);
  // By status too, so that a cause that is gone does not hide the one that took its place on the same line.
  const groups = Map.groupBy(findings, (finding) => `${finding.status} ${finding.id} ${about(finding)}`);
  // Only numbers of one metric can be compared, so an almost equal one from where the most is lost comes first.
  const lost = (metric: string) => findings.reduce((sum, one) => sum + (one.metric === metric ? one.ms : 0), 0);
  const place = ({ finding }: { finding: Finding }) => STATUS.indexOf(finding.status);
  return [...groups.values()]
    .map((group) => {
      const { ms } = group.reduce((a, b) => (b.ms > a.ms ? b : a));
      const near = group.filter((one) => one.ms >= ms * 0.75);
      const { subject, ...worst } = near.reduce((a, b) => (lost(b.metric) > lost(a.metric) ? b : a));
      const also = [...new Set(group.map(({ metric }) => metric))].filter((metric) => metric !== worst.metric);
      return { finding: { ...worst, also }, rank: Math.max(...group.map(rank)) };
    })
    .sort((a, b) => place(a) - place(b) || b.rank - a.rank || b.finding.ms - a.finding.ms)
    .map(({ finding }) => finding);
}
