import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { shellArgument, COMMAND } from "./command.js";
import { isMeasurable, isSelfContained, modulesAt, showsMarkup } from "./component-files.js";
import { captured, filesIn, firstExisting, isFile, SCRIPT } from "./files.js";
import { FACTS } from "./frameworks/facts.js";
import type { Project } from "./types.js";

export const ANY_SCRIPT = `{${SCRIPT}}`;

const ENTRIES = [
  "src/{main,index,client}",
  "{,src/}app/layout",
  "{,src/}pages/_app",
  "{app,src}/root",
  "src/routes/__root",
  "{resources/js,app}/app",
  "entrypoints/popup/main",
  "src/App",
  // Often a server or a library, so only when there is nothing else.
  "{main,index}",
].map((stem) => `${stem}.${ANY_SCRIPT}`);

const PREVIEW = `.storybook/preview.${ANY_SCRIPT}`;

export const firstMatch = (directory: string, patterns: string[]): string | undefined =>
  patterns.flatMap((pattern) => filesIn(directory, pattern))[0];

/** Next.js has none, though one may be left from before. */
export const findPage = ({ appRoot, dependencies, framework }: Project) => {
  const places = [
    "index.html",
    "public/index.html",
    "src/app.html",
    ...(framework.id === "angular" ? ["src/index.html"] : []),
  ];
  return "next" in dependencies ? undefined : firstExisting(appRoot, places);
};

export const findPreview = ({ root }: Project) => firstMatch(root, [PREVIEW]);

/** Files that index.html loads itself. */
export function fromHtml(project: Project, pattern: RegExp, directories = [""]): string[] {
  const html = findPage(project);
  const names = html ? captured(readFileSync(html, "utf8"), pattern) : [];
  return names.flatMap((name) => {
    const places = directories.map((directory) => path.join(directory, name));
    return firstExisting(project.appRoot, places) ?? [];
  });
}

export function findEntry(project: Project): string | undefined {
  const { root, appRoot } = project;
  const [script] = fromHtml(project, /<script[^>]+src=["']([^"']+)["']/g);
  // A layout below a route group or a locale takes the place of the root layout.
  const [nested] = globSync("{,src/}app/{[[]*,(*}/layout.{tsx,jsx,js}", { cwd: root });
  return (
    project.framework.entry?.(project) ??
    script ??
    firstMatch(appRoot, ENTRIES) ??
    (nested
      ? path.join(root, nested)
      : firstMatch(root, [...ENTRIES, ...FACTS.flatMap(({ entries }) => entries ?? []), PREVIEW]))
  );
}

/** What to measure in place of a component that only runs on the server. */
export function adviseAlternative(file: string, project: Project): string {
  const files = new Set([file]);
  // A Set is walked to its end, so this follows what the imports import.
  for (const one of files) for (const next of localImports(one, project)) files.add(next);
  files.delete(file);
  const rendered = [...files].map((one): [string, string] => [one, readFileSync(one, "utf8")]);
  const clients = rendered.filter(([, text]) => /^\s*["']use client["']/m.test(text));
  const isSure = (one: [string, string]) => isSelfContained(...one);
  // One that fetches or reads a context is still a better start than no name; a provider draws no tag of its own.
  const [client] =
    clients.find(isSure) ??
    clients.find((one) => isMeasurable(...one) && showsMarkup(one[1])) ??
    clients.find((one) => isMeasurable(...one) && /<[a-z][\w-]*[\s/>]/.test(one[1])) ??
    [];
  if (client) return `Measure a client component it renders: ${COMMAND} ${shellArgument(client)}`;
  const [other] = rendered.find(isSure) ?? [];
  if (other) return `Measure a component it renders: ${COMMAND} ${shellArgument(other)}`;
  return "next" in project.dependencies && !clients.length
    ? "It renders no client component of your own, so there is nothing to measure here."
    : "Measure the client components it renders.";
}

export function localImports(entry: string, project: Project): string[] {
  const specifiers = captured(readFileSync(entry, "utf8"), /from\s+["']([^"']+)["']/g);
  return specifiers.flatMap((specifier) => localImport(specifier, entry, project) ?? []);
}

export function localImport(specifier: string, importer: string, { appRoot }: Project): string | undefined {
  const roots = specifier.startsWith(".") ? [] : ["src", "app", ""].map((folder) => path.join(appRoot, folder));
  const names = modulesAt(specifier.replace(/^[@~]\/|^[$#](?=lib\/)/, "")).filter((name) => /\.\w+$/.test(name));
  return [path.dirname(importer), ...roots].map((base) => firstExisting(base, names, isFile)).find(Boolean);
}
