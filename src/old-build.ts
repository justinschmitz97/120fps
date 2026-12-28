import fs, { readdirSync, readFileSync, statSync, type Stats } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Rollup } from "vite";
import { filesIn, foldersUpTo, packageOf, pathOf } from "./files.js";
import { git } from "./git.js";
import type { Reachable } from "./harness.js";
import { hashOf, Kept } from "./kept.js";
import { oldAnswer } from "./old-files.js";
import { VERSION } from "./report.js";
import { KEPT } from "./scratch.js";
import type { BundleInput, Overlay } from "./types.js";
import type { OwnConfig } from "./user-config.js";

type Output = Rollup.RollupOutput["output"];

/** What the build of an old version gave, and what it has seen. */
interface Built {
  output: Output;
  reachable: Reachable;
  notes: string[];
  /** Modules, with their content as the old version has it. */
  modules: Map<string, string>;
  /** What was read from the disk, and changed files that a plugin may have looked for. */
  others: Map<string, string>;
}

type OldInput = BundleInput & { overlay: Overlay };
/** What the build made of the project's config. */
type Setting = object & { own: OwnConfig; ignored?: string[] };

const builds = new Kept<Built>("old-builds", 20 * 2 ** 20);

/** Between two edits the old version stays the same, and so does its build. */
export async function buildOld(
  input: OldInput,
  setting: Setting,
  reachable: Reachable,
  notes: string[],
  build: () => Promise<Output>,
  missed: () => string[],
): Promise<Output> {
  const { overlay } = input;
  const key = setting.ignored && keyOf(input, setting);
  const kept = key && builds.get(key);
  if (kept && isCurrent(kept, overlay)) {
    for (const [id, origin] of kept.reachable) reachable.set(id, origin);
    notes.push(...kept.notes);
    return kept.output;
  }
  const noted = notes.length;
  const output = await build();
  const ids = output.flatMap((item) => (item.type === "chunk" ? item.moduleIds : []));
  const files = [...ids, ...reachable.keys()].map((id) => path.normalize(pathOf(id))).filter(path.isAbsolute);
  const modules = new Map(files.map((file) => [file, moduleState(file, overlay)]));
  const seen = [...overlay.changed, ...read].filter((file) => !modules.has(file) && !isOfRun(file));
  const others = new Map(seen.map((file) => [file, stateOf(file)]));
  if (key && !missed().length)
    builds.set(key, { output: plain(output), reachable, notes: notes.slice(noted), modules, others });
  return output;
}

const MAX_IGNORED = 2000;
/** No build reads them, or the package manager notes what is in them. */
const UNREAD = /^(node_modules|\.next|\.turbo|\.output|coverage)$/;

/** The state of all files that Git says nothing about, like `.nuxt`. None if that takes too long to find out. */
export function ignoredFiles(folder: string): string[] | undefined {
  const files: string[] = [];
  const visit = (file: string) => {
    if (UNREAD.test(path.basename(file)) || files.length > MAX_IGNORED) return;
    const stat = statSync(file, { throwIfNoEntry: false });
    // Folders count as well, since a link may lead back up.
    files.push(`${file} ${stat?.isFile() ? stampOf(stat) : ""}`);
    if (stat?.isDirectory()) for (const name of readdirSync(file)) visit(path.join(file, name));
  };
  try {
    const listing = ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"];
    for (const name of git("-C", folder, ...listing).split("\0")) if (name) visit(path.join(folder, name));
  } catch {
    // Something in there may not be read.
    return;
  }
  return files.length > MAX_IGNORED ? undefined : files;
}

const stampOf = ({ size, ctimeMs }: Stats) => `${size} ${ctimeMs}`;

const isCurrent = ({ modules, others }: Built, overlay: Overlay) =>
  overlay.changed.every((file) => modules.has(file) || others.has(file)) &&
  [...modules].every(([file, state]) => moduleState(file, overlay) === state) &&
  [...others].every(([file, state]) => stateOf(file) === state);

function moduleState(file: string, overlay: Overlay): string {
  const old = overlay.get(file);
  return typeof old === "string" ? hashOf(old) : stateOf(file);
}

/** Packages are too many to read all of them, and their time of change cannot be set by hand. */
function stateOf(file: string): string {
  try {
    if (!packageOf(file)) return hashOf(readFileSync(file));
    return stampOf(statSync(file));
  } catch {
    // A file that is not there is part of the key as such, so the old build is made anew once it is.
    return "none";
  }
}

function keyOf({ overlay, ...input }: OldInput, setting: Setting): string | undefined {
  // For whoever works on 120fps itself.
  const own = readdirSync(import.meta.dirname, { encoding: "utf8", recursive: true }).map(
    (name) => statSync(path.join(import.meta.dirname, name)).mtimeMs,
  );
  // A run has a temp folder of its own.
  const env = Object.entries(process.env).filter(([name]) => !/^(TE?MP|TMPDIR|KEPT_BY_120FPS)$/i.test(name));
  const { root, appRoot, workspace } = input.project;
  const folders = [...foldersUpTo(workspace, root), path.resolve(appRoot, setting.own.envDir || ".")];
  // Package managers write down there what they have installed.
  const files = folders.flatMap((folder) => filesIn(folder, "{.env*,node_modules/.*.{json,yaml,yml}}"));
  const around = files.map((file) => [file, hashOf(readFileSync(file))]);
  const plain = (_name: string, value: unknown) =>
    value instanceof Map ? [...value] : typeof value === "function" || value instanceof RegExp ? String(value) : value;
  try {
    return hashOf(JSON.stringify([VERSION, process.version, own, env, around, overlay.base, input, setting], plain));
  } catch {
    // A config with circles in it.
    return;
  }
}

/** Without what cannot be written down. */
const plain = (output: Output) =>
  output.map((item) => {
    if (item.type === "asset") return { type: item.type, fileName: item.fileName, source: item.source };
    const { type, fileName, code, map, imports, moduleIds } = item;
    const sizes = Object.entries(item.modules).map(([id, { renderedLength }]) => [id, { renderedLength }]);
    const modules = Object.fromEntries(sizes);
    return { type, fileName, code, map: JSON.parse(JSON.stringify(map)), imports, moduleIds, modules };
  }) as unknown as Output;

/** Since the process started: the config and plugins may keep a file, and read it only once for all builds. */
const read = new Set<string>();
/** Another one in every run. */
const isOfRun = (file: string) => [tmpdir(), KEPT].some((folder) => file.startsWith(folder + path.sep));
const recorded = (owner: object, name: string) => {
  const original: (...args: unknown[]) => unknown = Reflect.get(owner, name);
  const recording = function (this: unknown, file: unknown, ...rest: unknown[]) {
    if (typeof file !== "string" && !(file instanceof URL)) return original.call(this, file, ...rest);
    const asked = path.resolve(file instanceof URL ? fileURLToPath(file) : file);
    read.add(asked);
    const old = oldAnswer(name, asked, rest);
    return old ? old.answer : original.call(this, file, ...rest);
  };
  Reflect.set(owner, name, recording);
};
for (const name of ["readFile", "readFileSync"]) recorded(fs, name);
recorded(fs.promises, "readFile");
syncBuiltinESMExports();
