import { report } from "./errors.js";
import { fps, type Any } from "./state.js";

/** A fiber of React or a vnode of Preact or Vue, whose fields no package declares. */
export type Fiber = Record<string, Any>;
/** What React showed last. */
export const react: { root?: Fiber } = {};

export const flagsOf = (fiber: Fiber): number => fiber.flags ?? fiber.effectTag;

/** Function, class, forwardRef and simple memo components. */
export function componentOf({ tag, type }: Fiber): Function | undefined {
  const component = [0, 1, 11, 15].includes(tag) && (type?.render ?? type);
  return typeof component === "function" ? component : undefined;
}

export function nameOf(node: Fiber): string {
  if (typeof node.type === "string") return node.type;
  const { displayName, name, __name } = (componentOf(node) ?? node.type ?? {}) as Fiber;
  return String(node.type?.displayName ?? displayName ?? name ?? __name ?? "").replace(/\$\d+$/, "");
}

const typeIds = new Map<Function, number>();
export function typeId(type: Function): number {
  const id = typeIds.get(type) ?? fps.types.push(type) - 1;
  typeIds.set(type, id);
  return id;
}

/** Every fiber after those below it. */
function walk(look: (fiber: Fiber) => void, first = react.root?.current): void {
  for (let fiber = first; fiber; fiber = fiber.sibling) {
    walk(look, fiber.child);
    look(fiber);
  }
}

export function childrenOf(node: Fiber): Fiber[] {
  const inner = node.component?.subTree ?? node.suspense?.activeBranch;
  if (inner) return [inner];
  const children: Fiber[] = Array.isArray(node.children) ? node.children : [];
  for (let child = node.child; child; child = child.sibling) children.push(child);
  return children;
}

/** An error boundary keeps errors to itself; React only tells the console. */
let logged: unknown;
const { error: logError } = console;
console.error = (...args) => {
  logged = args.find((arg) => arg instanceof Error) ?? logged;
  logError(...args);
};
export const reportCaught = () =>
  walk((fiber) => {
    // React 18 moved it, and has these flags since then.
    const didCapture = "subtreeFlags" in fiber ? fiber.flags & 128 : flagsOf(fiber) & 64;
    if (fiber.tag !== 1 || !didCapture) return;
    const kept = Object.values(fiber.memoizedState ?? {}).find((value) => value instanceof Error);
    report(kept ?? logged ?? "an error boundary caught an error");
  });
