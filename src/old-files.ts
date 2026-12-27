import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import type { Plugin } from "vite";
import { isMarkup } from "./component-files.js";
import { onlyFor, OWN, pathOf } from "./files.js";
import type { Overlay } from "./types.js";

const reading = new AsyncLocalStorage<Overlay["read"]>();

/** What this work reads, through whichever tool, is as it was in the old version. Both versions may build at the same time. */
export const asOf = <Result>({ read }: Overlay, work: () => Result): Result => reading.run(read, work);

/** What a read function of `node:fs` answers there; nothing where it has to ask the disk. */
export function oldAnswer(name: string, file: string, [options, ...rest]: unknown[]): { answer: unknown } | undefined {
  const old = reading.getStore()?.(file);
  if (!old) return;
  const { encoding } = typeof options === "string" ? { encoding: options } : Object(options);
  const content = encoding ? old.toString(encoding) : Buffer.from(old);
  if (name.endsWith("Sync")) return { answer: content };
  const callback = [options, ...rest].find((one) => typeof one === "function");
  return { answer: callback ? void queueMicrotask(() => callback(null, content)) : Promise.resolve(content) };
}

/** Modules that the bundler itself would read, past `node:fs`. */
export const oldSource = (id: string, overlay?: Overlay) =>
  isMarkup(id) || /\.([mc]?[jt]sx?|css|s[ac]ss|less|json)$/.test(id)
    ? overlay?.read(path.normalize(id))?.toString()
    : undefined;

/** For the bundle of a worker, which has no other plugin of ours. */
export const oldWorkerFiles = (overlay: Overlay): Plugin => ({
  name: "120fps:old-worker-files",
  enforce: "pre",
  load: onlyFor({ id: OWN }, (id: string) => oldSource(id, overlay)),
});

/** Follows which files go into the old build, to find those that came from the disk after all. */
export function followFiles(given: Overlay) {
  const seen = new Set<string>();
  const taken = new Set<string>();
  const read: Overlay["read"] = (file) => {
    const content = given.read(file);
    if (content) taken.add(file);
    return content;
  };
  const overlay = { ...given, read };
  const plugin: Plugin = {
    name: "120fps:followed-files",
    configResolved({ plugins }) {
      for (const one of plugins)
        for (const name of ["load", "transform"] as const) {
          const hook = one[name] as unknown;
          const owner = typeof hook === "function" ? one : hook;
          const key = typeof hook === "function" ? name : "handler";
          if (owner) follow(owner, key, seen, overlay);
        }
    },
    generateBundle() {
      for (const id of this.getModuleIds()) seen.add(path.normalize(pathOf(id)));
    },
  };
  const isMissed = (file: string) => seen.has(file) && !taken.has(file) && typeof given.get(file) === "string";
  return { overlay, plugin, missed: () => given.changed.filter(isMissed) };
}

type Hook = (this: object, ...args: unknown[]) => unknown;

function follow(owner: object, key: string, seen: Set<string>, overlay: Overlay): void {
  const original: Hook = Reflect.get(owner, key);
  const followed: Hook = function (...args) {
    const context = new Proxy(this, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name, target);
        if (typeof value !== "function") return value;
        if (name !== "addWatchFile") return value.bind(target);
        return (file: string) => (seen.add(path.normalize(file)), value.call(target, file));
      },
    });
    return asOf(overlay, () => original.apply(context, args));
  };
  Reflect.set(owner, key, followed);
}
