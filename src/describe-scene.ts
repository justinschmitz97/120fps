import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import type { Themes } from "./app-shell.js";
import type { Stage } from "./browser.js";
import { isMarkup, OUTER_HOOK } from "./component-files.js";
import { findPreview } from "./entry.js";
import { hasSlots, isAsyncOnly, isServerOnly, SERVER_ONLY } from "./failure.js";
import { captured, packageOf, pathIn } from "./files.js";
import { STYLES } from "./import-graph.js";
import { DEFAULT_BUDGETS, relevantMs } from "./limits.js";
import { packageDirectory, packageNameOf } from "./packages.js";
import { setupName, setupPlace } from "./project.js";
import type { Synthesized } from "./props.js";
import { nodesIn, parseText } from "./syntax.js";
import type { Scenes, Tried } from "./try-scenes.js";
import { UserError, type BundleInput, type Project, type Report } from "./types.js";

/** Files whose job it is to show what others only show until their data is there. */
const IS_MEANT =
  /(?<!up|down)load(er|ing)|progress|skeleton|\bbones?\b|shimmer|placeholder|spinner|(sign|log)-?(in|up|out)|auth|alert|error|catch|empty|found|toast|offline/i;

/** In any of the frameworks: a condition, a state, something from outside, or something that comes later. */
const CAN_CHANGE =
  /\bif\b|&&|\|\||(?<!\?)\?(?![?:])|\b(use[A-Z]\w*|require|import|ref|inject|when|until|input|(create)?(signal|resource|async|store))\(|\bawait\b|\bng(If|Switch)\b|@(defer|switch)\b|<(Show|Switch|Suspense)\b|\$(state|derived|props)\b|\btemplateUrl\b/i;
/** Whether it never shows anything else: no condition, no hook, and nothing but packages and styles that it uses. */
function isAllOfIt(code: string, { dependencies, root }: Project): boolean {
  const imports = [...code.matchAll(/\bimport\s(?:([^;"']*?)\sfrom)?\s*["']([^"']+)["']/g)];
  const isKnown = (from = "") => {
    const name = packageNameOf(from);
    // One of the same repository, which is only linked, may hold what comes later.
    return STYLES.test(from) || (name in dependencies && !!packageOf(packageDirectory(name, root) ?? ""));
  };
  const known = new Set(imports.flatMap(([, names]) => names?.match(/\w+/g) ?? []));
  const parts = captured(code, /(?<!\w)<([A-Z]\w*|component\b|\w+-[\w-]+)/g);
  return (
    imports.every(([, , from]) => isKnown(from)) && parts.every((name) => known.has(name)) && !CAN_CHANGE.test(code)
  );
}

/** What a component may only show until it knows who looks at it, or its data. */
const UNTIL_KNOWN = /loading state|signed-in user/;
/** Said in one sentence, so there is no form to measure, whatever the file is called. */
const AT_A_GATE = /request to sign in|without access/;

/** Not of such a text when the code goes on to show something else, and has no login form of its own. */
function isMeant({ file, project }: BundleInput, lacks = ""): boolean {
  if (AT_A_GATE.test(lacks)) return false;
  const code = readFileSync(file, "utf8");
  const branches = code.match(/(\breturn|[?:])\s*\(?\s*<\w|\bv-else\b/g) ?? [];
  const hooks = /\b(use(State|Reducer|SWR|Fetch|AsyncData|Auth|Session|User|\w*Query)|ref)\b/;
  const goesOn = branches.length > 1 && hooks.test(code) && !/password/i.test(code);
  return IS_MEANT.test(pathIn(project.root, file)) && !(goesOn && UNTIL_KNOWN.test(lacks));
}

const V_FOR = /\bv-for="[^"]*?\s(?:in|of)\s+([^"]+)"/g;
const OFTEN_EMPTY = /error|issue|toast|selected|checked|field/i;
/** Whether a list stays empty that the component fills with what a store, a hook or a request gives it. */
function hasNoRows({ lists }: Tried, { file }: BundleInput, hasRequests: boolean): boolean {
  if (!lists.empty || lists.filled) return false;
  const code = readFileSync(file, "utf8");
  const tree = parseText("list.tsx", captured(code, /<script[^>]*>([^]*?)<\/script>/g).join("\n") || code);
  const outside: string[] = [];
  const isOutside = (text: string) =>
    outside.some((name) => new RegExp(`(?<![.\\w])${name}\\b`).test(text)) ||
    (hasRequests ? /\b(use[A-Z]\w*|ref|reactive)[(<]/ : OUTER_HOOK).test(text);
  for (const { name, initializer } of nodesIn(tree, ts.isVariableDeclaration))
    if (initializer && !ts.isFunctionLike(initializer) && isOutside(initializer.getText()))
      outside.push(...(name.getText().match(/\w+/g) ?? []));
  const mapped = nodesIn(tree, ts.isPropertyAccessExpression).filter(({ name }) => name.text === "map");
  const listed = [...mapped.map(({ expression }) => expression.getText()), ...captured(code, V_FOR)];
  return listed.some((list) => isOutside(list) && !OFTEN_EMPTY.test(list));
}
const PREVIEW_SETUP = /decorators|initialGlobals|loaders/;

interface Shown {
  input: BundleInput;
  made: Synthesized;
  report: Report;
  themes: Themes;
  /** With the app's providers it shows nothing. */
  isEmptyInApp: boolean;
}

export async function describeScene(stage: Stage, { names, given }: Scenes, scene: Tried, shown: Shown): Promise<void> {
  const { input, made, report } = shown;
  report.domNodes = scene.nodes;
  const unregistered = describeUnregistered(scene, input);
  report.scene = names[scene.index] ?? "";
  report.given = await stage.run((index) => window.__fps.adapter.given(index), scene.index);
  const source = /\.[mc]?jsx?$/.test(input.file) ? "how its code uses them" : "its types";
  // Props with a default of their own are only given in the last scene.
  const isGiven = made.props.length || Object.keys(report.given ?? {}).length;
  const madeUp = isGiven ? `made up from ${source}` : "none";
  const written = input.together
    ? `made up, put together as in ${input.together.from}`
    : path.basename(input.sidecar ?? input.stories ?? "");
  report.props = given ? written : madeUp;
  const { fromPage, asked } = await stage.run(() => ({ fromPage: window.__fps.notes, asked: [...window.__fps.asked] }));
  for (const request of asked) stage.network.all.add(request);
  report.notes.push(
    ...unregistered,
    ...(given ? missingPreview(input) : []),
    ...missingParts(stage, scene, input),
    ...hiddenParts(scene, input),
    ...missingFromApp(shown),
    ...fromPage,
    ...stage.bundle.notes,
    ...wrappersOf(input).map((from) => `Wrapped in providers from ${from}.`),
    ...(isServerOnly(input) ? [SERVER_ONLY] : []),
  );
}

/** `<Card>` or `<Tabs>` around nothing but a made-up text is no scene of its parts. */
export function isFrame(
  { isBare, cost }: Tried,
  { input, made: { parts = [], props } }: Pick<Shown, "input" | "made">,
): boolean {
  const isFilled = isMarkup(input.file)
    ? /<slot\b/.test(readFileSync(input.file, "utf8"))
    : props.some(([name, value]) => name === "children" && value === '"Text"');
  const isCheap = cost < relevantMs(DEFAULT_BUDGETS.mount);
  return hasSlots(parts) && isBare && isFilled && isCheap && !input.sidecar && !input.stories;
}

/** Whether made-up data may show more of it. */
export function needsData(scene: Tried, input: BundleInput, { network }: Stage): boolean {
  const { lacks, waitsFor, awaits, still } = scene;
  const isWaiting = waitsFor.length || awaits.length || still || /^(nothing|a loading state)$/.test(lacks ?? "");
  return !isMeant(input, lacks) && (!!isWaiting || hasNoRows(scene, input, network.requests.size > 0));
}

function missingPreview({ stories, project, shell }: BundleInput): string[] {
  const preview = stories && findPreview(project);
  if (!preview || shell?.has(preview) || !PREVIEW_SETUP.test(readFileSync(preview, "utf8"))) return [];
  const from = pathIn(project.root, preview);
  return [`The story renders without the decorators, loaders and globals of ${from}.`];
}

function missingParts(stage: Stage, scene: Tried, input: BundleInput): string[] {
  const { lacks, waitsFor, awaits, hasOthers, still, isBare } = scene;
  const parts = [...new Set(waitsFor.filter(Boolean))].map((name) => `<${name}>`).join(", ");
  if (parts && !hasOthers) throw isAsyncOnly(input, parts);
  const code = readFileSync(input.file, "utf8");
  const isWhole = isAllOfIt(code, input.project);
  // With nothing behind it, it is a stand-in, but not so a title like "Loading docks", or the button that leads to a login.
  const isTitle = lacks === "a loading state" && !still && !isBare;
  const isStub =
    isWhole &&
    !isTitle &&
    (AT_A_GATE.test(lacks ?? "") || (UNTIL_KNOWN.test(lacks ?? "") && !/<(a|button|input|\w*Link)\b/.test(code)));
  const isMissing = lacks && !isMeant(input, lacks) && (!isWhole || isStub);
  const without = [...new Set(awaits)].map((name) => (name ? `<${name}>` : "a component")).join(", ");
  // What is made up in the browser would not reach it either.
  if (parts) return [`Of ${parts}, only the fallback was measured: an async component runs on the server alone.`];
  const { size: requests } = stage.network.requests;
  const [missing] = [
    isMissing && `Only ${lacks} was measured.`,
    without &&
      `Measured without ${without}: what awaits in its setup shows only inside a <Suspense>, once that is done.`,
    waitsFor.length && "Of what a <Suspense> holds, only the fallback was measured.",
    !lacks &&
      still &&
      !isWhole &&
      !isMeant(input) &&
      `It still shows ${still}, so what comes after that was not measured.`,
    !lacks && hasNoRows(scene, input, !!requests) && "A list in it has no rows here, so none was measured.",
  ].filter((one) => !!one);
  if (!missing) return [];
  // Requests that nobody answers have a remedy in a note of their own.
  const remedy = ` To measure the rest, stub what it waits for or reads in ${setupName(input.project)}.`;
  if (isStub) return [`${missing} Its code shows nothing else, so measure the component that comes after it.`];
  return [requests ? missing : missing + remedy];
}

function hiddenParts({ empty }: Tried, { together }: BundleInput): string[] {
  const hidden = together?.parts.filter((name) => empty.includes(name)) ?? [];
  return hidden.length ? [`Not shown at first, so not part of the mount: ${hidden.join(", ")}.`] : [];
}

function missingFromApp({ input, themes, isEmptyInApp }: Shown): string[] {
  const { project, setup, shell } = input;
  const missing = [...themes].flatMap(([theme, isInShell]) => (setup || (shell && isInShell) ? [] : theme));
  const notes = missing.map((theme) => {
    const from = pathIn(project.root, theme.getSourceFile().fileName);
    return `Measured without the ${theme.tagName.getText()} of ${from}, so the app's theme is missing.`;
  });
  if (!shell?.size && isEmptyInApp)
    notes.push(
      `Measured without what the app sets up around its root, since nothing shows with it. Set up what it checks, like a signed-in user, in ${setupName(project)}.`,
    );
  return notes;
}

function wrappersOf({ project, shell, setup, providers }: BundleInput): string[] {
  const [first] = shell?.keys() ?? [];
  return [
    ...[first, setup].flatMap((file) => (file ? pathIn(project.root, file) : [])),
    ...providers.flatMap(({ from, without }) => (from && without ? `${from}, without ${without}` : from || [])),
  ];
}

/** Vue draws an empty tag for a component it does not know, which costs nothing and shows nothing. */
function describeUnregistered({ nodes, unknown }: Tried, { project, file }: BundleInput): string[] {
  const { register } = project.framework.words;
  if (!register || !unknown.length) return [];
  const source = readFileSync(file, "utf8");
  const names = [...new Set(unknown)].map((tag) => source.match(new RegExp(`<(${tag})\\b`, "i"))?.[1] ?? tag);
  const message = `Not registered, so only empty tags: ${names.join(", ")}.`;
  const fix =
    "nuxt" in project.dependencies
      ? "Nuxt finds components when it prepares. Run: npx nuxi prepare"
      : `Register them in ${setupPlace(project)}: export ${register(names[0] ?? "")}`;
  // At most an element around them is left.
  if (nodes - unknown.length < 2) throw new UserError(message, { kind: "render", fix });
  return [`${message} ${fix}`];
}
