import childProcess from "node:child_process";
import fs, { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import workerThreads, { type WorkerOptions } from "node:worker_threads";
import { packageOf } from "./files.js";
import { whileLoading } from "./stale.js";

const roots: string[] = [];
const created: string[] = [];
const isInside = (file: string, directory: string) => !/^\.\.|^\w:|^\\\\/.test(path.relative(directory, file));
// Asked for each time, since the run moves the temp folder after this file is loaded.
const free = () => [tmpdir(), process.env.GITHUB_STEP_SUMMARY || tmpdir()];
/** In the temp folder, for whoever removes them when this process cannot. */
const LIST = "created";
/** Set in Node programs that the build starts: whatever they create may still be needed, so the build removes it. */
const { KEPT_BY_120FPS: kept } = process.env;

type Args = unknown[];
type Write = (...args: Args) => unknown;
type Instead = (args: Args, original: Write) => unknown;

/** Plugins write type declarations and routes. Files that are there stay as they are, new ones go away at the end. */
export function keepFiles(root: string): void {
  process.env.KEPT_BY_120FPS = [...new Set([...roots, root])].join(path.delimiter);
  if (roots.push(root) > 1) return;
  const later = (args: Args) => void queueMicrotask(() => (args.at(-1) as Write | undefined)?.(null));
  const second = ["rename", "copyFile", "cp", "symlink", "link"];
  for (const name of [...second, "writeFile", "appendFile", "truncate", "mkdir", "unlink", "rm", "rmdir"]) {
    const position = Number(second.includes(name));
    guard(fs, `${name}Sync`, position, () => {});
    guard(fs.promises, name, position, async () => {});
    guard(fs, name, position, later);
  }
  const toNowhere: Instead = ([, ...options], original) => original(devNull, ...options);
  for (const name of ["open", "openSync", "createWriteStream"]) guard(fs, name, 0, toNowhere);
  guard(fs.promises, "open", 0, toNowhere);
  workerThreads.Worker = class extends workerThreads.Worker {
    constructor(file: string | URL, { execArgv = process.execArgv, ...options }: WorkerOptions = {}) {
      hasWorker = true;
      super(file, { ...options, execArgv: [...execArgv, `--import=${import.meta.url}`] });
    }
  };
  if (!kept) notePrograms();
  syncBuiltinESMExports();
  if (kept) return;
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --import=${import.meta.url}`;
  // Before the temp folder with the list goes.
  process.prependListener("exit", () => void removeCreated());
}

/** What the build started that nothing here can hold back, and what of the project started it. */
const programs = new Set<string>();
/** Which may start programs that nobody here sees. */
let hasWorker = false;

function notePrograms(): void {
  for (const name of ["execSync", "execFileSync", "spawnSync"]) {
    const original: Write = Reflect.get(childProcess, name);
    Reflect.set(childProcess, name, (...args: Args) => {
      noteProgram(String(args[0]));
      return original(...args);
    });
  }
  const { prototype } = childProcess.ChildProcess;
  // All others come to this one, those of a shell with their command last.
  const spawn: Write = Reflect.get(prototype, "spawn");
  Reflect.set(prototype, "spawn", function (this: unknown, ...args: Args) {
    const { file, args: given } = args[0] as { file: string; args?: string[] };
    noteProgram(/(^|[\\/])(cmd(\.exe)?|sh)$/i.test(file) ? (given?.at(-1) ?? file) : file);
    return spawn.apply(this, args);
  });
}

function noteProgram(command: string): void {
  const calls = new Error().stack!.split("\n").slice(3);
  const from = calls.map((call) => /(?:file:\/\/|\b\w:[\\/]|(?<=[ (])\/).+(?=:\d+:\d+)/.exec(call)?.[0]).find(Boolean);
  // Of 120fps and its browser driver nobody needs to know.
  if (!from || from.startsWith(new URL(".", import.meta.url).href) || packageOf(from) === "playwright-core") return;
  // Vite runs a copy of the config.
  const place = /([^\\/]+)\.timestamp-[^\\/]+$/.exec(from)?.[1] ?? packageOf(from) ?? path.basename(from);
  // Without what comes after its name, which may be a password.
  const [, program = command] = /^\W*([^\s"]+)/.exec(command) ?? [];
  programs.add(`${path.basename(program)} (${place})`);
}

/** Forgets them too: a file of that name which comes later is not ours. Tells whether there were any in a run with this temp folder. */
export function removeCreated(temp = tmpdir()): boolean {
  const file = path.join(temp, LIST);
  if (!existsSync(file)) return false;
  created.push(...fs.readFileSync(file, "utf8").trim().split("\n"));
  // The last ones first, so that a folder is empty by then.
  for (const name of created.toReversed())
    if (name.endsWith(WHOLE)) fs.rmSync(name.slice(0, -1), { recursive: true, force: true });
    else if (fs.lstatSync(name, { throwIfNoEntry: false })?.isDirectory()) removeEmpty(name);
    else fs.rmSync(name, { force: true });
  fs.rmSync(file, { force: true });
  created.length = 0;
  return true;
}

/** What somebody else has saved in a folder of the build meanwhile stays, and so does the folder. */
function removeEmpty(folder: string): void {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true }))
    if (entry.isDirectory()) removeEmpty(path.join(folder, entry.name));
  if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
}

/** Ends a name in the list that was moved or copied there with all that is in it. */
const WHOLE = path.sep;

function mayChange(target: unknown, isCreating: boolean, isWhole = false): boolean {
  if (typeof target !== "string" && !(target instanceof URL)) return true;
  const file = path.resolve(target instanceof URL ? fileURLToPath(target) : target);
  const isKept = roots.some((root) => isInside(file, root)) && !/[\\/]node_modules([\\/]|$)/.test(file);
  if (!isKept || free().some((known) => isInside(file, known))) return true;
  if (created.some((known) => known === file || (known.endsWith(WHOLE) && isInside(file, known)))) return true;
  if (existsSync(file)) return false;
  if (!isCreating) return true;
  let top = file;
  while (!existsSync(path.dirname(top))) top = path.dirname(top);
  const names = [...new Set([top, isWhole ? file + WHOLE : file])];
  created.push(...names);
  fs.appendFileSync(path.join(tmpdir(), LIST), names.map((name) => `${name}\n`).join(""));
  return true;
}

function guard(owner: object, name: string, position: number, instead: Instead): void {
  const original: Write = Reflect.get(owner, name);
  const guarded = function (this: unknown, ...args: Args) {
    const [target, flags] = args;
    const isWriting = typeof flags === "number" ? flags & 3 : /^([wa][xs]?\+?|rs?\+)$/.test(String(flags));
    if (name.startsWith("open") && !isWriting) return original.apply(this, args);
    const isKept =
      !mayChange(args[position], !/^(rm|unlink|truncate)/.test(name), /^(rename|cp)/.test(name)) ||
      (name.startsWith("rename") && !mayChange(target, false));
    return isKept ? instead(args, original) : original.apply(this, args);
  };
  Reflect.set(owner, name, guarded);
}
kept?.split(path.delimiter).forEach(keepFiles);

/** For work that must not overlap: each starts once the last one is over. */
export function queue(): <Result>(work: () => Promise<Result>) => Promise<Result> {
  let before: Promise<unknown> = Promise.resolve();
  return (work) => {
    const result = before.then(work);
    // Only the order matters here: the caller gets the failure with `result`.
    before = result.catch(() => {});
    return result;
  };
}

const builds: [start: number, end: number][] = [];
/** A program may go on for a moment when the plugin that started it is done. */
const LATER_MS = 500;

export async function duringBuild<Result>(work: () => Promise<Result>): Promise<Result> {
  const build: (typeof builds)[0] = [Date.now(), Infinity];
  builds.push(build);
  return work().finally(() => (build[1] = Date.now() + LATER_MS));
}

/** Where Git does not tell: each file, for at most a second. */
function filesBelow(folder: string, until = Date.now() + 1000): string[] {
  if (Date.now() > until) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    // A folder that nobody may read holds nothing that a build wrote for this user.
    return [];
  }
  return entries.flatMap((entry) => {
    const name = path.posix.join(folder, entry.name);
    if (!entry.isDirectory()) return [name];
    return /^(node_modules|\.git)$/.test(entry.name) ? [] : filesBelow(name, until);
  });
}

/** Changed and new files, and single ignored ones such as `.env`: whole ignored folders are what builds leave. */
async function candidates(): Promise<string[]> {
  const list = async (...which: string[]) => {
    const args = ["ls-files", "-z", "--exclude-standard", "--exclude=node_modules", ...which];
    // Nobody should wait for it in a huge repository.
    const { stdout } = await promisify(childProcess.execFile)("git", args, { timeout: 1000, maxBuffer: 1 << 28 });
    return stdout.split("\0");
  };
  try {
    const [changed, ignored] = await Promise.all([
      list("--modified", "--others"),
      list("--others", "--ignored", "--directory"),
    ]);
    return [...changed, ...ignored.filter((name) => !name.endsWith("/"))];
  } catch {
    return filesBelow(".");
  }
}

/** Files below this folder that somebody else has written while a build ran, and the programs which that build started. */
export async function writtenByBuilds(): Promise<{ files: string[]; programs: string[] }> {
  removeCreated();
  // Looking takes as long as ending the browser, and in a repository that ignores no packages seconds.
  if (!builds.length || (!programs.size && !hasWorker)) return { files: [], programs: [] };
  // What this run prints may go into a file, which is written while builds run.
  const outputs = [1, 2].map((descriptor) => fs.fstatSync(descriptor)).filter((stats) => stats.isFile());
  const written = [...new Set(await candidates())].filter((file) => {
    const stats = file && fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stats || outputs.some(({ ino, dev }) => stats.ino === ino && stats.dev === dev)) return false;
    return builds.some(([start, end]) => stats.ctimeMs >= start && stats.ctimeMs <= end);
  });
  return { files: written.sort(), programs: [...programs] };
}

// The process has only one `exit` to take away.
const oneByOne = queue();

/** A config that misses a variable may end the process, and with it the whole run. */
export function withoutExit<Result>(work: () => Promise<Result>): Promise<Result> {
  return oneByOne(() => {
    const { exit } = process;
    const ended = new Promise<never>((_, reject) => {
      process.exit = (code) => reject(new Error(`It calls process.exit(${code ?? ""}).`)) as never;
    });
    return Promise.race([whileLoading(work), ended]).finally(() => (process.exit = exit));
  });
}
