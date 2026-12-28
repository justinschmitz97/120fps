import { HangError, type Stage } from "./browser.js";
import { isSamePlace, looksChanged } from "./compare.js";
import type { Work } from "./diagnose.js";
import { contentOf } from "./files.js";
import {
  DEFAULT_BUDGETS,
  FAR_TOO_SLOW,
  MIN_CHANGE,
  relevantMs,
  RETRIED,
  CLEARLY_BELOW,
  FAR_FROM_BUDGET,
  MIN_ROUNDS,
  PHASE_LIMIT_MS,
  ROUNDS,
  STEADY,
  TOO_LONG,
  WARMUP_ROUNDS,
} from "./limits.js";
import { locateStack } from "./locate.js";
import { missingParent } from "./missing-provider.js";
import { spreadOf, summarize } from "./samples.js";
import {
  ENDLESS_LOOP,
  type Budgets,
  type Location,
  type Metric,
  type MetricKind,
  type Overlay,
  type Report,
  type Sample,
} from "./types.js";
import { toMetric, type Sampled } from "./verdict.js";

export type Measured = Work & Sampled;

const unmount = (stage: Stage) => stage.step("unmount");
export const remount = (stage: Stage) => stage.run((scene) => window.__fps.remount(scene), stage.scene);
const render = (stage: Stage) => stage.step("render", stage.scene);

export const RENDERS: Omit<Measured, "after" | "before">[] = [
  { kind: "mount", name: "mount", prepare: unmount, work: render },
  { kind: "update", name: "update", prepare: remount, work: (stage) => stage.step("update") },
];

/** Too little for any change to count, or less than half of what one takes. */
function isDecided(after: Sample[], before: Sample[]): boolean {
  const least = Math.min(after.length, before.length);
  const isTiny = [...after, ...before].every(({ total }) => total < MIN_CHANGE.tiny.ms);
  if (least < MIN_ROUNDS.alone || isTiny) return least >= MIN_ROUNDS.alone;
  const [now, then] = [after, before].map((samples) => summarize(samples).total) as [number, number];
  const counts = Math.max(MIN_CHANGE.tiny.ms, then * MIN_CHANGE.share);
  return least >= MIN_ROUNDS.compared && Math.abs(now - then) < counts * CLEARLY_BELOW;
}

/** The component as it is and, when asked to compare, as it was: measured side by side. */
export class Versions {
  constructor(
    public current: Stage,
    public before: Stage | undefined,
    readonly budgets: Partial<Budgets>,
    readonly report: Report,
    private readonly changes?: Overlay,
    /** Both build to the same code: next to each other they would only show how much the machine varies. */
    readonly isUnchanged = false,
  ) {}

  /** Controls that only the old version has. */
  readonly gone: string[] = [];
  /** Controls that work by now and did nothing in the old version. */
  readonly idle: string[] = [];
  readonly budgetOf = (kind: MetricKind) => this.budgets[kind] ?? DEFAULT_BUDGETS[kind];
  /** Where the old version had a file that is somewhere else by now. */
  readonly origin = (file: string) => this.changes?.origin(file) ?? file;

  get isCompared(): boolean {
    return !!this.before || this.isUnchanged;
  }

  metricOf(one: Measured): Metric {
    return toMetric(this.isUnchanged ? { ...one, before: one.after } : one, this.budgets);
  }

  /** Both in turns, so that a busy moment of the machine hits both. */
  sides(round = 0): Stage[] {
    if (!this.before) return [this.current];
    return round % 2 ? [this.before, this.current] : [this.current, this.before];
  }

  async replace(stage: Stage): Promise<Stage> {
    const fresh = await stage.reopen();
    if (stage === this.before) this.before = fresh;
    else this.current = fresh;
    return fresh;
  }

  async replaceAll(): Promise<void> {
    for (const stage of this.sides()) await this.replace(stage);
  }

  async sample(one: Measured): Promise<void> {
    const deadline = Date.now() + PHASE_LIMIT_MS;
    const needed = this.before ? MIN_ROUNDS.compared : MIN_ROUNDS.alone;
    const isGoing = (round: number) => round < needed || (Date.now() < deadline && round < ROUNDS.mount);
    for (let round = -WARMUP_ROUNDS; isGoing(round) && !this.isClear(one); round++)
      for (const stage of this.sides(round)) {
        if ((await one.prepare(stage)) === false) continue;
        const cost = await stage.cost(() => one.work(stage));
        if (round >= 0 || (!this.before && cost.total > FAR_TOO_SLOW))
          one[stage === this.current ? "after" : "before"].push(cost);
      }
    this.current.device.level([...one.after, ...one.before]);
  }

  /** So far from its budget, or so close to the old version, that another round would change nothing. */
  isClear({ kind, after, before }: Measured): boolean {
    if (this.before) return isDecided(after, before);
    if (this.isUnchanged && !this.budgets[kind]) return isDecided(after, after);
    if (after.length < MIN_ROUNDS.alone) return after.some(({ total }) => total > FAR_TOO_SLOW);
    const budget = this.budgetOf(kind);
    // The first interaction runs cold.
    const warm = after.slice(Number(kind === "interaction"));
    const { total } = summarize(warm);
    const { above, below } = FAR_FROM_BUDGET;
    const isFar = total > budget * above || (kind === "interaction" && total < budget * below);
    const isSteady = warm.length >= MIN_ROUNDS.alone && spreadOf(warm) < Math.max(STEADY.ms, total * STEADY.share);
    return total < relevantMs(budget) * CLEARLY_BELOW || (isFar && isSteady);
  }

  private async resample(one: Measured): Promise<Pick<Measured, "after" | "before">> {
    const again: Measured = { ...one, after: [], before: [] };
    try {
      await this.sample(again);
      return again;
    } catch (error) {
      if (!(error instanceof HangError)) throw error;
      await this.replaceAll();
      return { after: [], before: [] };
    }
  }

  /** Looks twice at what decides the verdict: at what seems to have changed, and at what is not far over its budget. */
  async confirm(measured: Measured[]): Promise<void> {
    const suspects = measured.filter(({ after, before }) => looksChanged(after, before));
    // Two pages with the same code can differ, so a change has to show up again on new ones, whose samples replace the first.
    if (suspects.length) await this.replaceAll();
    for (const suspect of suspects) {
      const { after, before } = await this.resample(suspect);
      if (after.length && before.length) Object.assign(suspect, { after, before });
      else
        this.report.notes.push(`${suspect.name} could not be measured a second time, so its change is not confirmed.`);
    }
    // A busy moment of the machine only ever adds time, so of several numbers over the limit the lowest is the best one.
    for (const one of measured.filter((one) => !suspects.includes(one)))
      for (const times of RETRIED) {
        const { total, budget, fails, change } = this.metricOf(one);
        if (!fails || change === "slower" || total > budget * times) break;
        const again = await this.resample(one);
        if (again.after.length && summarize(again.after).total < total) Object.assign(one, again);
      }
  }

  /** Errors the old version throws as well are not the change's fault. */
  async reportErrors(metric: string): Promise<void> {
    if (this.isUnchanged) return void (await this.current.takeErrors(metric));
    const { notes, findings } = this.report;
    const thrownBy = async (stage: Stage) =>
      (await stage.takeErrors(metric)).map(({ message, stack }) => ({ message, at: locateStack(stage, stack) }));
    const known = this.before ? await thrownBy(this.before) : [];
    const error = (await thrownBy(this.current)).find(
      (one) => !known.some((old) => old.message === one.message && isSamePlace(one, old, this.origin)),
    );
    if (!error) return;
    const { message, at } = error;
    const useless = "so its number is not usable";
    if (missingParent(message).name) notes.push(`${metric} needs what the app has around it, ${useless}: ${message}`);
    else if (at && (await this.usesMadeUpData(at)))
      notes.push(`${metric} does not work with the made-up data, ${useless}: ${message}`);
    // Forms and clients check what they get, and that was made up.
    else if (/\binvalid|\bmust be\b|\bis required\b/i.test(message))
      notes.push(`${metric} does not accept the made-up values, ${useless}. Give it real ones with --init: ${message}`);
    else if (!at)
      notes.push(`${metric} throws inside a library, maybe since the app around it is missing, ${useless}: ${message}`);
    else {
      const fix = "Fix the exception, then measure again.";
      const title = `${metric} throws: ${message || "an error without a message"}`;
      findings.push({ id: "error", metric, ms: 0, title, fix, at });
    }
  }

  /** Whether the line works with a value that would come from a server, a store or a context. */
  private async usesMadeUpData({ file, line }: Location): Promise<boolean> {
    const names = await this.current.run(() => [...(window.__fps.madeUp ?? [])]);
    const words = new Set(contentOf(file)?.split("\n")[line - 1]?.match(/\w+/g));
    return names.some((name) => words.has(name));
  }

  /** The page is stuck, so it is replaced; a second try under the debugger shows where it loops. */
  async reportHang({ name, prepare, work }: Measured, old: Stage | null = this.before ?? null): Promise<void> {
    const title = `${name} ${TOO_LONG} or never ends`;
    const inBoth = `${title}, in the old version too.`;
    const attempt = async (stage: Stage) => {
      if ((await prepare(stage)) !== false) await work(stage);
    };
    await this.replace(this.current);
    if (this.isUnchanged) return void this.report.notes.push(inBoth);
    const thrown = old && (await attempt(old).catch((error: unknown) => error));
    if (old && thrown instanceof HangError) {
      await this.replace(old);
      return void this.report.notes.push(inBoth);
    }
    const { at, fix = ENDLESS_LOOP } = await this.current.stuckAt(() => attempt(this.current));
    this.report.findings.push({ id: "hang", metric: name, ms: 0, title, fix, at });
    await this.replace(this.current);
  }
}
