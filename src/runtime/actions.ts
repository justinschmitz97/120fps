import { finishAnimations, settle } from "./clock.js";
import { handlersOf, listen, unlisten } from "./listeners.js";
import { labelOf } from "./look.js";
import {
  closestTo,
  elementsIn,
  focused,
  isWithin,
  observeAll,
  outsideOf,
  parentOf,
  partsOf,
  topmostAt,
} from "./shadow.js";
import { fps } from "./state.js";

/** Checks of the form's own code only show in its errors, so what a field is called decides first. */
const HINTS = { mail: "anna@example.com", pass: "Passw0rd!23", "phone|^tel": "2025550100" };
/** Some of these fit any type of field, and long ones or those of one kind of character many patterns. */
const TEXTS = [
  ..."annaexample anna@example.com https://a.co 12 2024-01-15 10:30 2024-01 2024-W03 2024-01-15T10:30".split(" "),
  ...Array.from({ length: 60 }, (_, index) => "1aA".charAt(index % 3).repeat(index / 3 + 1)),
];

const elementAt = (path: number[]) =>
  path.reduce<Element | undefined>((parent, index) => parent && partsOf(parent)[index], document.body);

function announce(field: Element): void {
  for (const event of ["input", "change"]) field.dispatchEvent(new Event(event, { bubbles: true }));
}

function fillIn(field: HTMLInputElement): void {
  const { type, value, min, max, placeholder, validity, name, maxLength } = field;
  const options = [...field.querySelectorAll<HTMLOptionElement>("option:enabled")].map((option) => option.value);
  if (validity.valid && (value || options.length)) return;
  // React overrides the setter of the element itself to notice changes.
  const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value") ?? {};
  const called = `${type} ${name} ${placeholder} ${labelOf(field)}`;
  const hints = Object.entries(HINTS).flatMap(([names, text]) => (RegExp(names, "i").test(called) ? text : []));
  for (const text of options.length ? options : [...hints, ...TEXTS, min, max, placeholder]) {
    set?.call(field, maxLength > 0 ? text.slice(0, maxLength) : text);
    if (field.value && validity.valid) break;
  }
  announce(field);
}

/** A point of what is in view of it, by default the middle. */
function spotOn(element: Element, x = 0.5, y = 0.5) {
  const { left, right, top, bottom } = element.getBoundingClientRect();
  return {
    x: Math.max(left, 0) * (1 - x) + Math.min(right, innerWidth) * x,
    y: Math.max(top, 0) * (1 - y) + Math.min(bottom, innerHeight) * y,
  };
}

interface Target {
  path: number[];
  kind: string;
  key?: string;
  label: string;
  isInside?: boolean;
}

/** Brings the control into view with its form filled in, and says where to click; or why it is no use, or nothing when it is gone. */
export async function aim({ path, kind, key = "", label, isInside }: Target) {
  fps.left = "";
  await finishAnimations();
  if (!path.length) {
    window.scrollTo(0, 0);
    return { x: innerWidth / 2, y: innerHeight / 2 };
  }
  const found = elementAt(path);
  if (!found || labelOf(found).replace(/\S*\d\S*/g, "") !== label) return;
  // An earlier control can leave the whole form waiting for an answer.
  if (closestTo(found, ":disabled,[aria-disabled=true]")) return;
  await fillInAround(found as HTMLInputElement, kind, key);
  const element = elementAt(path) ?? found;
  const { form, formNoValidate } = found as HTMLInputElement;
  const isChecked = /Enter|submit/.test(key) && !form?.noValidate && !formNoValidate;
  const invalid = isChecked && form?.querySelector<HTMLInputElement>(":is(input,select,textarea):invalid");
  if (invalid) return `no made-up value fits "${labelOf(invalid) || invalid.type}", so the form is not sent`;
  element.scrollIntoView({ block: "center", behavior: "instant" });
  return /^(type|press|choose)$/.test(kind) ? focus(element, kind) : freeSpot(element, isInside);
}

async function fillInAround(control: HTMLInputElement, kind: string, key: string): Promise<void> {
  const { form, type } = control;
  const isSent = key === "Enter" || (kind === "click" && type === "submit");
  const own = /Enter|ArrowUp/.test(key) ? [control] : [];
  const inputs = [...own, ...(isSent && form ? form.elements : [])] as HTMLInputElement[];
  for (const box of inputs) if (box.matches("[type=checkbox]:invalid,[type=radio]:invalid")) box.click();
  inputs.filter((one) => one.willValidate && !/file|submit|image|box|radio/.test(one.type)).forEach(fillIn);
  // What was filled in may draw the form anew.
  if (inputs.length) await settle();
}

function focus(element: Element, kind: string) {
  (element as HTMLElement).focus();
  // Of a list or dialog that cannot have the focus itself, something inside has it.
  const [inner] = elementsIn(element, "input,select,textarea,button,a,[tabindex]") as HTMLElement[];
  if (kind === "press" && focused() !== element) inner?.focus();
  return spotOn(element);
}

const topmost = ({ x, y }: ReturnType<typeof spotOn>) => topmostAt(x, y);
/** One listener may serve all that a wide row holds, and do nothing for a click beside it. */
const isWide = (element: Element) =>
  !!element.childElementCount && !element.matches("a,button,label,[role]") && topmost(spotOn(element)) === element;

function freeSpot(element: Element, isInside = false) {
  const spots = [0.5, 0.1, 0.9].flatMap((x) => [0.5, 0.1, 0.9].map((y) => spotOn(element, x, y)));
  if (isInside) spots.unshift(...partsOf(element).map((child) => spotOn(child)));
  const free = spots.filter((spot) => isWithin(topmost(spot), element));
  const inside = (spot: (typeof spots)[0]) => closestTo(topmost(spot), "a,button,input,select,textarea") ?? element;
  const covering = topmost(spotOn(element))?.localName ?? "something";
  return free.find((spot) => inside(spot) === element) ?? free[0] ?? `${covering} covers it`;
}

export function choose(path: number[]): void {
  const element = elementAt(path);
  const options = [...(element?.querySelectorAll<HTMLOptionElement>("option:enabled") ?? [])];
  const next = options[options.findLastIndex(({ selected }) => selected) + 1] ?? options[0];
  if (!element || !next || next.selected) return;
  next.selected = true;
  announce(element);
}

/** Onto the first of its list, the first one onto the last: where it lands, the order is another. */
export function dropPoint(path: number[]) {
  const element = elementAt(path);
  const items = partsOf((element && parentOf(element)) ?? document.body);
  const [first, last] = [items[0], items.at(-1)];
  const other = (element === first ? last : first) ?? document.body;
  const { x, y, width, height } = other.getBoundingClientRect();
  return { x: x + width / 2, y: y + height / 2 + (other === element ? 80 : 0) };
}

const EVENTS = new Map([
  ["hover", /^(mouse|pointer)(enter|over|move)/],
  ["press", /^(key|submit)/],
]);
/** What tells a key from others in the code of a handler. */
const KEY_NAMES: Record<string, RegExp> = {
  Enter: /Enter|\b13\b/,
  Escape: /Esc|\b27\b/,
  ArrowDown: /Arrow|\b40\b/,
  ArrowRight: /Arrow|\b39\b/,
  ArrowUp: /Arrow|\b38\b/,
};
let compare = () => ({ hasChanged: false, isWide: false, codes: [] as string[], unsure: [] as string[] });
/** Whether the action that `watch` was called for had an effect, and the code of what handled it, on its control and around it. */
export const effect = () => compare();

/** From now on it notes what changes, apart from what does so without being asked. */
export async function watch({ kind, path, key = "" }: Omit<Target, "label">): Promise<void> {
  const isKey = kind === "press";
  const handlers = handlersAround(elementAt(path), kind);
  // A full field takes no more letters, so its handler never hears of them.
  let isHeard = kind !== "type";
  const hear = () => void (isHeard = true);
  listen.call(window, "input", hear, true);
  const drawn = new Set<Node>();
  // The ripple of a button lies over it and says nothing. A text that comes back was drawn twice.
  const isRipple = (node: Node) =>
    node instanceof Element && !node.textContent && getComputedStyle(node).pointerEvents === "none";
  const observer = new MutationObserver((records) => {
    for (const { type, target, addedNodes, removedNodes } of records)
      if (type !== "childList" || removedNodes.length || ![...addedNodes].every(isRipple)) drawn.add(target);
  });
  observeAll(observer, document, { childList: true, characterData: true });
  // A click moves the focus by itself, a key only when somebody reads it. The browser scrolls the page for both.
  const stateOf = (element: Element) => {
    const { attributes, value, checked, scrollTop, scrollLeft } = element as HTMLInputElement;
    const moved = element !== document.documentElement && [scrollTop, scrollLeft];
    const hasFocus = isKey && element === focused();
    return `${Array.from(attributes, (one) => one.value)} ${[value, checked, moved, hasFocus]}`;
  };
  const look = () => new Map(elementsIn(document).map((one) => [one, stateOf(one)]));
  const first = look();
  await settle();
  const [before, restless] = [look(), new Set(drawn)];
  compare = () => {
    observer.disconnect();
    unlisten.call(window, "input", hear, true);
    const isEffect = ([one, state]: [Element, string]) =>
      before.has(one) && state !== before.get(one) && first.get(one) === before.get(one);
    // One that asks for other keys may have nothing to do with this one.
    const isFor = (code: string) =>
      !isKey || !/\b(key|code|keyCode|which)\b/.test(code) || !!KEY_NAMES[key]?.test(code);
    const heard = isHeard ? handlers : [];
    const hasChanged = drawn.size > restless.size || [...look()].some(isEffect);
    const control = kind === "click" && elementAt(path);
    return { hasChanged, isWide: !!control && isWide(control), codes: heard.filter(isFor), unsure: heard };
  };
}

function handlersAround(control: Element | undefined, kind: string): string[] {
  const handlers = [];
  for (let at: Element | null | undefined = control; at; at = outsideOf(at)) handlers.push(...handlersOf(at));
  // The button of a library calls what the project gave it.
  let fiber = Object.entries(control ?? {}).find(([name]) => name.startsWith("__reactFiber$"))?.[1];
  for (; fiber; fiber = fiber.return) handlers.push(...handlersOf({ __reactProps$: fiber.memoizedProps }));
  const names = EVENTS.get(kind) ?? /^(click|press|select|change|input|submit|drag|drop|(mouse|pointer)(down|up))/;
  const sends = kind === "press" || (control as HTMLButtonElement | undefined)?.type === "submit";
  const reached = handlers.filter(([name]) => names.test(name) && (sends || name !== "submit"));
  return reached.map(([, handler]) => String(handler));
}
