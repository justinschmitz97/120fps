import { HangError, type Stage } from "./browser.js";
import { looksChanged, noteFewer } from "./compare.js";
import { discover, fileOld, perform, prepare, type Interaction } from "./interact.js";
import { DEFAULT_BUDGETS, MIN_ROUNDS, relevantMs, ROUNDS, TRIED } from "./limits.js";
import { locateCode } from "./locate.js";
import { isReplaced } from "./renamed.js";
import { isClearlySlower, summarize } from "./samples.js";
import type { Report, Sample } from "./types.js";
import { remount, type Measured, type Versions } from "./versions.js";

const NEVER_THE_SAME = "its text, its place or whether it is disabled changes with each page load";

interface Trial {
  /** On the page after the first round. */
  nodes?: number;
  result: Measured;
  interaction: Interaction;
  revealed: Interaction[];
  rounds: number;
  hasChanged?: boolean;
  isPointless: boolean;
  left: string;
}

type Ended = "again" | "of no use" | void;

const keysOf = ({ look, label, path }: Interaction): [exact: string, place: string] => [
  `${look} ${label || path}`,
  `${look} ${path}`,
];
const countNodes = (stage: Stage) => stage.run(() => window.__fps.domNodes());

export class Interactions {
  private readonly old = new Map<string, Interaction>();
  private readonly untried: Report["untried"] = [];
  private readonly measured: Measured[] = [];
  private readonly deadline = Date.now() + TRIED.latestMs;
  /** A click does not add to the list what was there before it. */
  private atStart: string[] = [];
  private readonly known = new Set<string>();
  /** On the page as it starts; 0 for a component that never looks the same, which is let be. */
  private nodes = 0;
  private nodesAtStart = 0;
  /** Of the old version. */
  private nodesBefore = 0;

  constructor(private readonly versions: Versions) {}

  async sample(): Promise<Measured[]> {
    const { versions, known } = this;
    this.nodes = this.nodesAtStart = await this.countAnew();
    const { controls, untried } = await discover(versions.current);
    const firsts = controls.slice(0, TRIED.first);
    this.leaveOut(controls.slice(TRIED.first), `only the first ${TRIED.first} are tried`);
    this.untried.push(...untried);
    this.atStart = [...controls.map(({ name }) => name), ...untried.map(({ control }) => control)];
    for (const key of controls.flatMap(keysOf)) known.add(key);
    if (versions.before) {
      await remount(versions.before);
      this.nodesBefore = await countNodes(versions.before);
      const gone = fileOld(this.old, controls, (await discover(versions.before)).controls);
      versions.gone.push(...gone.map(({ name }) => name));
    }
    const revealed = await this.tryEach(firsts);
    const seconds = this.pick(revealed, TRIED.all - firsts.length);
    const rest = revealed.filter((one) => !this.isKnown(one));
    this.leaveOut(rest, `only ${TRIED.revealed} per action and ${TRIED.all} in all are tried`);
    await this.tryEach(seconds);
    versions.report.untried = [...new Map(this.untried.map((one) => [`${one.control} ${one.reason}`, one])).values()];
    await versions.current.takeErrors();
    return this.measured;
  }

  /** "Next" can turn into "Finish" at the same place, while a click on "Sort" only gives a row another text. */
  private isKnown(one: Interaction): boolean {
    const [exact, place] = keysOf(one);
    return this.known.has(exact) || (one.isInRow && this.known.has(place));
  }

  /** What a click opened, before what only changed; and from each first step one in turn. */
  private pick(revealed: Interaction[], count: number): Interaction[] {
    const picked: Interaction[] = [];
    while (picked.length < count) {
      const takenFrom = ({ after }: Interaction) => picked.filter((one) => one.after === after).length;
      const rankOf = (one: Interaction) => Number(this.known.has(keysOf(one)[1])) * TRIED.all + takenFrom(one);
      const free = revealed.filter((one) => !this.isKnown(one) && takenFrom(one) < TRIED.revealed);
      const [next] = free.sort((a, b) => rankOf(a) - rankOf(b));
      if (!next) break;
      picked.push(next);
      for (const key of keysOf(next)) this.known.add(key);
    }
    return picked;
  }

  private async tryEach(interactions: Interaction[]): Promise<Interaction[]> {
    const { versions } = this;
    const revealed: Interaction[] = [];
    for (const interaction of interactions) {
      if (Date.now() > this.deadline) {
        this.leaveOut([interaction], "the interactions took over a minute; run this file on its own");
        continue;
      }
      // A toast that an earlier control left would count for this one.
      if (this.nodes && (await this.countAnew()) !== this.nodes) {
        await versions.replaceAll();
        if ((await this.countAnew()) !== this.nodes) this.nodes = 0;
      }
      // Just mounted to count its nodes, and nothing has touched it since.
      let isFresh = this.nodes > 0 && interaction.kind !== "hover";
      const result: Measured = {
        kind: "interaction",
        name: interaction.name,
        prepare: async (stage) => {
          // Where the last round left it, it would hover over the new element before anything is timed.
          if (interaction.kind === "hover") await stage.page.mouse.move(-1, -1);
          const control = this.controlOn(stage, interaction);
          if (!control) return false;
          if (!isFresh || stage !== versions.current) await remount(stage);
          else isFresh = false;
          return prepare(stage, control);
        },
        work: async (stage) => {
          const control = this.controlOn(stage, interaction);
          if (control) await perform(stage, control);
        },
        after: [],
        before: [],
      };
      revealed.push(...(await this.tryOut(result, interaction)).filter((one) => !this.isKnown(one)));
      if (result.after.length) this.measured.push(result);
    }
    return revealed;
  }

  private countAnew = () => remount(this.versions.current).then(() => countNodes(this.versions.current));

  private leaveOut(controls: Interaction[], reason: string): void {
    this.untried.push(...controls.map(({ name }) => ({ control: name, reason })));
  }

  /** Matched by name, since the change may have moved or added controls. */
  private controlOn(stage: Stage, interaction: Interaction): Interaction | undefined {
    const old = this.old.get(interaction.name);
    if (stage !== this.versions.before) return interaction;
    return old && { ...old, key: interaction.key, text: interaction.text, isInside: interaction.isInside };
  }

  private async tryOut(result: Measured, interaction: Interaction): Promise<Interaction[]> {
    const { versions } = this;
    const trial: Trial = {
      ...{ result, interaction, revealed: [] },
      ...{ rounds: ROUNDS.interaction, isPointless: false, left: "" },
    };
    for (let round = 0; round < trial.rounds && !versions.isClear(result) && !this.isSettled(trial); round++)
      for (const side of versions.sides(round)) {
        if (!this.controlOn(side, interaction)) continue;
        const ended = await this.sampleOn(side, round, trial).catch((error) => this.handleHang(error, side, trial));
        if (ended === "again") return this.tryOut(result, interaction);
        if (ended) {
          result.after = [];
          return trial.revealed;
        }
      }
    await this.judge(trial);
    return trial.revealed;
  }

  /** Nobody waits for what has no effect, so it only counts when it takes long or longer than before. */
  private isSettled({ isPointless, result: { after, before } }: Trial): boolean {
    if (!isPointless || Math.min(after.length, before.length) < MIN_ROUNDS.alone) return false;
    return summarize(after).total < this.limit && !looksChanged(after, before);
  }

  private async sampleOn(side: Stage, round: number, trial: Trial): Promise<Ended> {
    const { result, interaction } = trial;
    const stage = await this.reach(side, result);
    if (typeof stage !== "string") return this.tryOnce(stage, round, trial);
    if (side === this.versions.before) return void this.old.delete(interaction.name);
    this.leaveOut([interaction], stage);
    return "of no use";
  }

  private async handleHang(error: unknown, side: Stage, { result, interaction: { name } }: Trial): Promise<Ended> {
    const { versions, old } = this;
    if (!(error instanceof HangError)) throw error;
    if (side !== versions.before) {
      await versions.reportHang(result, old.has(name) ? versions.before : null);
      return "of no use";
    }
    versions.report.notes.push(`${name} froze the old version.`);
    await versions.replace(side);
    old.delete(name);
  }

  private async reach(stage: Stage, { prepare }: Measured): Promise<Stage | string> {
    // A lazy part had yet to load, or an earlier control left something behind, like a dismissed banner.
    let state = (await prepare(stage)) || (await prepare(stage));
    if (!state) state = await prepare((stage = await this.versions.replace(stage)));
    return state === true ? stage : String(state || NEVER_THE_SAME);
  }

  private async tryOnce(stage: Stage, round: number, trial: Trial): Promise<Ended> {
    const { versions } = this;
    const { result, interaction } = trial;
    const { kind, after } = interaction;
    const isCurrent = stage === versions.current;
    // A key that nothing reads, or a handler that does nothing, would pass for a fast interaction.
    const isDoubtful = !round && isCurrent && kind !== "scroll";
    const cost = isDoubtful ? await this.watchOnce(stage, trial) : await stage.cost(() => result.work(stage));
    if (!cost) return "again";
    result[isCurrent ? "after" : "before"].push(cost);
    // The first one ran cold. When the second is far below the budget, a hover needs no others.
    const isEnough = kind === "hover" && round === 1 && !versions.before;
    if (isEnough && cost.total < relevantMs(versions.budgetOf("interaction")))
      [trial.rounds, result.after] = [round, [cost]];
    if (round) return;
    if (versions.before) await this.countAfter(stage, trial);
    if (!this.controlOn(stage, interaction)) return;
    // Cold it takes longest, so this one is enough to leave it out.
    if (trial.isPointless && !versions.before && cost.total < this.limit) trial.rounds = 1;
    if (isCurrent && kind === "type") await this.tryMoreText(result, interaction);
    if (!after && kind !== "hover") await this.findRevealed(stage, trial);
  }

  /** Its cost, and whether it had an effect; nothing when the next try is on another row or on what it holds. */
  private async watchOnce(stage: Stage, trial: Trial): Promise<Sample | undefined> {
    const { after, other, isInside } = trial.interaction;
    let seen = await this.observe(stage, trial);
    // Cold, a handler that does nothing may take long, too.
    if (!seen.hasChanged && !seen.left && !seen.isTiny && (await trial.result.prepare(stage)) === true)
      seen = await this.observe(stage, trial);
    const { cost, isWide, isTiny, left, hasChanged, isPointless } = seen;
    if (!hasChanged && !left && isWide && !isInside && isTiny) return void (trial.interaction.isInside = true);
    if (!hasChanged && other && !after) return void this.takeOtherRow(trial, other);
    Object.assign(trial, { left, hasChanged, isPointless });
    return cost;
  }

  private async observe(stage: Stage, { result, interaction }: Pick<Trial, "result" | "interaction">) {
    const { kind, path } = this.controlOn(stage, interaction) ?? interaction;
    let isAsking = false;
    const ask = () => void (isAsking = true);
    await stage.run((target) => window.__fps.watch(target), { kind, path });
    stage.page.on("request", ask);
    const cost = await stage.cost(() => result.work(stage));
    const { isWide, isBlind, codes, left, ...seen } = await stage.run(() => ({
      left: window.__fps.left ?? "",
      ...window.__fps.effect(),
    }));
    stage.page.off("request", ask);
    const hasChanged = seen.hasChanged || isAsking;
    const isTiny = cost.script < relevantMs(this.versions.budgetOf("interaction"));
    // Without a body a handler does nothing.
    const isOwn = (code: string) => !/\{\s*\}$/.test(code) && locateCode(stage, code);
    const isHandled = (isBlind || !isTiny) && codes.some(isOwn);
    return { cost, isWide, isTiny, left, hasChanged, isPointless: !!left || (!hasChanged && !isHandled) };
  }

  /** A dead button takes no time, so the one that works by now has nothing to be slower than. */
  private async didNothing({ result, interaction, hasChanged }: Trial): Promise<boolean> {
    const { before } = this.versions;
    const { after, before: old } = result;
    const isSlower = looksChanged(after, old) && summarize(after).total > summarize(old).total;
    if (!before || !hasChanged || !isSlower || (await result.prepare(before)) !== true) return false;
    return (await this.observe(before, { result, interaction })).isPointless;
  }

  private async countAfter(stage: Stage, trial: Trial): Promise<void> {
    const nodes = await countNodes(stage);
    const { name } = trial.interaction;
    const old = this.old.get(name);
    const isAlike = trial.nodes !== undefined && nodes - this.nodesBefore === trial.nodes - this.nodesAtStart;
    if (stage === this.versions.current) trial.nodes = nodes;
    else if (old && isReplaced(this.versions.report, trial.interaction, old, isAlike)) {
      this.old.delete(name);
      this.versions.gone.push(old.name);
    } else if (trial.nodes !== undefined) noteFewer(this.versions.report, trial.result.name, trial.nodes, nodes);
  }

  /** Work that shows nothing, or leads to another page, still counts when it is much or new. */
  private get limit(): number {
    return Math.min(this.versions.budgetOf("interaction"), DEFAULT_BUDGETS.interaction);
  }

  /** Maybe this row is the chosen one already, so the next one takes its place, in the old version too. */
  private takeOtherRow({ result, interaction }: Trial, other: NonNullable<Interaction["other"]>): void {
    for (const one of this.untried) if (one.control === other.name) one.control = interaction.name;
    const old = this.old.get(interaction.name);
    if (old?.other) this.old.set(other.name, { ...old, ...old.other });
    Object.assign(interaction, other, { other: undefined });
    result.name = other.name;
  }

  private async judge(trial: Trial): Promise<void> {
    const { versions } = this;
    const { result, interaction, isPointless, left } = trial;
    versions.current.device.level([...result.after, ...result.before]);
    if (await this.didNothing(trial)) {
      this.old.delete(interaction.name);
      versions.idle.push(interaction.name);
    }
    if (!this.old.has(interaction.name)) result.before = [];
    // Next to an old version there are too few to do without the cold one.
    if (!versions.before && result.after.length > 2) result.after.shift();
    await versions.reportErrors(interaction.name);
    if (!isPointless || summarize(result.after).total >= this.limit || looksChanged(result.after, result.before))
      return;
    result.after = [];
    this.leaveOut([interaction], left ? `it ${left}` : "nothing in the document changed, so there is nothing to time");
  }

  /** Controls to try after this one; the old version only remembers its own. */
  private async findRevealed(stage: Stage, { interaction, revealed }: Trial): Promise<void> {
    const after = this.controlOn(stage, interaction);
    const { controls, untried } = await discover(stage);
    const found = controls.map((next) => ({ ...next, name: `${interaction.name} → ${next.name}`, after }));
    if (stage !== this.versions.current) return void fileOld(this.old, revealed, found);
    this.untried.push(...untried.filter(({ control }) => !this.atStart.includes(control)));
    revealed.push(...found);
  }

  /** Some fields only react from the third letter on: goes on with it, and leaves its page, when it shows more or costs more. */
  private async tryMoreText(result: Measured, interaction: Interaction): Promise<void> {
    const { current, before } = this.versions;
    const first = { key: interaction.key, text: undefined };
    const nodes = await countNodes(current);
    Object.assign(interaction, first.key === "a" ? { key: "n", text: "an" } : { key: "3", text: "12" });
    if ((await result.prepare(current)) === true) {
      const cost = await current.cost(() => result.work(current));
      const added = (await countNodes(current)) - nodes;
      const isMore = added > 0 || (!added && result.after.some(({ total }) => isClearlySlower(cost.total, total)));
      const old = before && this.controlOn(before, interaction);
      // The old field may lose the focus after the first letter, and then the others go nowhere.
      if (isMore && (!old || (await result.prepare(before)) === true)) return void (result.after = [cost]);
    }
    Object.assign(interaction, first);
    await result.prepare(current);
    await result.work(current);
  }
}
