import type { State } from "./state.js";
import { anyData } from "./values.js";

type Contexts = Map<unknown, unknown>;
export type Asking = State & {
  /** The keys that code asked for and nothing had set, the latest one last. */
  missing?: Set<unknown>;
  /** Whether what they lack may be made up. */
  fills?: boolean;
};

const nameOf = (key: unknown) => String((key as symbol)?.description ?? (typeof key === "string" ? key : "context"));
const made = (key: unknown) => {
  const name = nameOf(key).replace(/.*\W(?=\w)/, "");
  return anyData(name.replace(/^./, (letter) => letter.toLowerCase()));
};
const messageOf = (error: unknown) => String((error as Error)?.message);

/** Runs it again with made-up values for what is missing, first one at a time, and keeps those only when it works in the end. */
export function withContexts(contexts: Contexts, run: () => void): void {
  const fps: Asking = window.__fps;
  const missing = (fps.missing ??= new Set());
  try {
    return run();
  } catch (first) {
    if (!fps.fills) throw first;
    const errorWith = (keys: unknown[]) => {
      for (const key of keys) contexts.set(key, made(key));
      try {
        run();
        const names = keys.map(nameOf).join(", ");
        fps.notes.push(`What the context has for ${names} is made up, since nothing sets it here.`);
        return;
      } catch (error) {
        for (const key of keys) contexts.delete(key);
        return messageOf(error);
      }
    };
    // The one asked for last is most likely the one.
    const asked = () =>
      [...missing]
        .filter((key) => !contexts.has(key))
        .slice(-12)
        .reverse();
    const useless = new Set<unknown>();
    for (const key of asked()) {
      const error = errorWith([key]);
      if (error === undefined) return;
      if (error === messageOf(first)) useless.add(key);
    }
    // One of them may be asked for only once another one is there.
    const helping = asked().filter((key) => !useless.has(key));
    if (helping.length < 2 || errorWith(helping) !== undefined) throw first;
  }
}
