import { Worker } from "node:worker_threads";
import { withOwnLimit } from "./progress.js";
import type { Synthesized } from "./props.js";

const ahead = new Map<string, Promise<Synthesized | undefined>>();
const keyOf = (file: string, exportName = "") => `${file}#${exportName}`;

/** Starts to read the props on a thread, since this one is busy for as long with loading the browser driver, Vite and configs. */
export function readAhead(file: string, exportName = ""): void {
  const argv = ["read-props", file, exportName];
  // Nothing reads what it prints: whatever goes wrong there is said by whoever does the work again.
  const thread = new Worker(new URL("bin.js", import.meta.url), { argv, stdout: true, stderr: true });
  const { promise, resolve } = Promise.withResolvers<Synthesized | undefined>();
  thread.once("message", resolve);
  for (const end of ["error", "exit"]) thread.once(end, () => resolve(undefined));
  ahead.set(keyOf(file, exportName), promise);
}

/** Nothing where nobody has started it, or where it failed. */
export const propsAhead = (file: string, exportName?: string) =>
  withOwnLimit(async () => ahead.get(keyOf(file, exportName)));
