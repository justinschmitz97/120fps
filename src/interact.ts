import path from "node:path";
import { withLimit, type Stage } from "./browser.js";
import { locateCode } from "./locate.js";
import type { Report } from "./types.js";

export interface Interaction {
  /** `click "Sort"`; unique within a component. */
  name: string;
  kind: "click" | "type" | "press" | "scroll" | "drag";
  /** Child indexes from <body>, which survive a remount because the tree is rebuilt the same way. */
  path: number[];
  /** What is pressed, or the direction to scroll. */
  key?: string;
  /** What is typed before the key, without being measured. */
  text?: string;
  /** The control's own text, to notice when another one is in its place. */
  label: string;
  /** What has to be clicked first for this element to exist. */
  after?: Interaction;
}

/** What each type of field accepts. */
const VALUES: Record<string, string> = {
  email: "anna@example.com",
  url: "https://example.com",
  tel: "2025550100",
  number: "12",
  date: "2024-01-15",
  time: "10:30",
  month: "2024-01",
  week: "2024-W03",
  "datetime-local": "2024-01-15T10:30",
};

const ORDER = [/^click submit/, /^type/, /^click/, /^press Arrow/, /^drag/, /^press/, /^scroll/];
const NEVER: Record<string, string> = {
  upload: "no file is picked",
  hover: "hovering is not measured",
  drop: "only a drop target, so it is not dragged itself",
};

/** Runs in the page, so it must not close over anything. */
async function findControls(NEVER: Record<string, string>) {
  const { finishAnimations, handlersOf, labelOf } = window.__fps;
  // Nobody clicks into a dialog that is still fading in.
  await finishAnimations();
  const POINTER = /^(click|(pointer|mouse)(down|up)|touchstart)$/;
  const handlerOf = (target: EventTarget, names: RegExp) => handlersOf(target).find(([name]) => names.test(name))?.[1];
  /** Where nobody listens, a click would only measure the browser. */
  const reactsToClick = (element: Element | null): boolean =>
    !!element && (!!handlerOf(element, POINTER) || reactsToClick(element.parentElement));
  /** Leaves out which row of a list it is, so that the same control in every row has the same place. */
  const placeOf = (element: Element, isRow = false): string => {
    if (element === document.body) return "";
    const siblings = [...element.parentElement!.children].filter(({ tagName }) => tagName === element.tagName);
    const looksLike = ({ className, childElementCount }: Element) =>
      className === element.className && childElementCount === element.childElementCount;
    const isList = siblings.length > 8 || (isRow && siblings.length > 2 && siblings.every(looksLike));
    return `${placeOf(element.parentElement!, true)}>${element.tagName}${isList ? "" : siblings.indexOf(element)}`;
  };
  const pathOf = (element: Element): number[] =>
    element === document.body
      ? []
      : [...pathOf(element.parentElement!), [...element.parentElement!.children].indexOf(element)];
  const isVisible = (element: Element) => {
    const { width, height } = element.getBoundingClientRect();
    return width > 1 && height > 1 && element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  };
  const DRAGGED =
    "[draggable=true],[aria-roledescription*=drag],[aria-roledescription*=sortable],[data-rfd-drag-handle-draggable-id]";
  const scrollsOn = (element: Element): string[] => {
    const { overflowX, overflowY } = getComputedStyle(element);
    if (/auto|scroll/.test(overflowY) && element.scrollHeight > element.clientHeight + 1) return ["scroll y"];
    const isWide = /auto|scroll/.test(overflowX) && element.scrollWidth > element.clientWidth + 1;
    return isWide && handlerOf(element, /^scroll/) ? ["scroll x"] : [];
  };
  const FIELDS = "input,textarea,select,[contenteditable=true],[contenteditable='']";
  /** `click`, `type a`, `press Enter`, `scroll x`, `drag`; what is in `NEVER` only gets listed. */
  const actionsOn = (element: Element): string[] => {
    const role = element.getAttribute("role") ?? "";
    const hasKeys = !!handlerOf(element, /^key/);
    const { type = "", form, readOnly } = element as HTMLInputElement;
    const submits = !!form && !!handlerOf(form, /^(submit|action)$/);
    const arrow = { combobox: "ArrowDown", tab: "ArrowRight", menuitem: "ArrowDown" }[role];
    const arrows = arrow && hasKeys ? [`press ${arrow}`] : [];
    if (element.matches(FIELDS)) {
      if (type === "file") return ["upload"];
      if (/hidden|color/.test(type) || readOnly) return [];
      if (type === "range") return ["press ArrowRight"];
      // Typed part by part a date only counts at the end, so it starts out complete.
      if (/date|time|month|week/.test(type)) return ["press ArrowUp"];
      if (type.startsWith("select")) return ["press ArrowDown"];
      if (!/checkbox|radio|button|submit|reset|image/.test(type))
        return [
          `type ${/number|tel/.test(type) ? 1 : "a"}`,
          ...arrows,
          ...(role === "combobox" && reactsToClick(element) ? ["click"] : []),
          ...(hasKeys || (submits && type !== "textarea") ? ["press Enter"] : []),
          ...(hasKeys ? ["press Escape"] : []),
        ];
    }
    if (role === "slider") return ["press ArrowRight"];
    if (/dialog$/.test(role)) return ["press Escape"];
    if (/^(listbox|menu|tablist)$/.test(role))
      return [
        ...(hasKeys ? [`press ${role === "tablist" ? "ArrowRight" : "ArrowDown"}`, "press Escape"] : []),
        ...scrollsOn(element),
      ];
    const isControl =
      element.matches("button,a[href],input") ||
      /^(button|tab|menuitem.*|option|checkbox|switch|radio|combobox|link|treeitem|gridcell)$/.test(role);
    const isSubmit = submits && type === "submit";
    const click = [isSubmit ? "click submit" : "click", ...arrows, ...scrollsOn(element)];
    if (isSubmit || (isControl && reactsToClick(element))) return click;
    if (element.matches("summary,input[type=checkbox],input[type=radio]")) return click;
    // What lies around a dialog only watches for clicks next to it, and a label passes them on.
    if (!element.matches("[role=presentation],[tabindex='-1'],form,label") && handlerOf(element, POINTER)) return click;
    const scrolls = scrollsOn(element);
    if (scrolls.length) return scrolls;
    return handlerOf(element, /^(mouse|pointer)(enter|over|move)/) ? ["hover"] : [];
  };
  type Found = { action: string; label: string; tag: string; code: string; path: number[] };
  const found: (Found & { reason?: string; count: number })[] = [];
  /** Alike ones that are left out are listed once, with their number. */
  const left = new Map<string, { count: number }>();
  const seen = new Set<string>();
  for (const element of document.body.querySelectorAll("*")) {
    if (found.length > 200) break;
    if (element.closest("[aria-hidden=true],[inert]")) continue;
    // Behind a styled checkbox is often a hidden one, and the label is what gets clicked.
    const control = element instanceof HTMLLabelElement ? element.control : null;
    const target = control?.matches("[type=checkbox],[type=radio]") && !isVisible(control) ? control : element;
    const isDisabled = !!target.closest(":disabled,[aria-disabled=true]");
    const drags = element.matches(DRAGGED) ? ["drag"] : handlerOf(element, /^dragover$/) ? ["drop"] : [];
    const actions = isDisabled ? [] : [...drags, ...actionsOn(target)];
    const isNative = target.matches("button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button]");
    if ((!actions.length && !isNative) || !isVisible(element)) continue;
    const role = element.getAttribute("role");
    const tag = `<${role && !element.matches("input") ? role : element.tagName.toLowerCase()}>`;
    const label = labelOf(element);
    for (const action of actions.length ? actions : [target.matches(FIELDS) ? "type" : "click"]) {
      // Fields that look alike are still different ones when they are not called the same.
      const isField = target.matches(FIELDS) && !action.startsWith("click");
      const id = `${placeOf(element)} ${isField ? label : ""} ${action}`;
      const repeated = seen.has(id) ? "the same control in another row of a list" : undefined;
      const reason = actions.length ? (NEVER[action] ?? repeated) : isDisabled ? "disabled" : "nothing listens to it";
      const key = `${action} ${label || tag} ${reason}`;
      const alike = left.get(key);
      if (alike) {
        alike.count++;
        continue;
      }
      const handler = handlerOf(target, action.startsWith("click") ? POINTER : /^(input|change|key|scroll|drag)/);
      const entry = { action, label, tag, code: String(handler ?? ""), path: pathOf(element), reason, count: 1 };
      found.push(entry);
      if (reason) left.set(key, entry);
      else seen.add(id);
    }
  }
  const { scrollHeight, clientHeight } = document.documentElement;
  const globals = [window, document].flatMap((target) => handlersOf(target));
  if (scrollHeight > clientHeight && globals.some(([name]) => name === "scroll"))
    found.push({ action: "scroll y", label: "", tag: "the page", code: "", path: [], count: 1 });
  const shortcuts = globals.flatMap(([name, handler]) => (name.startsWith("key") ? [String(handler)] : []));
  return { found, shortcuts };
}

/** The controls a user can reach right now, the main one first, and those that are left out. */
export async function discover(stage: Stage): Promise<{ controls: Interaction[]; untried: Report["untried"] }> {
  const { found, shortcuts } = await stage.run(findControls, NEVER);
  // Of many buttons the first ones, so that keys and scrolling get their turn.
  const lateClicks = found.filter(({ action, reason }) => action === "click" && !reason).slice(5);
  const rankOf = (control: (typeof found)[number]) =>
    lateClicks.includes(control) ? ORDER.length : ORDER.findIndex((pattern) => pattern.test(control.action));
  const timesUsed = new Map<string, number>();
  const controls: Interaction[] = [];
  const untried: Report["untried"] = [];
  for (const { action, label, tag, code, path: place, reason, count } of found.sort((a, b) => rankOf(a) - rankOf(b))) {
    const [kind, key] = action.split(" ") as [Interaction["kind"], string?];
    // The text of whatever scrolls says nothing about it.
    const text = kind !== "scroll" && (label.length > 40 ? `${label.slice(0, 39)}…` : label);
    const at = !text && code ? locateCode(stage, code) : undefined;
    const which = text ? `"${text}"` : `${tag}${at ? ` (${path.basename(at.file)}:${at.line})` : ""}`;
    const name = `${kind} ${kind === "press" ? `${key} in ` : ""}${which}`;
    if (reason) {
      untried.push({ control: name, reason: count > 1 ? `${reason} (${count} alike)` : reason });
      continue;
    }
    const used = (timesUsed.get(name) ?? 0) + 1;
    timesUsed.set(name, used);
    controls.push({ kind, key, label, path: place, name: used > 1 ? `${name} (${used})` : name });
  }
  // Those of a library are no shortcuts: it notices how the user moves the focus.
  if (shortcuts.some((code) => locateCode(stage, code)))
    untried.push({ control: "keyboard shortcuts", reason: "which keys they use is not known" });
  if (found.length > 200) untried.push({ control: "all further controls", reason: "only the first 200 are looked at" });
  return { controls, untried };
}

/** Runs in the page: all that can be seen of it. A click moves the focus by itself, a key only when somebody reads it. */
function lookAt(isKey: boolean): string {
  const states = [...document.querySelectorAll("*")].map((element) => {
    const { value, checked, scrollTop, scrollLeft } = element as HTMLInputElement;
    return `${value} ${checked} ${scrollTop} ${scrollLeft} ${isKey && element === document.activeElement}`;
  });
  // A handler that only throws has an effect as well.
  return `${document.documentElement.outerHTML} ${states} ${window.__fps.errors.length}`;
}

export async function watch(stage: Stage, { kind }: Interaction): Promise<() => Promise<boolean>> {
  const before = await stage.run(lookAt, kind === "press");
  return async () => (await stage.run(lookAt, kind === "press")) !== before;
}

/** Onto the first of its list, the first one onto the last: where it lands, the order is another. */
function dropPoint(path: number[]) {
  const element = path.reduce<Element>((parent, index) => parent.children[index]!, document.body);
  const { firstElementChild: first, lastElementChild: last } = element.parentElement!;
  const other = element === first ? last! : first!;
  const { x, y, width, height } = other.getBoundingClientRect();
  return { x: x + width / 2, y: y + height / 2 + (other === element ? 80 : 0) };
}

/** Brings the page to where the interaction can happen. Returns false when its control is not there. */
export async function prepare(stage: Stage, interaction: Interaction): Promise<boolean | "covered"> {
  if (interaction.after) {
    if ((await prepare(stage, interaction.after)) !== true) return false;
    await perform(stage, interaction.after);
  }
  const point = await stage.run(
    async ({ path, kind, key, label, VALUES }) => {
      await window.__fps.finishAnimations();
      if (!path.length) {
        window.scrollTo(0, 0);
        return { x: innerWidth / 2, y: innerHeight / 2 };
      }
      const element = path.reduce<Element | undefined>((parent, index) => parent?.children[index], document.body);
      if (!element || window.__fps.labelOf(element) !== label) return;
      element.scrollIntoView({ block: "center", behavior: "instant" });
      const { form, type } = element as HTMLInputElement;
      const isSent = key === "Enter" || (kind === "click" && type === "submit");
      const own = /Enter|ArrowUp/.test(key ?? "") ? [element] : [];
      for (const field of [...own, ...(isSent && form ? form.elements : [])]) {
        const isText = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement;
        if (!isText || field.value || /file|hidden/.test(field.type)) continue;
        // React overrides the setter of the element itself to notice changes.
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!;
        setter.call(field, VALUES[field.type] ?? "anna");
        for (const event of ["input", "change"]) field.dispatchEvent(new Event(event, { bubbles: true }));
      }
      const { left, right, top, bottom } = element.getBoundingClientRect();
      const spots = [0.5, 0.1, 0.9].flatMap((x) =>
        [0.5, 0.1, 0.9].map((y) => ({
          x: Math.max(left, 0) * (1 - x) + Math.min(right, innerWidth) * x,
          y: Math.max(top, 0) * (1 - y) + Math.min(bottom, innerHeight) * y,
        })),
      );
      if (kind === "type" || kind === "press") {
        (element as HTMLElement).focus();
        return spots[0];
      }
      const inner = (x: number, y: number) =>
        document.elementFromPoint(x, y)?.closest("button,a,input,select,textarea");
      const free = spots.filter(({ x, y }) => element.contains(document.elementFromPoint(x, y)));
      return free.find(({ x, y }) => [element, null, undefined].includes(inner(x, y))) ?? free[0] ?? "covered";
    },
    { ...interaction, after: undefined, VALUES },
  );
  if (!point || point === "covered") return point ?? false;
  await withLimit(stage.page.mouse.move(point.x, point.y), interaction.name);
  if (interaction.text) await withLimit(stage.page.keyboard.type(interaction.text), interaction.name);
  await stage.run(() => window.__fps.settle());
  return true;
}

/** Some fields only react from the third letter on. */
export const withMoreText = (interaction: Interaction): Interaction => ({
  ...interaction,
  ...(interaction.key === "a" ? { key: "n", text: "an" } : { key: "3", text: "12" }),
});

export async function perform(stage: Stage, interaction: Interaction): Promise<void> {
  const { mouse, keyboard } = stage.page;
  const { kind, key = "" } = interaction;
  const act = async () => {
    if (kind === "scroll") return key === "x" ? mouse.wheel(400, 0) : mouse.wheel(0, 400);
    if (kind === "press" || kind === "type") return keyboard.press(key);
    const drop = kind === "drag" && (await stage.run(dropPoint, interaction.path));
    await mouse.down();
    // In steps, since a drag only starts once the pointer has moved a little.
    if (drop) await mouse.move(drop.x, drop.y, { steps: 5 });
    await mouse.up();
  };
  await withLimit(act(), interaction.name);
  await stage.run(() => window.__fps.settle());
}
