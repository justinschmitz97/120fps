import { existsSync } from "node:fs";
import path from "node:path";
import { findAppShell, type Themes } from "./app-shell.js";
import { HangError, type Stage } from "./browser.js";
import { isMarkup } from "./component-files.js";
import { describeScene, isFrame, needsData } from "./describe-scene.js";
import { localImports } from "./entry.js";
import { madeUpEnv } from "./env.js";
import { explainFailure, forServer, hangAdvice, type Thrown } from "./failure.js";
import { captured, contentOf, quotedPath } from "./files.js";
import { locateFrame, locateStack } from "./locate.js";
import { bringsData, madeUpData } from "./made-up-data.js";
import { isProvider, missingParent } from "./missing-provider.js";
import { mappedPaths } from "./project.js";
import { OTHER_VALUES, synthesizeProps, type Synthesized } from "./props.js";
import { librariesOf } from "./value-writer.js";
import { putTogether } from "./put-together.js";
import { addKnownProvider } from "./providers.js";
import { isClearlySlower } from "./samples.js";
import { emptyNodes, tryScenes, type Tried } from "./try-scenes.js";
import { NothingToMeasure, UserError, type BundleInput, type Location, type Overlay, type Report } from "./types.js";
import { FAR_FEWER_OLD_NODES, MUCH_LARGER } from "./limits.js";

export interface Mounted {
  stage: Stage;
  nodes: number;
  input: BundleInput;
  lacks?: string;
}

const ROUTE_TREE = /\{\s*routeTree\s*\}(\s*from\s*)["'](.*routeTree\.gen)(?:\.ts)?["']/;

/** Providers of an app with TanStack Router may need its router, and with it come all pages, which nobody sees here: mostly the largest part of the build. */
function withoutPages(code: string, shell: string, { file, project }: BundleInput): string {
  const [imported, from, id = ""] = ROUTE_TREE.exec(code) ?? [];
  if (!imported) return code;
  const [tree] = [path.resolve(path.dirname(shell), id), ...mappedPaths(id, shell)].flatMap((name) =>
    existsSync(`${name}.ts`) ? `${name}.ts` : [],
  );
  const [root] = captured(contentOf(tree ?? "") ?? "", /from ["'](.*__root)["']/g);
  // Only the whole tree tells a route its address, which the component may ask for.
  const used = new Set([file]);
  for (const one of used) for (const next of localImports(one, project)) used.add(next);
  const asks = [...used].some((one) => /\b(create\w*Route|routeTree)\b/.test(contentOf(one) ?? ""));
  if (!tree || !root || asks) return code;
  return code.replace(imported, `{ Route as routeTree }${from}${quotedPath(path.resolve(path.dirname(tree), root))}`);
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
      ? await tryScenes(opened, scenes, report, hangAdvice({ input, made, report }), input.isOther)
      : { stage: opened, healthy: [], error: (await opened.takeErrors())[0] };
    if (scenes && healthy[0]) {
      if (input.development) return this.load({ ...input, development: false });
      const chosen = this.choose(healthy);
      if (chosen) {
        const isWaiting = needsData(chosen, input, stage);
        const better = isWaiting && (await this.loadWithData(input, stage));
        if (better) {
          await stage.close();
          return better;
        }
        if (isFrame(chosen, { input, made })) {
          await stage.close();
          return this.loadTogether(explainFailure({ input, stage, made, report }), input);
        }
        stage.scene = chosen.index;
        await describeScene(stage, scenes, chosen, {
          ...{ input, made, report },
          ...{ themes: this.themes, isEmptyInApp: !!this.emptyInApp },
        });
        return { stage, nodes: chosen.nodes, input, lacks: chosen.lacks ?? (isWaiting ? "data" : undefined) };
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
    const thrownBy = error?.stack.split("\n").flatMap((line) => locateFrame(stage.bundle, line)?.external ?? [])[0];
    const changes = this.nextAttempt(input, !!scenes, error, at, thrownBy);
    // Development mode has done its work once its message is known; a later one may need it again.
    if (changes) return this.load({ ...input, development: input.development && undefined, ...changes });
    const withData = scenes && (await this.loadWithData(input, stage, true));
    if (withData) return withData;
    const withOthers = scenes && !error && (await this.loadWithOthers(input, scenes.names, stage));
    if (withOthers) return withOthers;
    return this.loadTogether(explainFailure(attempt, this.emptyInApp), input);
  }

  /** A set of parts shows nothing by itself, but may do so the way the project uses it. */
  private async loadTogether(failure: UserError, input: BundleInput): Promise<Mounted> {
    const isSet = failure instanceof NothingToMeasure && this.made.parts?.length;
    const together = isSet && !input.sidecar && !input.stories ? putTogether(input) : undefined;
    if (!together) throw failure;
    try {
      return await this.load({ ...input, sidecar: together.id, together });
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      throw failure;
    }
  }

  /** Once with other values, if it threw nothing and shows nothing in any other way. */
  private async loadWithOthers(input: BundleInput, names: string[], { device }: Stage): Promise<Mounted | undefined> {
    const { made, report } = this;
    if (input.isOther || input.shell || input.data || made.parts?.length || !names.includes(OTHER_VALUES)) return;
    const first = { ...report, notes: [...report.notes] };
    try {
      const mounted = await this.load({ ...input, isOther: true });
      report.notes.push("It shows nothing with the usual made-up values, so it was measured with others.");
      if (!mounted.lacks) return mounted;
      await mounted.stage.close();
    } catch {
      // What the usual values gave is the reason to name.
      device.failure = undefined;
    }
    Object.assign(report, first);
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

  private oldFiles({ file, stories, sidecar }: BundleInput, changes = this.changes): Overlay | undefined {
    if (!changes || changes.get(file) === null) return;
    // Both versions get the props and the scenes of today.
    const isOld = (name: string) => name !== stories && name !== sidecar;
    const { get, read } = changes;
    return {
      ...changes,
      get: (name) => (isOld(name) ? get(name) : undefined),
      read: (name) => (isOld(name) ? read(name) : undefined),
    };
  }

  /** Once with made-up data in place of what a server, a store or a context would give it, if that shows the component. */
  private async loadWithData(
    input: BundleInput,
    { gaps, network, device }: Stage,
    isNothing = false,
  ): Promise<Mounted | undefined> {
    // Whoever sets up data, a story or a scene of their own decides what is there.
    if (input.data || input.isOther || bringsData(input.setup) || input.sidecar || input.stories) return;
    const { report } = this;
    const first = { ...report };
    // What it asked for without an answer is what it now gets.
    report.notes = first.notes.filter((note) => !gaps.includes(note));
    try {
      const data = madeUpData(input, network, isNothing);
      const mounted = data.length ? await this.load({ ...input, data }) : undefined;
      if (mounted && !mounted.lacks && (await mounted.stage.run(() => window.__fps.madeUp?.size))) return mounted;
      await mounted?.stage.close();
    } catch {
      // However it fails, the first try has said what the component does by itself.
      device.failure = undefined;
    }
    Object.assign(report, first);
  }

  /** The first scene is the typical one; a clearly slower one is where the problem is, a much larger one what matters. */
  private choose(healthy: Tried[]): Tried | undefined {
    const [typical] = healthy;
    const slowest = healthy.reduce((a, b) => (b.cost > a.cost ? b : a));
    const largest = healthy.reduce((a, b) => (b.nodes > a.nodes ? b : a));
    const usual = typical && largest.nodes > typical.nodes * MUCH_LARGER ? largest : typical;
    return usual && !isClearlySlower(slowest.cost, usual.cost) ? usual : slowest;
  }

  private nextAttempt(input: BundleInput, hasLoaded: boolean, error?: Thrown, at?: Location, thrownBy?: string) {
    if (error) {
      // In production it throws without a message, and a build in development mode only for that takes a second.
      const isMute = !error.message && /^(next|use)-intl$/.test(thrownBy ?? "");
      const message = isMute ? "No intl context found" : error.message;
      const providers = addKnownProvider(message, input);
      if (providers) return { providers };
      if (
        input.development === undefined &&
        /^"?(NG0?)?\d*"?$|minified|errors\.md#\d|svelte\.dev\/e\//i.test(error.message)
      )
        return { development: true };
      const isAsking = !!missingParent(message).name;
      const needsEnv = !input.madeUp && !isAsking && (!hasLoaded || /env|url|key|secret|token/i.test(message));
      const madeUp = needsEnv ? madeUpEnv(input.project) : {};
      if (Object.keys(madeUp).length) return { madeUp };
      const own = input.project.framework.parentOf?.(message, input, at);
      // The part asks for its parent first and then for what lies between them.
      const others = input.providers.filter(({ from }) => from !== own?.from);
      // Those of packages need nothing of the app, but its own often need them.
      const inside = others.filter(({ from }) => /^[A-Z]/.test(from));
      const outside = others.filter((one) => !inside.includes(one));
      if (own) return { providers: [...outside, ...(isProvider(own.from) ? [own, ...inside] : [...inside, own])] };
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
    const { shell: found = new Map<string, string>(), themes } = findAppShell(input.project, input.file);
    this.themes = themes;
    // What the measured component puts around its own content must not come twice.
    const others = [...found].filter(([file]) => path.resolve(file) !== path.resolve(input.file));
    const shell = new Map(others.map(([file, code]) => [file, withoutPages(code, file, input)]));
    const plugins = new Map([...shell].filter(([file]) => !isMarkup(file)));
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
  async loadBefore({ input, nodes }: Mounted, changes: Overlay): Promise<Mounted | undefined> {
    const overlay = this.oldFiles(input, changes);
    if (!overlay) return void this.report.notes.push("New component: nothing to compare with.");
    try {
      // The last attempt may have failed, and then the one before it counts.
      const [last, isFit] = [this.old?.opening, this.old?.input === input && changes === this.changes];
      if (!isFit) await last?.then((stage) => stage.close()).catch(() => {});
      let old = await this.mountOld({ ...input, overlay }, this.made, isFit ? last : undefined);
      const isPoor = old.problem || old.nodes < nodes * FAR_FEWER_OLD_NODES;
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
