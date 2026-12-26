import fs, { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import threads, { type WorkerOptions } from "node:worker_threads";

const roots: string[] = [];
const created: string[] = [];
const isInside = (file: string, directory: string) => !/^\.\.|^\w:|^\\\\/.test(path.relative(directory, file));
/** Set in Node programs that the build starts: whatever they create may still be needed, so the build removes it. */
const { KEPT_BY_120FPS: kept } = process.env;

/** Plugins write type declarations and routes. Files that are there stay as they are, new ones go away at the end. */
export function keepFiles(root: string): void {
  if (roots.push(root) > 1) return;
  const list = path.join(tmpdir(), "created");
  const mayChange = (target: unknown, isCreating: boolean): boolean => {
    if (typeof target !== "string" && !(target instanceof URL)) return true;
    const file = path.resolve(target instanceof URL ? fileURLToPath(target) : target);
    const isKept = roots.some((root) => isInside(file, root)) && !/[\\/]node_modules([\\/]|$)/.test(file);
    if (!isKept || file === process.env.GITHUB_STEP_SUMMARY || created.some((known) => isInside(file, known)))
      return true;
    if (existsSync(file)) return false;
    if (!isCreating) return true;
    let top = file;
    while (!existsSync(path.dirname(top))) top = path.dirname(top);
    created.push(top);
    if (kept) fs.appendFileSync(list, `${top}\n`);
    return true;
  };
  const guard = (owner: any, name: string, position: number, instead: (args: any[], original: any) => unknown) => {
    const original = owner[name];
    owner[name] = function guarded(...args: any[]) {
      const [target, flags] = args;
      const isWriting = typeof flags === "number" ? flags & 3 : /^([wa][xs]?\+?|rs?\+)$/.test(flags);
      if (name.startsWith("open") && !isWriting) return original.apply(this, args);
      const isKept =
        !mayChange(args[position], !/^(rm|unlink|truncate)/.test(name)) ||
        (name.startsWith("rename") && !mayChange(target, false));
      return isKept ? instead(args, original) : original.apply(this, args);
    };
  };
  const later = (args: any[]) => void queueMicrotask(() => args.at(-1)?.(null));
  const second = ["rename", "copyFile", "cp", "symlink", "link"];
  for (const name of [...second, "writeFile", "appendFile", "truncate", "mkdir", "unlink", "rm", "rmdir"]) {
    const position = Number(second.includes(name));
    guard(fs, `${name}Sync`, position, () => {});
    guard(fs.promises, name, position, async () => {});
    guard(fs, name, position, later);
  }
  const toNowhere = ([, ...options]: any[], original: any) => original(devNull, ...options);
  for (const name of ["open", "openSync", "createWriteStream"]) guard(fs, name, 0, toNowhere);
  guard(fs.promises, "open", 0, toNowhere);
  syncBuiltinESMExports();
  // Given an environment, a worker takes the options of Node from it, too.
  const { Worker } = threads;
  threads.Worker = class extends Worker {
    constructor(file: string | URL, options?: WorkerOptions) {
      super(file, { env: process.env, ...options });
    }
  };
  syncBuiltinESMExports();
  if (kept) return;
  process.env.KEPT_BY_120FPS = root;
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --import=${import.meta.url}`;
  // Before the temp folder with the list goes.
  process.prependListener("exit", () => {
    if (existsSync(list)) created.push(...fs.readFileSync(list, "utf8").trim().split("\n"));
    for (const file of created) fs.rmSync(file, { recursive: true, force: true });
  });
}
if (kept) keepFiles(kept);

/** A config that misses a variable may end the process, and with it the whole run. */
export function withoutExit<Result>(work: Promise<Result>): Promise<Result> {
  const { exit } = process;
  const ended = new Promise<never>((_, reject) => {
    process.exit = (code) => reject(new Error(`It calls process.exit(${code ?? ""}).`)) as never;
  });
  return Promise.race([work, ended]).finally(() => (process.exit = exit));
}
