import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Alias, Plugin } from "vite";
import { isMarkup } from "./component-files.js";
import { onlyFor, OWN, pathOf } from "./files.js";
import { STYLES } from "./import-graph.js";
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
export function oldSource(id: string, overlay?: Overlay): string | undefined {
  // As text it is still loaded as a stylesheet.
  const file = id.replace(/\?inline$/, "");
  if (!isMarkup(file) && !/\.([mc]?[jt]sx?|css|s[ac]ss|less|json)$/.test(file)) return;
  return overlay?.read(path.normalize(file))?.toString();
}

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
    configResolved: {
      // Other plugins set the filters of their hooks here.
      order: "post",
      handler({ plugins }) {
        const all = plugins as Plugin[];
        // Copies, since a package may give the same object to the build of the new version.
        for (const [index, one] of all.entries()) all[index] = followed(one, seen, overlay);
      },
    },
    generateBundle() {
      for (const id of this.getModuleIds()) seen.add(path.normalize(pathOf(id)));
    },
  };
  const isMissed = (file: string) => seen.has(file) && !taken.has(file) && typeof given.get(file) === "string";
  return { overlay, plugin, missed: () => given.changed.filter(isMissed) };
}

/** Sheets that others import and that are gone or have another name by now: Vite looks for them on the disk only. */
export function deletedSheets({ changed, read }: Overlay): Alias[] {
  const gone = changed.filter((file) => STYLES.test(file) && !existsSync(file));
  if (!gone.length) return [];
  const customResolver = (id: string, importer?: string) => {
    // A script means another file by the same name.
    if (!importer || !/(\.(css|s[ac]ss|less)|\*)$/.test(importer)) return null;
    const { dir, base } = path.parse(path.resolve(path.dirname(importer), id));
    const names = [base, `_${base}`, `${base}/index`, `${base}/_index`].flatMap((name) =>
      ["", ".scss", ".sass", ".css", ".less"].map((extension) => path.join(dir, name + extension)),
    );
    return names.find((name) => gone.includes(name) && read(name)) ?? null;
  };
  // Vite asks no other alias for what matches here, found or not.
  const names = gone
    .map((file) => path.parse(file))
    .flatMap(({ dir, name }) => [name.replace(/^_/, ""), path.basename(dir)])
    .map((name) => name.replace(/\W/g, "\\$&"));
  const find = new RegExp(`^(?![@~])(?!\\w+:)([^?]*/)?_?(${names.join("|")})(\\.\\w+)?$`);
  return [{ find, replacement: "$&", customResolver }];
}

type Hook = (this: object | undefined, ...args: unknown[]) => unknown;

function followed(plugin: Plugin, seen: Set<string>, overlay: Overlay): Plugin {
  // The bundler knows its own ones by their class.
  const copy: Record<string, unknown> = Object.assign(Object.create(Object.getPrototypeOf(plugin)), plugin);
  for (const name of ["load", "transform"]) {
    const hook = copy[name] as Hook | { handler: Hook } | undefined;
    if (typeof hook === "function") copy[name] = follow(hook, seen, overlay);
    else if (hook) copy[name] = { ...hook, handler: follow(hook.handler, seen, overlay) };
  }
  return copy as unknown as Plugin;
}

const follow = (hook: Hook, seen: Set<string>, overlay: Overlay): Hook =>
  function (...args) {
    // Another plugin may call it without one.
    const context =
      this &&
      new Proxy(this, {
        get(target, name) {
          const value: unknown = Reflect.get(target, name, target);
          if (typeof value !== "function") return value;
          if (name !== "addWatchFile") return value.bind(target);
          return (file: string) => (seen.add(path.normalize(file)), value.call(target, file));
        },
      });
    return asOf(overlay, () => hook.apply(context, args));
  };
