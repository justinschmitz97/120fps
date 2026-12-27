import commands from "node:child_process";
import fs, { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isFile } from "./files.js";
import { KEPT } from "./scratch.js";

const roots: string[] = [];
const created: string[] = [];
const isInside = (file: string, directory: string) => !/^\.\.|^\w:|^\\\\/.test(path.relative(directory, file));
const isCreated = (file: string) => created.some((known) => isInside(file, known));
// Asked for each time, since the run moves the temp folder after this file is loaded.
const free = () => [tmpdir(), process.env.GITHUB_STEP_SUMMARY ?? tmpdir()];
const list = () => path.join(tmpdir(), "created");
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
  if (kept) return syncBuiltinESMExports();
  for (const name of ["execSync", "execFileSync", "spawnSync"]) guardCommand(name);
  syncBuiltinESMExports();
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --import=${import.meta.url}`;
  // Before the temp folder with the list goes.
  process.prependListener("exit", () => {
    if (existsSync(list())) created.push(...fs.readFileSync(list(), "utf8").trim().split("\n"));
    for (const file of created) fs.rmSync(file, { recursive: true, force: true });
  });
}

function mayChange(target: unknown, isCreating: boolean): boolean {
  if (isRestoring || (typeof target !== "string" && !(target instanceof URL))) return true;
  const file = path.resolve(target instanceof URL ? fileURLToPath(target) : target);
  const isKept = roots.some((root) => isInside(file, root)) && !/[\\/]node_modules([\\/]|$)/.test(file);
  if (!isKept || free().some((known) => isInside(file, known)) || isCreated(file)) return true;
  if (existsSync(file)) return false;
  if (!isCreating) return true;
  let top = file;
  while (!existsSync(path.dirname(top))) top = path.dirname(top);
  created.push(top);
  if (kept) fs.appendFileSync(list(), `${top}\n`);
  return true;
}

function guard(owner: object, name: string, position: number, instead: Instead): void {
  const original: Write = Reflect.get(owner, name);
  const guarded = function (this: unknown, ...args: Args) {
    const [target, flags] = args;
    const isWriting = typeof flags === "number" ? flags & 3 : /^([wa][xs]?\+?|rs?\+)$/.test(String(flags));
    if (name.startsWith("open") && !isWriting) return original.apply(this, args);
    const isKept =
      !mayChange(args[position], !/^(rm|unlink|truncate)/.test(name)) ||
      (name.startsWith("rename") && !mayChange(target, false));
    return isKept ? instead(args, original) : original.apply(this, args);
  };
  Reflect.set(owner, name, guarded);
}

/** What a command of the build had written, and what is there again as it was before. */
export const restored = new Set<string>();
export const REPLACED = path.join(KEPT, "replaced");
/** Node programs have the guards above, and Git is asked for the commit. */
const HARMLESS = /^("[^"]*[\\/]|\S*[\\/])?(git|node)(\.exe)?"?(\s[^&|;>]*)?$/;
let isRestoring = false;
const { execFileSync } = commands;

/** Other programs write past the guards, so what was there before comes back as soon as they are done. */
function guardCommand(name: string): void {
  const original: Write = Reflect.get(commands, name);
  Reflect.set(commands, name, function (this: unknown, ...args: Args) {
    if (HARMLESS.test(args.slice(0, 2).filter(Boolean).flat().join(" "))) return original.apply(this, args);
    const before = roots.map(unsaved);
    try {
      return original.apply(this, args);
    } finally {
      isRestoring = true;
      try {
        before.forEach((contents, index) => contents && restore(roots[index]!, contents));
      } finally {
        isRestoring = false;
      }
    }
  });
}

const gitIn = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 });

const MAX_BYTES = 10 * 2 ** 20;

/** All that Git could not bring back, with its content unless it is a folder, gone or huge. None without Git. */
function unsaved(root: string): Map<string, Buffer | undefined> | undefined {
  const list = (...args: string[]) => gitIn(root, "ls-files", "-z", "--others", "--exclude-standard", ...args);
  try {
    const names = `${list("--modified")}${list("--ignored", "--directory")}`.split("\0").filter(Boolean);
    const contentOf = (file: string) =>
      isFile(file) && fs.statSync(file).size < MAX_BYTES ? fs.readFileSync(file) : undefined;
    return new Map(names.map((name) => [name, contentOf(path.join(root, name))]));
  } catch {
    // No repository.
    return;
  }
}

function restore(root: string, before: Map<string, Buffer | undefined>): void {
  const after = unsaved(root);
  const folders = [...before.keys()].filter((name) => name.endsWith("/"));
  const isListed = (name: string, ...args: string[]) =>
    gitIn(root, "ls-files", ...args, "--", `:(literal)${name}`).length > 0;
  for (const name of after ? new Set([...before.keys(), ...after.keys()]) : []) {
    const file = path.join(root, name);
    const known = before.get(name);
    if (before.has(name) ? !known || after?.get(name)?.equals(known) : isCreated(file)) continue;
    // Git names the ignored files of a folder one by one as soon as it holds something new.
    const wasInFolder = folders.some((folder) => name.startsWith(folder));
    if (wasInFolder && !isListed(name, "--others", "--exclude-standard")) continue;
    const isTracked = isListed(name);
    // A folder or a submodule.
    if (existsSync(file) ? !isFile(file) : !known && !isTracked) continue;
    const content = known ?? (isTracked ? gitIn(root, "cat-file", "--filters", `:./${name}`) : undefined);
    // Whoever saved a file at that very moment finds it there.
    const copy = path.join(REPLACED, name);
    fs.mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 });
    if (existsSync(file)) fs.copyFileSync(file, copy);
    restored.add(name);
    if (content) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    } else created.push(file);
  }
}

kept?.split(path.delimiter).forEach(keepFiles);

/** For work that must not overlap: each starts once the last one is over. */
export function queue(): <Result>(work: () => Promise<Result>) => Promise<Result> {
  let before: Promise<unknown> = Promise.resolve();
  return (work) => {
    const result = before.then(work);
    before = result.catch(() => {});
    return result;
  };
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
    return Promise.race([work(), ended]).finally(() => (process.exit = exit));
  });
}
