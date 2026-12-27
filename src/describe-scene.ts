import { readFileSync } from "node:fs";
import path from "node:path";
import type { Themes } from "./app-shell.js";
import type { Stage } from "./browser.js";
import { findPreview } from "./entry.js";
import { isAsyncOnly, isServerOnly, SERVER_ONLY } from "./failure.js";
import { pathIn } from "./files.js";
import { setupName, setupPlace } from "./project.js";
import type { Synthesized } from "./props.js";
import type { Scenes, Tried } from "./try-scenes.js";
import { UserError, type BundleInput, type Report } from "./types.js";

/** Files whose job it is to show what others only show until their data is there. */
const IS_MEANT =
  /(?<!up|down)load(er|ing)|progress|skeleton|spinner|(sign|log)-?(in|up|out)|auth|alert|error|catch|empty|found|toast|offline/i;
export const isMeant = ({ file, project }: BundleInput) => IS_MEANT.test(pathIn(project.root, file));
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
  const madeUp = made.props.length ? `made up from ${source}` : "none";
  report.props = given ? path.basename(input.sidecar ?? input.stories ?? "") : madeUp;
  const fromPage = await stage.run(() => window.__fps.notes);
  report.notes.push(
    ...unregistered,
    ...(given ? missingPreview(input) : []),
    ...missingParts(stage, scene, input),
    ...missingFromApp(shown),
    ...fromPage,
    ...stage.bundle.notes,
    ...wrappersOf(input).map((from) => `Wrapped in providers from ${from}.`),
    ...(isServerOnly(input) ? [SERVER_ONLY] : []),
  );
}

function missingPreview({ stories, project, shell }: BundleInput): string[] {
  const preview = stories && findPreview(project);
  if (!preview || shell?.has(preview) || !PREVIEW_SETUP.test(readFileSync(preview, "utf8"))) return [];
  const from = pathIn(project.root, preview);
  return [`The story renders without the decorators, loaders and globals of ${from}.`];
}

function missingParts(stage: Stage, { lacks, waitsFor, awaits, hasOthers }: Tried, input: BundleInput): string[] {
  const parts = [...new Set(waitsFor.filter(Boolean))].map((name) => `<${name}>`).join(", ");
  if (parts && !hasOthers) throw isAsyncOnly(input, parts);
  const isMissing = lacks && !parts && !isMeant(input);
  const without = [...new Set(awaits)].map((name) => (name ? `<${name}>` : "a component")).join(", ");
  if (!isMissing && !waitsFor.length && !without) return [];
  const missing = isMissing
    ? `Only ${lacks} was measured.`
    : without
      ? `Measured without ${without}: an answer that a setup awaits never comes.`
      : `Of ${parts || "what a <Suspense> holds"}, only the fallback was measured.`;
  // Requests that nobody answers have a remedy in a note of their own.
  const remedy = ` To measure the rest, stub what it waits for or reads in ${setupName(input.project)}.`;
  return [stage.network.requests.size ? missing : missing + remedy];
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
