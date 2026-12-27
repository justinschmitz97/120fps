import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import * as module from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ancestors, packageOf } from "./files.js";

// Without the recording below.
const { readdirSync, statSync } = fs;

/** What this process has loaded and goes on using, with its state back then. Only one that stays open keeps a record. */
let states: Map<string, string> | undefined;
const loading = new AsyncLocalStorage<boolean>();

/** For configs, which are loaded once: whatever they read or look for on the way counts as loaded, too. */
export const whileLoading = <Result>(work: () => Result): Result => loading.run(true, work);

const namesIn = (folder: string): string[] => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

/** A path that ends with a slash stands for the names in a folder. The time is the one that nobody can set by hand. */
function stateOf(file: string): string {
  if (file.endsWith(path.sep)) return namesIn(file).join("\n");
  try {
    const stat = statSync(file, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return "folder";
    return stat ? `${stat.size} ${stat.ctimeMs}` : "none";
  } catch {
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
  const asked = ["readFile", "readdir", "stat", "lstat", "access"];
  for (const name of [...asked, ...asked.map((name) => `${name}Sync`), "existsSync"]) record(fs, name);
  for (const name of asked) record(fs.promises, name);
  module.syncBuiltinESMExports();
  return true;
}

function record(owner: object, name: string): void {
  const original: (...args: unknown[]) => unknown = Reflect.get(owner, name);
  const recording = function (this: unknown, file: unknown, ...rest: unknown[]) {
    if (loading.getStore() && (typeof file === "string" || file instanceof URL)) {
      const full = path.resolve(file instanceof URL ? fileURLToPath(file) : file);
      keep(name.startsWith("readdir") ? path.join(full, path.sep) : full);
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
