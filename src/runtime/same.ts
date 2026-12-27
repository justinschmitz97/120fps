import type { Any } from "./state.js";

const typeIds = new Map<Function, number>();
export function typeId(type: Function): number {
  const id = typeIds.get(type) ?? window.__fps.types.push(type) - 1;
  typeIds.set(type, id);
  return id;
}

/** Functions with the same source count as the same: what they closed over shows in what they render, see `showsOther` in commits.ts. */
export function looksSame(a: Any, b: Any, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || !a || !b) return false;
  if (typeof a === "function") return String(a) === String(b);
  if (typeof a !== "object" || depth > 4 || a.constructor !== b.constructor) return false;
  if (a instanceof Node) return false;
  if (a.$$typeof) return a.type === b.type && a.key === b.key && looksSame(a.props, b.props, depth + 1);
  if (a instanceof Date) return +a === +b;
  if (a instanceof Map || a instanceof Set) return a.size === b.size && looksSame([...a], [...(b as typeof a)], depth);
  const keys = Object.keys(a);
  if (keys.length > 200 || keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => looksSame(a[key], b[key], depth + 1));
}
