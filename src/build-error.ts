import module from "node:module";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { markupEndings } from "./component-files.js";
import { contentOf, filesIn, firstExisting, foldersUpTo, pathIn, pathOf, posix } from "./files.js";
import { installing, packageNameOf } from "./packages.js";
import { brokenConfig } from "./postcss.js";
import { mappedPaths } from "./project.js";
import { UserError, type BundleInput, type Location, type Project } from "./types.js";
import { closest } from "./typos.js";

interface BuildError extends Error {
  id?: string;
  plugin?: string;
  loc?: { line: number };
}

export const plainText = (error: unknown) =>
  stripVTControlCharacters(String((error as Error | undefined)?.message ?? error));

const NO_REASON = /:undefined:\w+$|^((Build|Transform) failed with|\[plugin [^\]]+\]( .*\.\w+(\?\S*)?(:\d+)*)?$)/;

export function reasonOf(error: unknown, { root }: Project): string {
  const lines = plainText(error)
    .replace(/^[^]*\nCaused by:/, "")
    .split("\n")
    .map((line) => line.trim());
  const reason = lines.find((line) => line && !NO_REASON.test(line)) ?? "";
  // The importer is a copy of the config that Vite deletes, under another name in every run.
  return (
    reason
      // What a tool puts in front, and no file like `[id].tsx`.
      .replace(/^((\w*Error: )|\[[^\]]+\](\s+|$))+/, "")
      .replace(/ imported from .*\.timestamp-.*$/, "")
      .replaceAll(root + path.sep, "")
      .replaceAll(`${posix(root)}/`, "")
  );
}

/** The first line of the file that has one of these texts, or 0. */
const lineOf = (file: string, texts: string[]) =>
  (contentOf(pathOf(file)) ?? "").split("\n").findIndex((line) => texts.some((text) => line.includes(text))) + 1;

/** Vite logs who imports a missing stylesheet; the error it throws next names neither. */
export function failOnMissingSheet(logged: string, project: Project): void {
  const [, specifier, directory] = plainText(logged).match(/resolve `@import "(.+)"` from (.+)/) ?? [];
  if (!specifier || !directory) return;
  const error = unresolvedImport(specifier, filesIn(directory, `*.{css,s[ac]ss,less,${markupEndings()}}`), project);
  const importer = pathIn(project.root, error.details.at?.file ?? directory);
  throw Object.assign(error, { message: `${importer}: ${error.message}` });
}

export function unresolvedImport(specifier: string, importers: string[], project: Project): UserError {
  const quoted = [`"${specifier}"`, `'${specifier}'`];
  const file = importers.map(pathOf).find((id) => path.isAbsolute(id) && lineOf(id, quoted));
  const at = file && { file, line: lineOf(file, quoted) };
  const question = at ? ". Is it installed, generated or built?" : " from this package. Is it installed?";
  const [mapped] = file && specifier[0] !== "." ? mappedPaths(specifier, file) : [];
  // With nothing but a baseUrl, every package counts as mapped onto its own name.
  const isMapped = mapped && !posix(mapped).endsWith(`/${specifier}`);
  const name = packageNameOf(specifier);
  const folder = firstExisting(project.root, [name, `src/${name}`, `app/${name}`]);
  const isOwn = folder && specifier[0] !== ".";
  const wanted = isOwn
    ? path.join(folder, specifier.slice(name.length) || "index")
    : path.resolve(`${file}`, "..", specifier);
  return new UserError(`"${specifier}" does not resolve${question}`, {
    ...(at && { at }),
    ...(at && specifier[0] === "." && { fix: missingFile(wanted, project) }),
    ...installing(specifier, project, file && path.dirname(file)),
    ...(isOwn && { fix: missingFile(wanted, project) }),
    ...(isMapped && { fix: `tsconfig.json maps it to ${pathIn(project.root, mapped)}, which does not exist.` }),
  });
}

function missingFile(file: string, { root }: Project): string {
  const folder = path.dirname(file);
  const similar = closest(
    file,
    filesIn(folder, "*").map((name) => path.basename(name)),
  );
  const has = similar ? `, but ${similar}` : "";
  return `${pathIn(root, folder) || "The project folder"} has no such file${has}. Correct the import, restore the file, or run the script that writes it.`;
}

export function explain(error: unknown, input: BundleInput): UserError {
  // Rolldown hands on what a plugin threw in a list of its own.
  const errors = [error, ...((error as { errors?: unknown[] }).errors ?? [])] as BuildError[];
  const thrown = errors.find((candidate) => candidate instanceof UserError);
  // Rollup puts the plugin in front of the message and the file below it.
  if (thrown) return Object.assign(thrown, { message: reasonOf(thrown, input.project) });
  return explainText(plainText(error), input) ?? explainSource(error, errors, input.project);
}

function explainText(text: string, { project, file }: BundleInput): UserError | undefined {
  const [, extended] =
    text.match(/failed to resolve "extends":"([^"]+)"|Failed to load tsconfig '([^']+)'/)?.filter(Boolean) ?? [];
  if (extended)
    return new UserError(`The tsconfig.json needs ${extended}, which does not exist.`, {
      fix: extended.includes(".nuxt/")
        ? "Run: npx nuxt prepare"
        : "Run the script that writes it, like the project's postinstall.",
    });
  const [, missing, importer = file] =
    text.match(/Could not resolve ['"]([^'"]+)['"](?: (?:from|in) ['"]?([^\s'"]+))?/i) ??
    text.match(/find stylesheet to import[^]*?["']([^"'\n]+)["'][^]*?\n +(\S.*\.s[ac]ss) \d/) ??
    [];
  if (missing) return unresolvedImport(missing, [path.resolve(importer)], project);
  const [, wrong] = text.match(/Failed to load PostCSS config [^]*?\): (?:\[\w+\] )?(.+)/) ?? [];
  const configs = foldersUpTo(project.workspace, project.root).flatMap((folder) =>
    filesIn(folder, "{.postcssrc*,package.json}"),
  );
  if (wrong && configs[0]) return brokenConfig(configs[0], wrong);
  const [, command, written = ""] = text.match(/Command failed: (.+)([^]*?)(?=\n +at |$)/) ?? [];
  if (!command) return;
  // The reason comes last; cmd.exe needs two lines for it.
  const reason = written.trim().split(/\s*\n/).slice(-2).join(" ");
  const message = `A command that your build runs failed: ${command}${reason && `. ${reason}`}`;
  return new UserError(message, { kind: "setup", fix: "Run it in your project folder to see more." });
}

const DEFINE =
  "Define it, or load the file that does with additionalData: css.preprocessorOptions.scss in vite.config (under vite in nuxt.config), sassOptions in next.config.";
const MISSING_PACKAGE = /(?:dependency|plugin) "([^"]+)".*not (?:found|installed)|Cannot find package '([^']+)'/;

function explainSource(error: unknown, errors: BuildError[], project: Project): UserError {
  const text = plainText(error);
  const reason = reasonOf(error, project).replace(/ \(\d+:\d+\)$/, "");
  const sheet = errors.find(({ id }) => /\.(css|s[ac]ss|less)$/.test(id ?? ""))?.id;
  // What a config of the stylesheets requires with Node: the line to correct is there.
  const [, importer] = (sheet && text.match(/Cannot find module [^\n]*\nRequire stack:\n- (.+)/)) || [];
  const at = placeOf(text, errors, project) ?? (sheet && lineInSheet(importer?.trim() ?? sheet, reason));
  // Sass only marks the name, under the line that uses it.
  const [, used = "", indent = "", mark = ""] =
    text.match(/Undefined variable\.[^]*?\d+ [│|](.*)\n *[│|]( *)(\^+)/) ?? [];
  const variable = used.slice(indent.length, indent.length + mark.length);
  const wanted = reason.match(MISSING_PACKAGE)?.slice(1).find(Boolean);
  // With no place to look at, all there is to say is whose build it is.
  const where = pathIn(project.workspace, project.root) || "your project";
  // A plugin that breaks on a file says neither which one it is nor what it was reading.
  const own = !at && errors.find(({ plugin }) => plugin && !/^(vite|120fps|builtin|rolldown)\b(?!-)/.test(plugin));
  const by = own ? ` in the plugin ${own.plugin}${own.id ? ` on ${pathIn(project.root, own.id)}` : ""}` : "";
  // Only from there on a plugin gets the Vite that it was made for.
  const isTooNew = own && !module.registerHooks && / is not a function/.test(reason);
  const run = isTooNew ? "Use Node 22.15 or newer. If it fails there, too, run" : "Run";
  return new UserError(`Build failed${by}: ${variable ? `Sass does not know ${variable}.` : reason}`, {
    ...(!at && { fix: `${run} the own build of ${where}: if that works, report this to 120fps.` }),
    ...(at && { at }),
    ...(sheet && { fix: variable ? DEFINE : "Correct the stylesheet, then measure again." }),
    ...(importer && { fix: "Node finds no such file from here: build the package it is in, or correct the import." }),
    ...(wanted && installing(wanted, project)),
    ...(/sass\.initAsyncCompiler/.test(reason) && { fix: "Update sass in this project to 1.70 or later." }),
  });
}

/** Plugins name the place; Rolldown, Sass and PostCSS only have it in the text. */
function placeOf(text: string, errors: BuildError[], project: Project): Location | undefined {
  const placed = errors.find(({ id, loc }) => id && loc?.line);
  const [, file = placed?.id, line = placed?.loc?.line] =
    text.match(/\[ ([^\]\n]+?):(\d+):\d+ \]/) ??
    text.match(/^\s*(\S.*\.(?:s[ac]ss|vue)) (\d+):\d+ /m) ??
    text.match(/(\S+\.(?:css|less)):(\d+):\d+: /) ??
    [];
  // Escaped like this, it is a module of ours or of a plugin.
  if (file && !file.startsWith("\\0")) return { file: path.resolve(project.root, pathOf(file)), line: Number(line) };
}

/** A stylesheet's error often has no line: the name it complains about leads there. */
function lineInSheet(sheet: string, reason: string): Location {
  const [, ...named] = reason.match(/(?:^|\s)[`'"]([^`'"]+)[`'"]/) ?? [];
  return { file: path.resolve(pathOf(sheet)), line: lineOf(sheet, named) || 1 };
}
