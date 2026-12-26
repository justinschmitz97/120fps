import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { findAppShell, type Themes } from "./app-shell.js";
import { HangError, type Stage } from "./browser.js";
import type { BundleInput } from "./bundle.js";
import type { Overlay } from "./compare.js";
import { argument, COMMAND, contentOf, madeUpEnv, sourceFiles } from "./env.js";
import { locateStack } from "./locate.js";
import { measureInstead, posix, setupName, type Project } from "./project.js";
import { librariesOf, synthesizeProps, type Synthesized } from "./props.js";
import { addKnownProvider, answeredQueries, explainError, isProvider, ownProvider } from "./providers.js";
import { lineOf, nodesIn, parseText } from "./syntax.js";
import { ENDLESS_LOOP, NothingToMeasure, UserError, type Location, type Report } from "./types.js";

/** What the harness draws for it is nothing but the providers. */
const EMPTY_SCENE = -1;

/** A component on a page, and what it took to get it there. */
export interface Mounted {
  stage: Stage;
  nodes: number;
  input: BundleInput;
}

type Scenes = Awaited<ReturnType<Stage["addScenes"]>>;
type Thrown = Awaited<ReturnType<Stage["takeErrors"]>>[number];

/** A scene that rendered; `cost` is the lowest of its mounts. */
type Tried = { index: number; cost: number } & Awaited<ReturnType<typeof lookAt>>;

const UMI = "@umijs/max";
/** Files whose job it is to show what others only show until their data is there. */
const IS_MEANT =
  /\b((pre)?load(er|ing)?|progress|skeleton|spinner|sign|log ?(in|out)|auth|alert|errors?|catch|empty|not ?found|toast(s|er)?|offline)\b/i;
const wordsOf = (file: string) => file.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^a-z]+/gi, " ");

/** Hooks that bring something from outside of the component: a context, a store, data. */
const outerHooks = (file: string) =>
  contentOf(file)?.match(
    /(?<![\w$])use(?!(State|Reducer|\w*Effect|Memo|Callback|Ref|Id|Transition|DeferredValue|ImperativeHandle)\b)[A-Z]\w*(?=[(<])|(?<![\w$.])(use|inject)(?=\()/g,
  ) ?? [];

export const SERVER_ONLY = 'Server component: no JavaScript sent, no updates, unless a "use client" file imports it.';
/** Hooks and handlers only work in client components. */
const isServerOnly = ({ file, project }: BundleInput) =>
  "next" in project.dependencies &&
  /^(src\/)?app\//.test(posix(path.relative(project.root, file))) &&
  !/^\s*["']use client["']|\buse([A-Z]\w*)?\(|\bon[A-Z]\w*=/m.test(readFileSync(file, "utf8"));

const linesUpTo = ({ file, line }: Location, count: number) =>
  readFileSync(file, "utf8").split("\n", line).slice(-count).join("\n");

const LEADS_AWAY = /^(<Navigate\b|([\w$]+\??\.)*\$?(redirect|navigate(To)?|router\??\.(push|replace))\()/;
const RUNS_AT_ONCE = /(Effect|[Mm]emo|Mount(ed)?|forwardRef|then)$/;

/** Not so what only a handler does: that takes someone who uses the component. */
function runsAtMount(node: ts.Node, calls: ts.CallExpression[]): boolean {
  const scope = ts.findAncestor(node.parent, ts.isFunctionLike);
  if (!scope || ts.isExportAssignment(scope.parent)) return true;
  const { parent } = scope;
  if (ts.isCallExpression(parent)) return RUNS_AT_ONCE.test(parent.expression.getText()) && runsAtMount(parent, calls);
  const name = (ts.isVariableDeclaration(parent) ? parent : (scope as ts.FunctionDeclaration)).name?.getText() ?? "";
  const own = calls.filter((call) => call.expression.getText() === name);
  const others = calls.filter((call) => !own.includes(call));
  return /^([A-Z]|(setup|created|mounted)$)/.test(name) || own.some((call) => runsAtMount(call, others));
}

/** Why a component shows nothing that only picks or changes the page. */
function emptyBecause(file: string, project: Project): string | undefined {
  const text = readFileSync(file, "utf8");
  if (/<(nuxt-?page|router-?view|outlet)\b/i.test(text)) {
    const pages = sourceFiles("**/{pages,views,routes}/**/*.{vue,tsx,jsx}", project.root);
    const page = pages.find((name) => name !== file && /\b(index|home)\w*\.\w+$/i.test(name)) ?? pages[0];
    return `It only shows the page of a route, and none is open here. Measure a page${page ? `: ${COMMAND} ${argument(page)}` : "."}`;
  }
  const source = parseText(file, text);
  const calls = nodesIn(source, ts.isCallExpression);
  const used = [...calls, ...nodesIn(source, ts.isJsxOpeningLikeElement)];
  const away = used.find((node) => LEADS_AWAY.test(node.getText()) && runsAtMount(node, calls));
  if (!away) return;
  const isUnder = (node: ts.Node): node is ts.IfStatement =>
    ts.isIfStatement(node) && away.pos < node.thenStatement.end;
  const condition = ts.findAncestor(away, isUnder)?.expression.getText();
  return `It renders nothing, and line ${lineOf(away)} leads to another page${condition ? ` if ${condition}` : ""}. Set the state it checks, like a signed-in user, in ${setupName(project)} next to your package.json.`;
}

export class Loader {
  private triedShell = false;
  private triedAnswers = false;
  private themes: Themes = new Map();
  /** With the app's providers it renders nothing, for example because nobody is logged in. */
  private emptyInApp?: NothingToMeasure;

  constructor(
    private readonly open: (input: BundleInput) => Promise<Stage>,
    private readonly made: Synthesized,
    private readonly report: Report,
  ) {}

  /** Builds and mounts; adds a missing provider or falls back to simpler props when that is all it takes. */
  async load(input: BundleInput): Promise<Mounted> {
    // Not only when an error asks for it: without the app's theme it renders too, just not as it does in the app.
    const inApp = await this.loadInApp(input);
    if (inApp) return inApp;
    const opened = await this.open(input);
    const scenes = (await opened.ready()) && (await opened.addScenes(this.made.source, this.made.fallbacks));
    const { stage, healthy, error } = scenes
      ? await this.tryScenes(opened, scenes)
      : { stage: opened, healthy: [], error: (await opened.takeErrors())[0] };
    const [typical] = healthy;
    if (scenes && typical) {
      const isWaiting = typical.waitsFor.length || typical.lacks === "a loading state";
      const answered = isWaiting && (await this.loadAnswered(input));
      if (answered) return answered;
      if (input.development) return this.load({ ...input, development: false });
      // The first scene is the typical one; a clearly slower one is where the problem is.
      const slowest = healthy.reduce((a, b) => (b.cost > a.cost ? b : a));
      const chosen = slowest.cost > typical.cost * 1.25 + 4 ? slowest : typical;
      stage.scene = chosen.index;
      await this.describe(input, stage, scenes, chosen);
      return { stage, nodes: chosen.nodes, input };
    }
    await stage.close();
    const { serverFile } = stage.bundle;
    // What an empty stand-in for `fs` leads to; a complaint of the app's own reads differently.
    const isForServer = /is not (defined|a function|a constructor)|undefined|Cannot find module/;
    // While rendering, only a message with the stand-in's name is surely about that.
    const reason = scenes ? /__vite_browser_external/ : isForServer;
    if (serverFile && error && reason.test(error.message))
      throw new NothingToMeasure(
        UMI in input.project.dependencies
          ? `This project is built with Umi, which writes what ${UMI} exports only for its own build. Measure a component that does not import it.`
          : `${posix(path.relative(input.project.root, serverFile))} needs Node.js (${error.message}), so this component cannot run in a browser. ${measureInstead(input.file, input.project)}`,
      );
    if (error && /async Client Component/.test(error.message))
      throw new NothingToMeasure(
        `It waits for what only a server has: an async component, or a promise like that of cookies(). ${measureInstead(input.file, input.project)}`,
      );
    const found = error && locateStack(stage, error.stack);
    // The lines of the app's shell are not those of a file.
    const at = found && existsSync(found.file) ? found : undefined;
    const changes = this.nextAttempt(input, !!scenes, error, at);
    if (changes) return this.load({ ...input, ...changes });
    const answered = await this.loadAnswered(input);
    if (answered) return answered;
    throw this.explain(input, stage, error, at);
  }

  /** What to change about an attempt that failed; undefined when nothing is left to try. */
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

  private explain(input: BundleInput, stage: Stage, error?: Thrown, at?: Location): UserError {
    const sidecar = input.sidecar && path.basename(input.sidecar);
    const madeUp = this.made.props.slice(0, 6).map(([name]) => name);
    const values = madeUp.length ? `made-up values for ${madeUp.join(", ")}` : "";
    const init = `${COMMAND} ${this.report.file} --init`;
    if (!error && sidecar) return new UserError(`It renders nothing with the props in ${sidecar}.`, { kind: "render" });
    const { parts = [] } = this.made;
    if (!error && parts.length > 1) {
      const { name, ext } = path.parse(input.file);
      const { component } = this.report;
      const fix = `Put them together as your app does, in ${name}.120fps${ext} next to it: export default () => <${component}>…</${component}>;`;
      return new NothingToMeasure(`${component} alone is an empty frame for its parts ${parts.join(", ")}.`, { fix });
    }
    const reason = error ? undefined : emptyBecause(input.file, input.project);
    if (reason) return new NothingToMeasure(reason);
    const elsewhere = `Set that up in ${setupName(input.project)} next to your package.json.`;
    const hooks = new Set([input.file, at?.file ?? ""].flatMap(outerHooks));
    const read = [...hooks]
      .slice(0, 3)
      .map((name) => `${name}()`)
      .join(", ");
    if (!error) {
      const [host] = stage.bundle.notes.flatMap((note) => note.match(/^Only the real app has (.+)\. Here/)?.[1] ?? []);
      const source = host ?? (stage.requests.size ? "an unanswered request" : !values && read);
      const props = values && `give it props that show something: ${init}`;
      return new NothingToMeasure(
        source
          ? `It renders nothing with what ${source} gives it here. ${elsewhere}${props && ` Or ${props}`}`
          : `It renders nothing ${values ? `with ${values}` : "on its own"}. Measure a component that uses it${props ? `, or ${props}` : "."}`,
      );
    }
    if (this.emptyInApp) return this.emptyInApp;
    if (at && input.setup && path.resolve(at.file) === path.resolve(input.setup))
      return new UserError(error.message, {
        kind: "render",
        at,
        fix: `${path.basename(input.setup)} itself throws this: fix line ${at.line} there.`,
      });
    // With none of the props near the failing line, other values for them would change nothing.
    const names = ["props", ...this.made.props.map(([name]) => name)].join("|");
    const near = at && linesUpTo(at, 5);
    const props = sidecar
      ? `Check the props in ${sidecar}.`
      : !this.made.props.length
        ? read
          ? `It takes no props, so this comes from its code or from what ${read} gives it. ${elsewhere}`
          : "It takes no props and no context, so this comes from its own code or a package it imports."
        : near !== undefined && !new RegExp(`\\b(${names})\\b`).test(near)
          ? `No prop is used there, so the value comes from a module, a context or a store. ${elsewhere}`
          : `Give it real props${values && ` instead of ${values}`}: ${init}`;
    const fix = explainError(error.message, input, at) ?? props;
    return new UserError(error.message, { kind: "render", at, fix });
  }

  private async describe(input: BundleInput, stage: Stage, { names, given }: Scenes, scene: Tried): Promise<void> {
    const { report, made } = this;
    const relative = (file: string) => posix(path.relative(input.project.root, file));
    report.domNodes = scene.nodes;
    this.reportUnregistered(scene, input);
    report.scene = names[scene.index]!;
    report.given = await stage.run((index) => window.__fps.adapter.given(index), scene.index);
    const source = /\.[mc]?jsx?$/.test(input.file) ? "how its code uses them" : "its types";
    report.props = made.props.length ? `made up from ${source}` : "none";
    if (given) report.props = path.basename((input.sidecar ?? input.stories)!);

    const { lacks, waitsFor, hasOthers, hasEmptyList } = scene;
    const parts = [...new Set(waitsFor.filter(Boolean))].map((name) => `<${name}>`).join(", ");
    const onServer = `${parts}, an async server component that waits for its data`;
    if (parts && !hasOthers)
      throw new NothingToMeasure(
        `It only shows the fallback of ${onServer}. ${measureInstead(input.file, input.project)}`,
      );
    const isMeant = IS_MEANT.test(wordsOf(relative(input.file)));
    const missing = [
      lacks && !isMeant && `Only ${lacks} was measured.`,
      parts && `Only the fallback was measured of ${onServer}.`,
      waitsFor.length && !parts && !lacks && "Of what a <Suspense> holds, only the fallback was measured.",
      hasEmptyList && "A list in it is empty, so what a row costs was not measured.",
    ].filter(Boolean);
    // Requests that nobody answers have a remedy in a note of their own.
    if (missing.length && !stage.requests.size)
      missing.push(`To measure the rest, stub what it waits for or reads in ${setupName(input.project)}.`);
    if (missing.length) report.notes.push(missing.join(" "));
    for (const [theme, isInShell] of input.setup ? [] : this.themes)
      if (!input.shell || !isInShell)
        report.notes.push(
          `Measured without the ${theme.tagName.getText()} of ${relative(theme.getSourceFile().fileName)}, so the app's theme is missing.`,
        );
    const [shell] = input.shell?.keys() ?? [];
    const wrappers = [
      ...[shell, input.setup].filter((file) => file !== undefined).map(relative),
      ...input.providers
        .filter(({ from }) => from)
        .map(({ from, without }) => (without ? `${from}, without ${without}` : from)),
    ];
    report.notes.push(...(await stage.run(() => window.__fps.notes)));
    report.notes.push(...stage.bundle.notes, ...wrappers.map((from) => `Wrapped in providers from ${from}.`));
    if (isServerOnly(input)) report.notes.push(SERVER_ONLY);
  }

  /** Vue draws an empty tag for a component it does not know, which costs nothing and shows nothing. */
  private reportUnregistered({ nodes, unknown }: Tried, input: BundleInput): void {
    if (input.project.framework !== "vue" || !unknown.length) return;
    const source = readFileSync(input.file, "utf8");
    const names = [...new Set(unknown)].map((tag) => source.match(new RegExp(`<(${tag})\\b`, "i"))?.[1] ?? tag);
    const message = `Not registered, so only empty tags: ${names.join(", ")}.`;
    const fix =
      "nuxt" in input.project.dependencies
        ? "Nuxt finds components when it prepares. Run: npx nuxi prepare"
        : `Register them in ${setupName(input.project)} next to your package.json: export const install = (app) => app.component("${names[0]}", …);`;
    // At most an element around them is left.
    if (nodes - unknown.length < 2) throw new UserError(message, { kind: "render", fix });
    this.report.notes.push(`${message} ${fix}`);
  }

  /** Tries once whether data for its queries shows more. */
  private async loadAnswered(input: BundleInput): Promise<Mounted | undefined> {
    const providers = this.triedAnswers ? undefined : answeredQueries(input);
    if (!providers) return;
    this.triedAnswers = true;
    const { notes } = this.report;
    this.report.notes = [...notes];
    try {
      return await this.load({ ...input, providers });
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      this.report.notes = notes;
    }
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
      }
  }

  /** Mounts every scene a few times. The first `fallbacks` scenes are attempts at one and the same thing. */
  private async tryScenes(stage: Stage, { names, fallbacks }: Scenes) {
    const healthy: Tried[] = [];
    const empty = await emptyNodes(stage);
    // Only the reason if nothing renders, since these may have nothing to do with the component.
    const early = await stage.takeErrors();
    let error: Thrown | undefined;
    const mount = async (index: number) => {
      let cost = Infinity;
      for (let round = 1; round <= 3; round++) {
        cost = Math.min(cost, (await stage.cost(() => stage.step("render", index))).total);
        const thrown = await stage.takeErrors();
        // A lazy component may still be on its way; what threw, or a request that nobody answers, is not.
        const seen = await lookAt(stage, index + round === 1 && !thrown.length && !stage.requests.size);
        thrown.push(...(await stage.takeErrors()));
        await stage.step("unmount");
        thrown.push(...(await stage.takeErrors()));
        error ??= thrown[0];
        // The second one gets what a lazy component has loaded meanwhile.
        if (thrown.length || (round > 1 && (seen.nodes <= empty || seen.lacks === "nothing"))) return;
        if (round === 3) healthy.push({ index, cost, ...seen });
      }
    };
    for (const index of names.keys()) {
      if (index < fallbacks && healthy.length) continue;
      if (fallbacks && index >= fallbacks && healthy[0]?.index !== 0) break;
      try {
        await mount(index);
      } catch (hang) {
        if (!(hang instanceof HangError)) throw hang;
        stage = await stage.reopen();
        const at = await stage.stuckAt(() => stage.step("render", index));
        if (!healthy.length)
          throw new UserError("It never finishes rendering.", { kind: "hang", at, fix: ENDLESS_LOOP });
        this.report.notes.push(`Scene "${names[index]}" never finishes rendering${at ? `, see line ${at.line}` : ""}.`);
        stage = await stage.reopen();
        break;
      }
    }
    if (!healthy.length) this.report.notes = [...new Set([...this.report.notes, ...stage.gaps])];
    return { stage, healthy, error: error ?? early[0] };
  }

  /** The old version gets the same scenes; only when they do not suit it, props made up from its own types. */
  async loadBefore({ input, nodes }: Mounted, changes: Overlay): Promise<Mounted | undefined> {
    if (changes.get(input.file) === null) return void this.report.notes.push("New component: nothing to compare with.");
    const overlay: Overlay = {
      ...changes,
      get: (file) => (file === input.stories || file === input.sidecar ? undefined : changes.get(file)),
    };
    const attempt = async ({ source, fallbacks }: Synthesized) => {
      const stage = await this.open({ ...input, overlay, libraries: librariesOf(source) });
      try {
        if (!(await stage.ready())) throw new UserError((await stage.takeErrors())[0]!.message);
        const { names } = await stage.addScenes(source, fallbacks);
        const empty = await emptyNodes(stage);
        await stage.takeErrors();
        stage.scene = names.indexOf(this.report.scene);
        await stage.step("render", stage.scene);
        const nodes = await stage.run(() => window.__fps.domNodes());
        const [error] = await stage.takeErrors();
        return { stage, nodes, input, problem: error?.message ?? (nodes <= empty ? "it renders nothing." : "") };
      } catch (error) {
        await stage.close();
        throw error;
      }
    };
    try {
      let old = await attempt(this.made);
      const own = synthesizeProps(input.file, input.exportName, input.project, { overlay });
      if (own.source !== this.made.source && (old.problem || old.nodes < nodes / 2)) {
        const second = await attempt(own);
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
}

/** What is on the page, as soon as there is something to see. */
const lookAt = (stage: Stage, isPatient: boolean) =>
  stage.run(async (isPatient) => {
    const { domNodes, unknownTags, lacks } = window.__fps;
    const deadline = performance.now() + (isPatient ? 1500 : 0);
    while (/^(nothing|a loading state)$/.test(lacks() ?? "") && performance.now() < deadline)
      await new Promise((done) => setTimeout(done, 50));
    return { nodes: domNodes(), unknown: unknownTags(), lacks: lacks(), ...window.__fps.adapter.gaps() };
  }, isPatient);

/** The providers' own markup is not the component's. */
async function emptyNodes(stage: Stage): Promise<number> {
  await stage.step("render", EMPTY_SCENE);
  const nodes = await stage.run(() => window.__fps.domNodes());
  await stage.step("unmount");
  return nodes;
}
