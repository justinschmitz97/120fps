import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { findAppShell, type Themes } from "./app-shell.js";
import { HangError, type Stage } from "./browser.js";
import { describeScene } from "./describe-scene.js";
import { madeUpEnv } from "./env.js";
import { ACTS, explainFailure, forServer, type Thrown } from "./failure.js";
import { locateStack } from "./locate.js";
import { isProvider, ownProvider } from "./missing-provider.js";
import { librariesOf, synthesizeProps, type Synthesized } from "./props.js";
import { addKnownProvider } from "./providers.js";
import { isClearlySlower } from "./samples.js";
import { emptyNodes, tryScenes, type Tried } from "./try-scenes.js";
import { NothingToMeasure, UserError, type BundleInput, type Location, type Overlay, type Report } from "./types.js";

export interface Mounted {
  stage: Stage;
  nodes: number;
  input: BundleInput;
}

export class Loader {
  private triedShell = false;
  /** The old version, with the input of the last attempt. */
  private old?: { input: BundleInput; opening: Promise<Stage> };
  private themes: Themes = new Map();
  /** With the app's providers it renders nothing, for example because nobody is logged in. */
  private emptyInApp?: NothingToMeasure;

  constructor(
    private readonly open: (input: BundleInput) => Promise<Stage>,
    private readonly made: Synthesized,
    private readonly report: Report,
    private readonly changes?: Overlay,
  ) {}

  async load(input: BundleInput): Promise<Mounted> {
    // Not only when an error asks for it: without the app's theme it renders too, just not as it does in the app.
    const inApp = await this.loadInApp(input);
    if (inApp) return inApp;
    const { made, report } = this;
    const opened = await this.openBoth(input);
    const scenes = (await opened.ready()) && (await opened.addScenes(made.source, made.fallbacks));
    const { stage, healthy, error } = scenes
      ? await tryScenes(opened, scenes, report)
      : { stage: opened, healthy: [], error: (await opened.takeErrors())[0] };
    if (scenes && healthy[0]) {
      if (input.development) return this.load({ ...input, development: false });
      const chosen = this.choose(healthy, input);
      if (chosen) {
        stage.scene = chosen.index;
        await describeScene(stage, scenes, chosen, {
          ...{ input, made, report },
          ...{ themes: this.themes, isEmptyInApp: !!this.emptyInApp },
        });
        return { stage, nodes: chosen.nodes, input };
      }
    }
    await stage.close();
    if (scenes && healthy[0]) throw explainFailure({ input, stage, made, report });
    const found = error && locateStack(stage, error.stack);
    // The lines of the app's shell are not those of a file.
    const at = found && existsSync(found.file) ? found : undefined;
    const attempt = { input, stage, made, report, error, at };
    const onServer = forServer(attempt, !!scenes);
    if (onServer) throw onServer;
    const changes = this.nextAttempt(input, !!scenes, error, at);
    // Development mode has done its work once its message is known; a later one may need it again.
    if (changes) return this.load({ ...input, development: input.development && undefined, ...changes });
    throw explainFailure(attempt, this.emptyInApp);
  }

  /** The old version is built meanwhile. Nothing is timed before both are there. */
  private async openBoth(input: BundleInput): Promise<Stage> {
    const opening = this.open(input);
    const closing = this.old?.opening.then((stage) => stage.close());
    // Another build follows on development mode anyway.
    const overlay = input.development ? undefined : this.oldFiles(input);
    this.old = overlay && { input, opening: this.open({ ...input, overlay }) };
    await Promise.allSettled([opening, this.old?.opening, closing]);
    return opening;
  }

  private oldFiles({ file, stories, sidecar }: BundleInput): Overlay | undefined {
    const { changes } = this;
    if (!changes || changes.get(file) === null) return;
    return { ...changes, get: (name) => (name === stories || name === sidecar ? undefined : changes.get(name)) };
  }

  /** The first scene is the typical one; a clearly slower one is where the problem is. */
  private choose(healthy: Tried[], input: BundleInput): Tried | undefined {
    const [typical] = healthy;
    const slowest = healthy.reduce((a, b) => (b.cost > a.cost ? b : a));
    const chosen = typical && !isClearlySlower(slowest.cost, typical.cost) ? typical : slowest;
    // `<Card>` or `<Tabs>` around nothing but a made-up text is no scene of its parts.
    const { parts = [], props } = this.made;
    const hasSlots =
      parts.length > 1 && parts.some((part) => /(Content|Item|Header|Title|Trigger|Fallback)$/.test(part));
    const isText = chosen.isBare && props.every(([name, value]) => name === "children" && value === '"Text"');
    const isMadeUp = !input.sidecar && !input.stories;
    return hasSlots && isText && isMadeUp && !ACTS.test(readFileSync(input.file, "utf8")) ? undefined : chosen;
  }

  private nextAttempt(input: BundleInput, hasLoaded: boolean, error?: Thrown, at?: Location) {
    if (error) {
      const { message } = error;
      if (input.development === undefined && /^"?\d*"?$|minified|errors\.md#\d/i.test(message))
        return { development: true };
      const providers = addKnownProvider(message, input);
      if (providers) return { providers };
      const needsEnv = !input.madeUp && (!hasLoaded || /env|url|key|secret|token/i.test(message));
      const madeUp = needsEnv ? madeUpEnv(input.project) : {};
      if (Object.keys(madeUp).length) return { madeUp };
      const own = ownProvider(message, input, at);
      // The part asks for its parent first and then for what lies between them.
      if (own) return { providers: isProvider(own.from) ? [own, ...input.providers] : [...input.providers, own] };
    }
    if (!input.stories) return;
    const reason = `${path.basename(input.stories)} did not render (${error?.message ?? "empty"})`;
    this.report.notes.push(`${reason}; used made-up props instead.`);
    return { stories: undefined };
  }

  /** Tries it once with what the app sets up around its root. */
  private async loadInApp(input: BundleInput): Promise<Mounted | undefined> {
    if (this.triedShell) return;
    this.triedShell = true;
    const { shell: found = new Map<string, string>(), themes } = findAppShell(input.project);
    this.themes = themes;
    // What the measured component puts around its own content must not come twice.
    const shell = new Map([...found].filter(([file]) => path.resolve(file) !== path.resolve(input.file)));
    const plugins = new Map([...shell].filter(([file]) => !file.endsWith(".vue")));
    // A wrapper around the root may need more of the app than the plugins do.
    for (const attempt of plugins.size === shell.size ? [shell] : [shell, plugins])
      try {
        if (attempt.size) return await this.load({ ...input, shell: attempt, providers: [] });
      } catch (error) {
        // Without the app's providers the error is about the component itself, so that is the one to show.
        if (!(error instanceof UserError)) throw error;
        if (error instanceof NothingToMeasure) this.emptyInApp = error;
        // Both sets are as large only when they are the same, or for the second one.
        else if (attempt.size === plugins.size)
          this.report.notes.push(`Measured without what the app sets up around its root: ${error.message}`);
      }
  }

  /** The old version gets the same scenes; only when they do not suit it, props made up from its own types. */
  async loadBefore({ input, nodes }: Mounted): Promise<Mounted | undefined> {
    const overlay = this.oldFiles(input);
    if (!overlay) return void this.report.notes.push("New component: nothing to compare with.");
    try {
      // The last attempt may have failed, and the one before it counts.
      const opening = this.old?.input === input ? this.old.opening : undefined;
      let old = await this.mountOld({ ...input, overlay }, this.made, opening);
      const isPoor = old.problem || old.nodes < nodes / 2;
      const own = isPoor && synthesizeProps(input.file, input.exportName, input.project, { overlay });
      if (own && own.source !== this.made.source) {
        const second = await this.mountOld({ ...input, overlay }, own);
        const isBetter = !second.problem && second.nodes > old.nodes;
        await (isBetter ? old : second).stage.close();
        if (isBetter) old = second;
      }
      if (old.problem) throw new UserError(old.problem);
      return old;
    } catch (error) {
      if (!(error instanceof UserError || error instanceof HangError)) throw error;
      this.report.notes.push(`The old version could not be measured, so the budgets count: ${error.message}`);
    }
  }

  private async mountOld(input: BundleInput, { source, fallbacks }: Synthesized, opening?: Promise<Stage>) {
    const stage = await (opening ?? this.open({ ...input, libraries: librariesOf(source) }));
    try {
      if (!(await stage.ready())) throw new UserError((await stage.takeErrors())[0]?.message ?? "It throws.");
      const { names } = await stage.addScenes(source, fallbacks);
      const empty = await emptyNodes(stage);
      await stage.takeErrors();
      stage.scene = names.indexOf(this.report.scene);
      await stage.step("render", stage.scene);
      const nodes = await stage.run(() => window.__fps.domNodes());
      const [error] = await stage.takeErrors();
      const isEmpty = nodes <= empty && nodes <= (await emptyNodes(stage));
      return { stage, nodes, input, problem: error?.message ?? (isEmpty ? "it renders nothing." : "") };
    } catch (error) {
      await stage.close();
      throw error;
    }
  }
}
