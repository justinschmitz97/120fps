import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { managerIn } from "./command.js";
import { ancestors, contentOf, filesIn, firstExisting, foldersUpTo, nearest, posix } from "./files.js";
import { jsonError } from "./program.js";
import { UserError, type Project } from "./types.js";

export const packageNameOf = (specifier: string) => specifier.replace(/^((@[^/]+\/)?[^/]*).*/s, "$1");

export function readPackage(directory: string): Record<string, any> {
  const file = path.join(directory, "package.json");
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw jsonError(file, text) ?? error;
  }
}

export function checkInstalled(project: Project): void {
  const needed: string[] = [project.framework.packages[0]];
  // Every build for it takes files from there.
  if ("@docusaurus/core" in project.dependencies) needed.push("@docusaurus/core");
  const name = needed.find((one) => !packageDirectory(one, project.root));
  if (!name) return;
  if (firstExisting(project.workspace, [".pnp.cjs"]))
    throw new UserError("120fps needs a node_modules folder, but this project uses Yarn Plug'n'Play.", {
      kind: "setup",
      fix: "Put nodeLinker: node-modules into .yarnrc.yml and run: yarn install",
    });
  const folder = posix(path.relative(project.workspace, project.root)) || "this project";
  throw new UserError(`${name} is not installed in ${folder}.`, { kind: "setup", ...installing(name, project) });
}

/** How to get a missing package. A folder or package of the repository never comes from the registry. */
export function installing(specifier: string, project: Project, importer = project.root): { fix?: string } {
  const { dependencies, workspace, root } = project;
  const name = packageNameOf(specifier);
  const manager = managerIn(workspace) ?? "npm";
  const inWorkspace = (file: string) => posix(path.relative(workspace, file));
  const importing = specifier[0] === "." && nearest(importer, ["package.json"], project);
  const installed = importing ? path.dirname(importing) : packageDirectory(name, root);
  if (installed && path.relative(installed, root).startsWith("..") && !installed.includes("node_modules")) {
    const scripts = Object.keys(readPackage(installed).scripts ?? {});
    const script = scripts.find((one) => one === "build") ?? scripts.find((one) => WRITES_FILES.test(one));
    const folder = inWorkspace(installed);
    if (script) return { fix: `Build that package first, in ${folder}: ${manager} run ${script}` };
    return { fix: `It belongs to ${folder}. Restore the file, or correct the entry in the package.json there.` };
  }
  const links = foldersUpTo(workspace, root).map((folder) => path.join(folder, "node_modules", name));
  const broken = links.find((one) => lstatSync(one, { throwIfNoEntry: false }) && !existsSync(one));
  if (broken) return { fix: `Restore ${inWorkspace(path.resolve(broken, "..", readlinkSync(broken)))}, its folder.` };
  if (name in dependencies) return { fix: `Run: ${manager} install` };
  const sibling = foldersWith(name, workspace).find((folder) => readPackage(folder).name === name);
  if (sibling) return { fix: `List ${inWorkspace(sibling)} in package.json, then run: ${manager} install` };
  // Anything else, like `@/x` or `virtual:x`, is no package's name.
  return /^(@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*$/.test(name) ? { fix: `Run: ${manager} add ${name}` } : {};
}

/** Packages of the repository that have a name or list a package of this name. */
export const foldersWith = (name: string, workspace: string): string[] =>
  filesIn(workspace, "{*,*/*}/package.json", (one) => path.basename(one) === "node_modules")
    // Templates may be no valid JSON.
    .filter((file) => contentOf(file)?.includes(`"${name}"`))
    .map((file) => path.dirname(file));

const WRITES_FILES = /^(generate$|ready$|prepare$|build:|compile|bundle)/;

/** Works for packages whose `exports` hide package.json, and for those pnpm keeps out of node_modules. */
export function packageDirectory(name: string, from: string): string | undefined {
  if (process.versions.pnp) return pnpDirectory(name, from);
  const found = ancestors(from)
    .flatMap((directory) =>
      ["", ".pnpm/node_modules"].map((hidden) => path.join(directory, "node_modules", hidden, name)),
    )
    .find((directory) => existsSync(path.join(directory, "package.json")));
  return found && realpathSync(found);
}

/** Under Yarn Plug'n'Play packages stay in zip files, which Node can read once Yarn has started it. */
function pnpDirectory(name: string, from: string): string | undefined {
  const { resolveToUnqualified } = createRequire(import.meta.url)("pnpapi");
  try {
    return resolveToUnqualified(name, `${from}/`) ?? undefined;
  } catch {
    // Not among the dependencies of the package at `from`.
    return;
  }
}

export function packageEntry(directory: string): string {
  const { exports } = readPackage(directory);
  if (!exports) return createRequire(import.meta.url).resolve(directory);
  let entry = exports["."] ?? exports;
  while (typeof entry === "object") entry = entry.import ?? entry.node ?? entry.default ?? entry.require;
  return path.join(directory, entry);
}

export async function importFile(file: string): Promise<any> {
  const module = await import(pathToFileURL(file).href);
  return module.default ?? module;
}

export async function importPackage(name: string, from: string): Promise<any> {
  const directory = packageDirectory(name, from);
  return directory && importFile(packageEntry(directory));
}
