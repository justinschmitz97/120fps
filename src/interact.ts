import path from "node:path";
import { withLimit, type Stage } from "./browser.js";
import { locateCode } from "./locate.js";
import type { Report } from "./types.js";

export interface Interaction {
  /** `click "Sort"`; unique within a component. */
  name: string;
  kind: "click" | "type" | "press" | "choose" | "scroll" | "drag" | "hover";
  /** Child indexes from <body>, which survive a remount because the tree is rebuilt the same way. */
  path: number[];
  /** What is pressed, or the direction to scroll. */
  key?: string;
  /** What is typed before the key, without being measured. */
  text?: string;
  /** The control's own text without what a counter or a random id changes, to notice when another one is in its place. */
  label: string;
  /** Its action, the code behind it and the tags around it: the same for all days of a calendar and most fields of a form. */
  look: string;
  /** In a list, and where the pointer only passes, the text is what it holds, not which control it is. */
  isInRow: boolean;
  /** The same control in the next row, for when the first row is the one already chosen. */
  other?: Pick<Interaction, "name" | "path" | "label">;
  /** What has to be clicked first for this element to exist. */
  after?: Interaction;
}

/** Checks of the form's own code only show in its errors, so what a field is called decides first. */
const HINTS = { mail: "anna@example.com", pass: "Passw0rd!23", "phone|^tel": "2025550100" };
/** Some of these fit any type of field, and long ones or those of one kind of character many patterns. */
const TEXTS = [
  ..."annaexample anna@example.com https://a.co 12 2024-01-15 10:30 2024-01 2024-W03 2024-01-15T10:30".split(" "),
  ...Array.from({ length: 60 }, (_, index) => "1aA"[index % 3]!.repeat(index / 3 + 1)),
];

/** What opens a popup draws more than the rest. */
const ORDER = "click opens|click submit|type|click|choose|press Arrow|drag|press|scroll|late|hover".split("|");
const GESTURE = "only left clicks, keys, hovers, drags and scrolling are tried";
const GESTURES = "dblclick doubleclick contextmenu wheel touchstart touchmove touchend".split(" ");
const NEVER: Record<string, string> = {
  upload: "no file is picked",
  drop: "only a drop target, so it is not dragged itself",
  ...Object.fromEntries(GESTURES.map((name) => [name, GESTURE])),
};

/** Runs in the page, so it must not close over anything. */
async function findControls(NEVER: Record<string, string>) {
  const { finishAnimations, handlersOf, labelOf } = window.__fps;
  // Nobody clicks into a dialog that is still fading in.
  await finishAnimations();
  const POINTER = /^(click|(pointer|mouse)(down|up)|touchstart)$/;
  const HOVER = /^(mouse|pointer)(enter|over|move)/;
  const handlerOf = (target: EventTarget, names: RegExp) => handlersOf(target).find(([name]) => names.test(name))?.[1];
  /** Where nobody listens, a click would only measure the browser. */
  const reactsToClick = (element: Element | null): boolean =>
    !!element && (!!handlerOf(element, POINTER) || reactsToClick(element.parentElement));
  const all = document.querySelectorAll("*");
  const tagOf = ({ tagName }: Element) => tagName;
  /** The children of each element by tag, once, since thousands of rows ask for the same ones. */
  const children = new Map(Array.from(all, (parent) => [parent, Map.groupBy(parent.children, tagOf)] as const));
  /** Leaves out which row of a list it is, so that the same control in every row has the same place. */
  const placeOf = (element: Element, isRow = false): string => {
    if (element === document.body) return "";
    const siblings = children.get(element.parentElement!)!.get(element.tagName)!;
    const looksLike = ({ className, childElementCount }: Element) =>
      className === element.className && childElementCount === element.childElementCount;
    const isList = siblings.length > 8 || (isRow && siblings.length > 2 && siblings.every(looksLike));
    return `${placeOf(element.parentElement!, true)}>${element.tagName}${isList ? "*" : siblings.indexOf(element)}`;
  };
  const pathOf = (element: Element): number[] =>
    element === document.body
      ? []
      : [...pathOf(element.parentElement!), [...element.parentElement!.children].indexOf(element)];
  const isVisible = (element: Element) => {
    const { width, height } = element.getBoundingClientRect();
    // Editors draw their text themselves and keep a field for the keys that nobody sees.
    const hasSize = (width > 1 && height > 1) || element.matches("[role=textbox]");
    return hasSize && element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  };
  const DRAGGED =
    "[draggable=true],[aria-roledescription*=drag],[aria-roledescription*=sortable],[data-rfd-drag-handle-draggable-id]";
  const scrollsOn = (element: Element): string[] => {
    const { overflowX, overflowY } = getComputedStyle(element);
    if (/auto|scroll/.test(overflowY) && element.scrollHeight > element.clientHeight + 1) return ["scroll y"];
    const isWide = /auto|scroll/.test(overflowX) && element.scrollWidth > element.clientWidth + 1;
    return isWide && handlerOf(element, /^scroll/) ? ["scroll x"] : [];
  };
  const FIELDS = "input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]";
  /** SortableJS makes an item draggable only while it is pressed. */
  const isSortable = ({ parentElement }: Element) => Object.keys(parentElement!).some((key) => /^Sortable\d/.test(key));
  /** `click`, `type a`, `press Enter`, `scroll x`, `drag`; what is in `NEVER` only gets listed. */
  const actionsOn = (element: Element): string[] => {
    const role = element.getAttribute("role") ?? "";
    const hasKeys = !!handlerOf(element, /^key/);
    const { type = "", form, readOnly, inputMode } = element as HTMLInputElement;
    const submits = !!form && !!handlerOf(form, /^(submit|action)$/);
    const arrow = /^tab/.test(role) ? "ArrowRight" : "ArrowDown";
    const hasArrows = hasKeys && /^(tab|tablist|combobox|menuitem|listbox|menu)$/.test(role);
    const arrows = hasArrows ? [`press ${arrow}`] : [];
    const escape = hasKeys ? ["press Escape"] : [];
    if (element.matches(FIELDS)) {
      if (type === "file") return ["upload"];
      if (/hidden|color/.test(type) || readOnly) return [];
      if (type === "range") return ["press ArrowRight"];
      // Typed part by part a date only counts at the end, so it starts out complete.
      if (/date|time|month|week/.test(type)) return ["press ArrowUp"];
      if (type.startsWith("select")) return ["choose"];
      if (!/checkbox|radio|button|submit|reset|image/.test(type))
        return [
          `type ${/number|tel|numeric|decimal/.test(type + inputMode) ? 1 : "a"}`,
          ...arrows,
          ...(role === "combobox" && reactsToClick(element) ? ["click"] : []),
          ...(hasKeys || (submits && type !== "textarea") ? ["press Enter"] : []),
          ...escape,
        ];
    }
    if (role === "slider") return ["press ArrowRight"];
    if (/dialog$/.test(role)) return ["press Escape"];
    if (/^(listbox|menu|tablist)$/.test(role)) return [...arrows, ...escape, ...scrollsOn(element)];
    const isControl =
      element.matches("button,a[href],input") ||
      /^(button|tab|menuitem.*|option|checkbox|switch|radio|combobox|link|treeitem|gridcell)$/.test(role);
    const isSubmit = submits && type === "submit";
    const opens = role === "combobox" || element.matches("[aria-haspopup]:not([aria-haspopup=false])");
    const click = [isSubmit ? "click submit" : opens ? "click opens" : "click", ...arrows, ...scrollsOn(element)];
    if (isSubmit || (isControl && reactsToClick(element))) return click;
    if (element.matches("summary,input[type=checkbox],input[type=radio]")) return click;
    // What lies around a dialog only watches for clicks next to it, and a label passes them on.
    if (!element.matches("[role=presentation],[tabindex='-1'],form,label") && handlerOf(element, POINTER)) return click;
    return scrollsOn(element);
  };
  type Found = { path: number[] } & Record<"id" | "action" | "label" | "look" | "tag" | "code" | "place", string>;
  /** By place and action, so that the rows of a list count once. */
  const found = new Map<string, Found & { reason?: string; count: number }>();
  for (const element of document.body.querySelectorAll("*")) {
    if (element.closest("[aria-hidden=true],[inert]")) continue;
    // Behind a styled checkbox is often a hidden one, and the label is what gets clicked.
    const control = element instanceof HTMLLabelElement ? element.control : null;
    const target = control?.matches("[type=checkbox],[type=radio]") && !isVisible(control) ? control : element;
    const isDisabled = !!target.closest(":disabled,[aria-disabled=true]");
    const isDragged = element.matches(DRAGGED) || isSortable(element);
    const drags = isDragged ? ["drag"] : handlerOf(element, /^dragover$/) ? ["drop"] : [];
    const gestures = handlersOf(element).flatMap(([name]) => (NEVER[name] && name !== "drop" ? [name] : []));
    const extras = [...(handlerOf(element, HOVER) ? ["hover"] : []), ...gestures];
    const actions = isDisabled ? [] : [...drags, ...actionsOn(target), ...extras];
    const isNative = target.matches("button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button]");
    if ((!actions.length && !isNative) || !isVisible(element)) continue;
    const role = element.getAttribute("role");
    const tag = `<${role && !element.matches("input") ? role : element.tagName.toLowerCase()}>`;
    const place = placeOf(element);
    for (const action of actions.length ? actions : [target.matches(FIELDS) ? "type" : "click"]) {
      // Fields that look alike are still different ones when they are not called the same.
      const isField = target.matches(FIELDS) && !action.startsWith("click");
      const unusable = actions.length ? NEVER[action] : isDisabled ? "disabled" : "nothing listens to it";
      const { type } = target as HTMLInputElement;
      const events = action.startsWith("click") ? POINTER : /^(input|change|key|scroll|drag)/;
      const handler = handlerOf(target, NEVER[action] ? RegExp(`^${action}$`) : events);
      const code = String((action === "hover" ? handlerOf(element, HOVER) : handler) ?? "");
      // Asked for of each of thousands of rows, `labels` would slow the page down for good.
      const id = `${place} ${type} ${isField ? labelOf(element) : ""} ${action} ${unusable} ${code}`;
      const isRepeated = !unusable && found.has(id);
      const key = isRepeated ? `${id} again` : id;
      const alike = found.get(key);
      if (alike) alike.count++;
      else {
        const reason = isRepeated ? "the same in another row" : unusable;
        const label = labelOf(element);
        const look = `${action} ${code} ${tag} ${type} ${place.replace(/[\d*]/g, "")}`;
        found.set(key, { id, action, label, tag, code, look, path: pathOf(element), place, reason, count: 1 });
      }
    }
  }
  const { scrollHeight, clientHeight } = document.documentElement;
  const globals = [window, document].flatMap((target) => handlersOf(target));
  const page = { action: "scroll y", look: "scroll y", tag: "the page" };
  if (scrollHeight > clientHeight && globals.some(([name]) => name === "scroll"))
    found.set("", { ...page, id: "", label: "", code: "", path: [], place: "", count: 1 });
  const shortcuts = globals.flatMap(([name, handler]) => (name.startsWith("key") ? [String(handler)] : []));
  return { found: [...found.values()], shortcuts };
}

/** The main one first. What looks like an earlier one comes late, and so do all but 5 buttons and the last, often the main one: others get their turn. */
export function inOrder<T extends { look: string }>(controls: T[]): T[] {
  const rankOf = (look: string) => ORDER.findIndex((start) => look.startsWith(start));
  const seen = new Set<string>();
  let buttons = 0;
  const sorted = controls.toSorted((a, b) => rankOf(a.look) - rankOf(b.look));
  const last = sorted.findLast(({ look }) => rankOf(look) === rankOf("click"))?.look;
  const late = sorted.filter(({ look }) => {
    // Each form has its own way to send it, and hovers come last anyway.
    const isLate =
      !/^(click submit|hover)/.test(look) &&
      (seen.has(look) || (/^click/.test(look) && ++buttons > 5 && look !== last));
    seen.add(look);
    return isLate;
  });
  const lateRankOf = (control: T) => rankOf(late.includes(control) ? "late" : control.look);
  return sorted.sort((a, b) => lateRankOf(a) - lateRankOf(b));
}

/** Finds each control in the old version: by name, else by a text that only counts something else, else by place, role and handler. */
export function fileOld(filed: Map<string, Interaction>, controls: Interaction[], old: Interaction[]): void {
  const left = new Set(old);
  const byText = ({ name }: Interaction) => name.replace(/\d+/g, "#");
  const byPlace = ({ look, path }: Interaction) => `${look} ${path}`;
  for (const keyOf of [({ name }: Interaction) => name, byText, byPlace])
    for (const control of controls) {
      const match = !filed.has(control.name) && [...left].find((one) => keyOf(one) === keyOf(control));
      if (match && left.delete(match)) filed.set(control.name, match);
    }
}

/** The controls a user can reach right now, the main one first, and those that are left out. */
export async function discover(stage: Stage): Promise<{ controls: Interaction[]; untried: Report["untried"] }> {
  const { found, shortcuts } = await stage.run(findControls, NEVER);
  const usable = found.filter(({ reason }) => !reason);
  const listed = [...inOrder(usable), ...found.filter(({ reason }) => reason)].slice(0, 200);
  const timesUsed = new Map<string, number>();
  const controls = new Map<string, Interaction>();
  const untried: Report["untried"] = [];
  for (const { id, action, label, tag, code, path: indexes, place, reason, count, look } of listed) {
    const [kind, key] = action.split(" ") as [Interaction["kind"], string?];
    // The text of whatever scrolls says nothing about it.
    const text = kind !== "scroll" && (label.length > 40 ? `${label.slice(0, 39)}…` : label);
    const at = !text && code ? locateCode(stage, code) : undefined;
    const which = text ? `"${text}"` : `${tag}${at ? ` (${path.basename(at.file)}:${at.line})` : ""}`;
    const name = `${kind} ${kind === "press" ? `${key} in ` : kind === "choose" ? "in " : ""}${which}`;
    const used = (timesUsed.get(name) ?? 0) + 1;
    timesUsed.set(name, used);
    const spot = { name: used > 1 ? `${name} (${used})` : name, path: indexes, label: label.replace(/\S*\d\S*/g, "") };
    const isForeign = (kind === "hover" || reason === GESTURE) && !locateCode(stage, code);
    // Libraries listen for gestures on every button they draw.
    if (isForeign && reason === GESTURE) continue;
    const why = reason ?? (isForeign ? "only a library listens to it" : undefined);
    if (why) {
      const first = controls.get(id);
      if (first) first.other = spot;
      untried.push({ control: name, reason: count > 1 ? `${why} (${count} alike)` : why });
      continue;
    }
    controls.set(id, { ...spot, kind, key, look, isInRow: place.includes("*") || kind === "hover" });
  }
  // Those of a library are no shortcuts: it notices how the user moves the focus.
  if (shortcuts.some((code) => locateCode(stage, code)))
    untried.push({ control: "keyboard shortcuts", reason: "which keys they use is not known" });
  if (found.length > 200) untried.push({ control: "all further controls", reason: "only the first 200 are listed" });
  return { controls: [...controls.values()], untried };
}

/** Runs in the page: from now on it notes what changes, apart from what does so without being asked. Returns the code of what handles the action, on its control and around it. */
export async function watch({ kind, path }: Pick<Interaction, "kind" | "path">): Promise<string[]> {
  const { handlersOf, settle } = window.__fps;
  const isKey = kind === "press";
  const control = path.reduce((parent, index) => parent?.children[index], document.body as Element | undefined);
  const sends = isKey || (control as HTMLButtonElement | undefined)?.type === "submit";
  const handlers = [];
  for (let at: Element | null | undefined = control; at; at = at.parentElement) handlers.push(...handlersOf(at));
  // The button of a library calls what the project gave it.
  let fiber = Object.entries(control ?? {}).find(([name]) => name.startsWith("__reactFiber$"))?.[1];
  for (; fiber; fiber = fiber.return)
    handlers.push(...handlersOf({ __reactProps$: fiber.memoizedProps } as unknown as EventTarget));
  const events = { hover: /^(mouse|pointer)(enter|over|move)/, press: /^(key|submit)/ }[kind as string];
  const names = events ?? /^(click|press|select|change|input|submit|drag|drop|(mouse|pointer)(down|up))/;
  const drawn = new Set<Node>();
  // The ripple of a button lies over it and says nothing. A text that comes back was drawn twice.
  const isRipple = (node: Node) =>
    node instanceof Element && !node.textContent && getComputedStyle(node).pointerEvents === "none";
  const observer = new MutationObserver((records) => {
    for (const { type, target, addedNodes, removedNodes } of records)
      if (type !== "childList" || removedNodes.length || ![...addedNodes].every(isRipple)) drawn.add(target);
  });
  observer.observe(document, { subtree: true, childList: true, characterData: true });
  // A click moves the focus by itself and a link the page, a key only when somebody reads it.
  const stateOf = (element: Element) => {
    const { attributes, value, checked, scrollTop, scrollLeft, shadowRoot } = element as HTMLInputElement;
    const moved = (isKey || element !== document.documentElement) && [scrollTop, scrollLeft];
    const hasFocus = isKey && element === document.activeElement;
    return `${Array.from(attributes, (one) => one.value)} ${[value, checked, moved, hasFocus, shadowRoot?.innerHTML]}`;
  };
  const look = () => new Map(Array.from(document.querySelectorAll("*"), (one) => [one, stateOf(one)]));
  const first = look();
  await settle();
  const [before, restless] = [look(), new Set(drawn)];
  window.__fps.hasChanged = () => {
    observer.disconnect();
    const isEffect = ([one, state]: [Element, string]) =>
      before.has(one) && state !== before.get(one) && first.get(one) === before.get(one);
    return drawn.size > restless.size || [...look()].some(isEffect);
  };
  const reached = handlers.filter(([name]) => names.test(name) && (sends || name !== "submit"));
  return reached.map(([, handler]) => String(handler));
}

function chooseNext(path: number[]) {
  const element = path.reduce<Element>((parent, index) => parent.children[index]!, document.body);
  const options = [...element.querySelectorAll<HTMLOptionElement>("option:enabled")];
  const next = options[options.findLastIndex(({ selected }) => selected) + 1] ?? options[0];
  if (!next || next.selected) return;
  next.selected = true;
  for (const event of ["input", "change"]) element.dispatchEvent(new Event(event, { bubbles: true }));
}

/** Onto the first of its list, the first one onto the last: where it lands, the order is another. */
function dropPoint(path: number[]) {
  const element = path.reduce<Element>((parent, index) => parent.children[index]!, document.body);
  const { firstElementChild: first, lastElementChild: last } = element.parentElement!;
  const other = element === first ? last! : first!;
  const { x, y, width, height } = other.getBoundingClientRect();
  return { x: x + width / 2, y: y + height / 2 + (other === element ? 80 : 0) };
}

const hoverPoints = new WeakMap<Stage, [x: number, y: number]>();
/** Brings the page to where the interaction can happen. Returns false when its control is not there, or why it is no use. */
export async function prepare(stage: Stage, interaction: Interaction): Promise<boolean | string> {
  if (interaction.after) {
    if ((await prepare(stage, interaction.after)) !== true) return false;
    await perform(stage, interaction.after);
  }
  const point = await stage.run(
    async ({ path, kind, key, label, HINTS, TEXTS }) => {
      const { finishAnimations, labelOf, settle } = window.__fps;
      window.__fps.left = "";
      await finishAnimations();
      if (!path.length) {
        window.scrollTo(0, 0);
        return { x: innerWidth / 2, y: innerHeight / 2 };
      }
      const find = () => path.reduce<Element | undefined>((parent, index) => parent?.children[index], document.body);
      let element = find();
      if (!element || labelOf(element).replace(/\S*\d\S*/g, "") !== label) return;
      // An earlier control can leave the whole form waiting for an answer.
      if (element.closest(":disabled,[aria-disabled=true]")) return;
      const { form, type, formNoValidate } = element as HTMLInputElement;
      const isSent = key === "Enter" || (kind === "click" && type === "submit");
      const own = /Enter|ArrowUp/.test(key ?? "") ? [element] : [];
      const inputs = [...own, ...(isSent && form ? form.elements : [])] as HTMLInputElement[];
      for (const box of inputs) if (box.matches("[type=checkbox]:invalid,[type=radio]:invalid")) box.click();
      for (const field of inputs.filter((one) => one.willValidate && !/file|submit|image|box|radio/.test(one.type))) {
        const { type, value, min, max, placeholder, validity, name, maxLength } = field;
        const options = [...field.querySelectorAll<HTMLOptionElement>("option:enabled")].map((option) => option.value);
        if (validity.valid && (value || options.length)) continue;
        // React overrides the setter of the element itself to notice changes.
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!;
        const called = `${type} ${name} ${placeholder} ${labelOf(field)}`;
        const hints = Object.entries(HINTS).flatMap(([names, text]) => (RegExp(names, "i").test(called) ? text : []));
        const texts = [...hints, ...TEXTS, min, max, placeholder];
        for (const text of options.length ? options : texts) {
          setter.call(field, maxLength > 0 ? text.slice(0, maxLength) : text);
          if (field.value && validity.valid) break;
        }
        for (const event of ["input", "change"]) field.dispatchEvent(new Event(event, { bubbles: true }));
      }
      // What was filled in may draw the form anew.
      if (inputs.length) await settle();
      element = find() ?? element;
      const isChecked = /Enter|submit/.test(key ?? "") && !form?.noValidate && !formNoValidate;
      const invalid = isChecked && form?.querySelector<HTMLInputElement>(":is(input,select,textarea):invalid");
      if (invalid) return `no made-up value fits "${labelOf(invalid) || invalid.type}", so the form is not sent`;
      element.scrollIntoView({ block: "center", behavior: "instant" });
      const { left, right, top, bottom } = element.getBoundingClientRect();
      const spots = [0.5, 0.1, 0.9].flatMap((x) =>
        [0.5, 0.1, 0.9].map((y) => ({
          x: Math.max(left, 0) * (1 - x) + Math.min(right, innerWidth) * x,
          y: Math.max(top, 0) * (1 - y) + Math.min(bottom, innerHeight) * y,
        })),
      );
      if (kind === "type" || kind === "press" || kind === "choose") {
        (element as HTMLElement).focus();
        // Of a list or dialog that cannot have the focus itself, something inside has it.
        const inner = element.querySelector<HTMLElement>("input,select,textarea,button,a,[tabindex]");
        if (kind === "press" && document.activeElement !== element) inner?.focus();
        return spots[0];
      }
      const topmost = ({ x, y }: { x: number; y: number }) => document.elementFromPoint(x, y);
      const free = spots.filter((spot) => element.contains(topmost(spot)));
      const clear = free.find((at) => [element, null].includes(topmost(at)!.closest("a,button,input,select,textarea")));
      return clear ?? free[0] ?? `${topmost(spots[0]!)?.localName ?? "something"} covers it`;
    },
    { ...interaction, after: undefined, look: undefined, HINTS, TEXTS },
  );
  if (typeof point !== "object") return point ?? false;
  if (interaction.kind === "hover") hoverPoints.set(stage, [point.x, point.y]);
  else await withLimit(stage.page.mouse.move(point.x, point.y), interaction.name);
  if (interaction.text) await withLimit(stage.page.keyboard.type(interaction.text), interaction.name);
  await stage.run(() => window.__fps.settle());
  return true;
}

export async function perform(stage: Stage, interaction: Interaction): Promise<void> {
  const { mouse, keyboard } = stage.page;
  const { kind, key = "" } = interaction;
  const act = async () => {
    if (kind === "scroll") return key === "x" ? mouse.wheel(400, 0) : mouse.wheel(0, 400);
    if (kind === "press" || kind === "type") return keyboard.press(key);
    // On a Mac the arrow keys open a menu of the system instead.
    if (kind === "choose") return stage.run(chooseNext, interaction.path);
    if (kind === "hover") return mouse.move(...hoverPoints.get(stage)!);
    const drop = kind === "drag" && (await stage.run(dropPoint, interaction.path));
    await mouse.down();
    // In steps, since a drag only starts once the pointer has moved a little.
    if (drop) await mouse.move(drop.x, drop.y, { steps: 5 });
    await mouse.up();
  };
  await withLimit(act(), interaction.name);
  await stage.run(() => window.__fps.settle());
}
