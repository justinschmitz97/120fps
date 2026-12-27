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
/** A component that fails late would take too long. */
const MAX_RUNS = 24;
const messageOf = (error: unknown) => String((error as Error)?.message);

/** Runs it again with made-up values for what is missing, first one at a time, and keeps those only when it works in the end. */
export function withContexts(contexts: Contexts, run: () => void): void {
  const fps: Asking = window.__fps;
  const missing = (fps.missing ??= new Set());
  try {
    return run();
  } catch (first) {
    if (!fps.fills) throw first;
    let runs = 0;
    /** Undefined when it works with them. */
    const errorWith = (keys: unknown[]) => {
      runs++;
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
    /** Whether it works with one more, or with one more after each that brings another error or another question. */
    const worksAfter = (keys: unknown[], error: string): boolean => {
      const further: [unknown[], string][] = [];
      // The one asked for last is most likely the one.
      for (const key of [...missing].filter((key) => !contexts.has(key) && !keys.includes(key)).reverse()) {
        if (runs >= MAX_RUNS) return false;
        const { size } = missing;
        const next = errorWith([...keys, key]);
        if (next === undefined) return true;
        if (next !== error || missing.size > size) further.push([[...keys, key], next]);
      }
      return further.some(([keys, error]) => worksAfter(keys, error));
    };
    if (!worksAfter([], messageOf(first))) throw first;
  }
}
