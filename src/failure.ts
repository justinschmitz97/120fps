import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import type { Stage } from "./browser.js";
import { argument, COMMAND } from "./command.js";
import { measureInstead } from "./entry.js";
import { contentOf, pathIn, sourceFiles } from "./files.js";
import { elsewhere, setupPlace } from "./project.js";
import type { Synthesized } from "./props.js";
import { explainError } from "./provider-advice.js";
import { lineOf, nodesIn, parseText } from "./syntax.js";
import { NothingToMeasure, UserError, type BundleInput, type Location, type Project, type Report } from "./types.js";

export type Thrown = Awaited<ReturnType<Stage["takeErrors"]>>[number];

/** A way to show the component that did not work out. */
export interface Attempt {
  input: BundleInput;
  stage: Stage;
  made: Synthesized;
  report: Report;
  error?: Thrown;
  /** Where in the project it was thrown. */
  at?: Location;
}

export const SERVER_ONLY = 'Server component: no JavaScript sent, no updates, unless a "use client" file imports it.';
/** Hooks, handlers and state only work in client components. */
export const ACTS = /\buse([A-Z]\w*)?\(|\bon[A-Z]\w*=|\bthis\.state\b/;
export const isServerOnly = ({ file, project }: BundleInput) =>
  "next" in project.dependencies &&
  /^(src\/)?app\//.test(pathIn(project.root, file)) &&
  !RegExp(`^\\s*["']use client["']|${ACTS.source}`, "m").test(readFileSync(file, "utf8"));

const onlyOnServer = ({ file, project }: BundleInput, why: string) =>
  new NothingToMeasure(`${why}, so this component cannot run in a browser. ${measureInstead(file, project)}`);

export const isAsyncOnly = (input: BundleInput, parts: string) =>
  onlyOnServer(input, `It only shows the fallback of ${parts}, an async component`);

/** An error that says the component needs Node.js or a server to answer. */
export function forServer({ input, stage, error }: Attempt, hasLoaded: boolean): NothingToMeasure | undefined {
  if (!error) return;
  const { serverFile } = stage.bundle;
  // What an empty stand-in for `fs` leads to; a complaint of the app's own reads differently.
  const isForServer = /is not (defined|a function|a constructor)|undefined|Cannot find module/;
  // While rendering, only a message with the stand-in's name is surely about that.
  const reason = hasLoaded ? /__vite_browser_external/ : isForServer;
  const umi = "@umijs/max" in input.project.dependencies ? ", and only the build of Umi replaces @umijs/max" : "";
  if (serverFile && reason.test(error.message))
    return onlyOnServer(input, `${path.basename(serverFile)} needs Node.js (${error.message})${umi}`);
  if (/async Client Component/.test(error.message))
    return onlyOnServer(input, "It waits for an async component or a promise like that of cookies()");
}

export function explainFailure(attempt: Attempt, emptyInApp?: NothingToMeasure): UserError {
  const { input, error, at } = attempt;
  if (!error) return explainEmpty(attempt);
  if (emptyInApp) return emptyInApp;
  const isOfSetup = at && input.setup && path.resolve(at.file) === path.resolve(input.setup);
  const fix = isOfSetup
    ? `${path.basename(at.file)} itself throws this: fix line ${at.line} there.`
    : (explainError(error.message, input, at) ?? adviseProps(attempt, error.message));
  return new UserError(error.message, { kind: "render", at, fix });
}

const madeUpNames = ({ made }: Attempt) => made.props.slice(0, 6).map(([name]) => name);
const valuesOf = (attempt: Attempt) => {
  const names = madeUpNames(attempt).join(", ");
  return names && `made-up values for ${names}`;
};
const initOf = ({ report }: Attempt) => `${COMMAND} ${report.file} --init`;

/** Hooks that bring something from outside: a context, a store, data. */
const OUTER_HOOK = /\b(use(?!State|Reducer|Ref|Id\b|Memo|Callback|\w*Effect)[A-Z]\w*|inject)(?=[(<])/g;
const outerHooks = ({ input, at }: Attempt) => {
  const hooks = [input.file, at?.file ?? ""].flatMap((file) => contentOf(file)?.match(OUTER_HOOK) ?? []);
  return [...new Set(hooks)].slice(0, 3).join(", ");
};

function explainEmpty(attempt: Attempt): UserError {
  const { input, stage, made, report } = attempt;
  if (input.sidecar)
    return new UserError(`It renders nothing with the props in ${path.basename(input.sidecar)}.`, { kind: "render" });
  const { parts = [] } = made;
  if (parts.length > 1 && madeUpNames(attempt).includes("children")) {
    const { name, ext } = path.parse(input.file);
    const { component } = report;
    const fix = `Put them together as your app does, in ${name}.120fps${ext} next to it: export default () => <${component}>…</${component}>;`;
    return new NothingToMeasure(`${component} alone is an empty frame for its parts ${parts.join(", ")}.`, { fix });
  }
  const reason = emptyBecause(input.file, input.project);
  if (reason) return new NothingToMeasure(reason);
  const values = valuesOf(attempt);
  const [host] = /(?<=^Only the real app has ).+(?=\. Here)/m.exec(stage.bundle.notes.join("\n")) ?? [];
  const source = host ?? (stage.network.requests.size ? "an unanswered request" : !values && outerHooks(attempt));
  const why = source
    ? `with what ${source} gives it here. ${elsewhere(input.project)}`
    : `${values ? `with ${values}` : "on its own"}.`;
  const better = values ? `, or give it props that show something: ${initOf(attempt)}` : ".";
  return new NothingToMeasure(`It renders nothing ${why} Measure a component that uses it${better}`);
}

/** What to change about the props, if they are the reason. */
function adviseProps(attempt: Attempt, message: string): string {
  const { input, made, at } = attempt;
  const setUp = elsewhere(input.project);
  if (/^It .* by itself, so/.test(message))
    return `Without the state that line checks, like a signed-in user, it does the same for everybody. ${setUp}`;
  if (input.sidecar) return `Check the props in ${path.basename(input.sidecar)}.`;
  if (!made.props.length) {
    const hooks = outerHooks(attempt);
    return `It takes no props, so this comes from its own code or ${hooks ? `from what ${hooks} gives it. ${setUp}` : "a package it imports."}`;
  }
  // With none of the props near the failing line, other values for them would change nothing.
  const names = ["props", ...made.props.map(([name]) => name)].join("|");
  const near = at && contentOf(at.file)?.split("\n", at.line).slice(-5).join("\n");
  if (near !== undefined && !new RegExp(`\\b(${names})\\b`).test(near))
    return `No prop is used there, so the value comes from a module, a context or a store. ${setUp}`;
  return `Give it real props instead of ${valuesOf(attempt)}: ${initOf(attempt)}`;
}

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
  const when = condition ? ` if ${condition}` : "";
  return `It renders nothing, and line ${lineOf(away)} leads to another page${when}. Set the state it checks, like a signed-in user, in ${setupPlace(project)}.`;
}
