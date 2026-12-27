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
  return anyData(name.charAt(0).toLowerCase() + name.slice(1), 0, false);
};
const messageOf = (error: unknown) => String((error as Error)?.message);

/** Runs it again with made-up values for what is missing, one more each time, and keeps them only when it works in the end. */
export function withContexts(contexts: Contexts, run: () => void, optional: unknown[] = []): void {
  const fps: Asking = window.__fps;
  const missing = (fps.missing = new Set());
  try {
    return run();
  } catch (first) {
    if (!fps.fills) throw first;
    const added: unknown[] = [];
    let error = messageOf(first);
    // It grows meanwhile: with one of them the component may come as far as asking for the next.
    for (const key of missing) {
      if (contexts.has(key) || optional.includes(key)) continue;
      const { size } = missing;
      contexts.set(key, made(key));
      try {
        run();
        const names = [...added, key].map(nameOf).join(", ");
        fps.notes.push(`What the context has for ${names} is made up, since nothing sets it here.`);
        return;
      } catch (next) {
        // Without any effect it is one that the component can do without.
        if (messageOf(next) === error && missing.size === size) contexts.delete(key);
        else added.push(key);
        error = messageOf(next);
      }
    }
    for (const key of added) contexts.delete(key);
    if (!added.length) throw first;
    // It fails since the last one was made up: nothing after that changed anything.
    withContexts(contexts, run, [...optional, added.at(-1)]);
  }
}
