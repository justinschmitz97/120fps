import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import * as module from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ancestors, packageOf } from "./files.js";

// Without the recording below.
const { readdirSync, statSync } = fs;

/** What this process has loaded and goes on using, with its state back then. Only one that stays open keeps a record. */
let states: Map<string, string> | undefined;
const running = new AsyncLocalStorage<"config" | "build" | "120fps">();

/** For configs, which are loaded once: whatever anyone reads or looks for on the way counts as loaded, too. */
export const whileLoading = <Result>(work: () => Result): Result => running.run("config", work);
export const whileBuilding = <Result>(work: () => Result): Result => running.run("build", work);
/** For all that 120fps does by itself between them. */
export const whileMeasuring = <Result>(work: () => Result): Result => running.run("120fps", work);

const namesIn = (folder: string, recursive = false): string[] => {
  try {
    return readdirSync(folder, { encoding: "utf8", recursive });
  } catch {
    // Often looked for and not there; once it is, its names make the state another one.
    return [];
  }
};

const ALL_BELOW = `${path.sep}**`;

/** A path that ends with a slash stands for the names in a folder. The time is the one that nobody can set by hand. */
function stateOf(file: string): string {
  if (file.endsWith(ALL_BELOW)) return namesIn(path.dirname(file), true).join("\n");
  if (file.endsWith(path.sep)) return namesIn(file).join("\n");
  try {
    const stat = statSync(file, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return "folder";
    return stat ? `${stat.size} ${stat.ctimeMs}` : "none";
  } catch {
    // A path through a file, or one that may not be read: as good as absent, until it can be.
    return "none";
  }
}

export function keep(file: string): void {
  if (states && !states.has(file)) states.set(file, stateOf(file));
}

/** To be called before anything of a project is loaded. Tells whether this version of Node.js can do it. */
export function recordLoaded(): boolean {
  // Node has it since 22.15.
  if (!module.registerHooks) return false;
  states = new Map();
  module.registerHooks({
    resolve(id, context, next) {
      const found = next(id, context);
      if (!found.url.startsWith("file:")) return found;
      const file = fileURLToPath(found.url);
      keep(file);
      if (!packageOf(file)) for (const folder of ancestors(path.dirname(file))) keep(path.join(folder, "package.json"));
      return found;
    },
  });
  const asked = ["readFile", "readdir", "opendir", "open", "stat", "lstat", "access"];
  for (const name of [...asked, ...asked.map((name) => `${name}Sync`), "existsSync", "createReadStream"])
    record(fs, name);
  for (const name of asked) record(fs.promises, name);
  module.syncBuiltinESMExports();
  return true;
}

/** Between a file and whoever wants it. */
const PASSES_ON =
  /^node:|[\\/]node_modules[\\/](typescript|tinyglobby|fdir|fast-glob|@nodelib[\\/][^\\/]+|graceful-fs)[\\/](?!.*[\\/]node_modules[\\/])/;
/** They read a file again for each build, Tailwind 3 when it has changed. What Vue's plugin keeps is for its dev server. */
const READS_ANEW =
  /[\\/]node_modules[\\/]((rolldown-)?vite|@vitejs[\\/]plugin-vue|sass|tailwindcss|@tailwindcss[\\/]node|playwright-core)[\\/](?!.*[\\/]node_modules[\\/])/;
const own = new URL(".", import.meta.url).href;
const guard = new URL("guard.js", own).href;

type Recording = (...args: unknown[]) => unknown;

function callersOf(recording: Recording, limit: number): NodeJS.CallSite[] {
  const { stackTraceLimit, prepareStackTrace } = Error;
  const holder: { stack?: unknown } = {};
  Error.stackTraceLimit = limit;
  Error.prepareStackTrace = (_, sites) => sites;
  Error.captureStackTrace(holder, recording);
  const sites = holder.stack as NodeJS.CallSite[];
  Object.assign(Error, { stackTraceLimit, prepareStackTrace });
  return sites;
}

/** Whether the code that asks for a file is known to keep nothing of it. Any other may, in a variable of its module. */
function isReadAnew(recording: Recording): boolean {
  // Nearly always the nearest is enough, and each more takes time.
  for (const limit of [1, 12])
    for (const site of callersOf(recording, limit)) {
      const file = site.getFileName();
      if (file ? file === guard || PASSES_ON.test(file) : !site.isEval()) continue;
      return !!file && (READS_ANEW.test(file) || file.startsWith(own));
    }
  // TypeScript calls itself hundreds of times before it reads something.
  return running.getStore() === "120fps";
}

function record(owner: object, name: string): void {
  const original: (...args: unknown[]) => unknown = Reflect.get(owner, name);
  const recording = function (this: unknown, file: unknown, ...rest: unknown[]) {
    const [options] = rest;
    const isWriting = /^open(Sync)?$/.test(name) && !(!options || options === "r" || typeof options === "function");
    if (!isWriting && (typeof file === "string" || file instanceof URL)) {
      const full = path.resolve(file instanceof URL ? fileURLToPath(file) : file);
      const isDeep = typeof options === "object" && !!options && "recursive" in options && !!options.recursive;
      const asked = /^(read|open)dir/.test(name) ? full + (isDeep ? ALL_BELOW : path.sep) : full;
      if (
        !states?.has(asked) &&
        !full.startsWith(tmpdir()) &&
        (running.getStore() === "config" || !isReadAnew(recording))
      )
        keep(asked);
    }
    return original.call(this, file, ...rest);
  };
  Reflect.set(owner, name, recording);
}

/** Vite writes a config that it has compiled into a file, loads it and removes it. */
export function forgetTemporary(): void {
  for (const [file, state] of states ?? []) if (state !== "none" && stateOf(file) === "none") states?.delete(file);
}

/** What Node.js, a package or 120fps may have read by its name, and what package managers note down about an install. */
const CONFIG = /\.config\.|^[jt]sconfig\b|[-.]lock|^npm-shrinkwrap|^package\.json$|^\..*rc\b|^\.env|^\.pnp\./;
const configs = new Map<string, string>();

function configsIn(folder: string): string {
  const packages = namesIn(path.join(folder, "node_modules"));
  const notes = packages.filter((name) => /^\..*\.(json|ya?ml)$/.test(name)).map((name) => `node_modules/${name}`);
  const names = [...namesIn(folder).filter((name) => CONFIG.test(name)), ...notes];
  const installed = packages.filter((name) => !name.startsWith("."));
  return [...names.map((name) => `${name} ${stateOf(path.join(folder, name))}`), ...installed].join("\n");
}

/** Whether something is different by now from what this process goes on using, in these folders or anywhere else. */
export function isStale(folders: string[]): boolean {
  const changed = folders.filter((folder) => {
    const [known, state] = [configs.get(folder), configsIn(folder)];
    configs.set(folder, state);
    return known !== undefined && known !== state;
  });
  return changed.length > 0 || [...(states ?? [])].some(([file, state]) => stateOf(file) !== state);
}
