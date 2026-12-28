import { Worker } from "node:worker_threads";
import { withOwnLimit } from "./progress.js";
import type { propsForBoth } from "./props.js";

type Props = ReturnType<typeof propsForBoth> | undefined;

const ahead = new Map<string, Promise<Props>>();
const keyOf = (file: string, exportName = "") => `${file}#${exportName}`;

/** Reads the types on a thread: loading the browser driver keeps this one busy for as long. `ref`: what to compare with. */
export function readAhead(file: string, ref = "", exportName = ""): void {
  const argv = ["read-props", file, ref, exportName];
  // Where it fails, the work is done again here, which then says why.
  const thread = new Worker(new URL("bin.js", import.meta.url), { argv, stdout: true, stderr: true });
  const { promise, resolve } = Promise.withResolvers<Props>();
  thread.once("message", resolve);
  for (const end of ["error", "exit"]) thread.once(end, () => resolve(undefined));
  ahead.set(keyOf(file, exportName), promise);
}

/** Nothing for a file that nobody has started with. */
export const propsAhead = (file: string, exportName?: string) =>
  withOwnLimit(async () => ahead.get(keyOf(file, exportName)));
