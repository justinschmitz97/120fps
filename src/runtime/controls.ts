import { finishAnimations } from "./clock.js";
import { handlersOf } from "./listeners.js";
import { labelOf, textIn } from "./look.js";
import { closestTo, elementsIn, hostOf, isWithin, outsideOf, parentOf, partsOf } from "./shadow.js";

const POINTER = /^(click|(pointer|mouse)(down|up)|touchstart)$/;
const HOVER = /^(mouse|pointer)(enter|over|move)/;
const FIELDS = "input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]";
const DRAGGED =
  "[draggable=true],[aria-roledescription*=drag],[aria-roledescription*=sortable],[data-rfd-drag-handle-draggable-id]";
const ROLES = /^(button|tab|menuitem.*|option|checkbox|switch|radio|combobox|link|treeitem|gridcell)$/;
const GESTURES = "dblclick doubleclick contextmenu wheel touchstart touchmove touchend".split(" ");
const NEVER = new Map([
  ["upload", "no file is picked"],
  ["pick", "its colors open outside of the page"],
  ["drop", "only a drop target, so it is not dragged itself"],
  ...GESTURES.map((name) => [name, "only left clicks, keys, hovers, drags and scrolling are tried"] as const),
]);
/** What a field takes, by its type. Typed part by part a date only counts at the end, so it starts out complete. */
const BY_TYPE: [type: RegExp, actions: string[]][] = [
  [/^file$/, ["upload"]],
  [/hidden/, []],
  [/^color$/, ["pick"]],
  [/^range$/, ["press ArrowRight"]],
  [/date|time|month|week/, ["press ArrowUp"]],
  [/^select/, ["choose"]],
];

const handlerOf = (target: EventTarget, names: RegExp) => handlersOf(target).find(([name]) => names.test(name))?.[1];

/** Where nobody listens, a click would only measure the browser. */
const reactsToClick = (element: Element | null): boolean =>
  !!element && (!!handlerOf(element, POINTER) || reactsToClick(outsideOf(element)));

/** Leaves out which row of a list it is, so that the same control in every row has the same place. */
function placeFinder() {
  // Once for all, since thousands of rows ask for the same ones.
  const byTag = (parent: Element) => [parent, Map.groupBy(partsOf(parent), ({ tagName }) => tagName)] as const;
  const children = new Map(elementsIn(document).map(byTag));
  const placeOf = (element: Element, isRow = false): string => {
    const { className, childElementCount, tagName } = element;
    const parent = element === document.body ? null : parentOf(element);
    if (!parent) return "";
    const siblings = children.get(parent)?.get(tagName) ?? [];
    const looksLike = (one: Element) => className === one.className && childElementCount === one.childElementCount;
    const isList = siblings.length > 8 || (isRow && siblings.length > 2 && siblings.every(looksLike));
    return `${placeOf(parent, true)}>${tagName}${isList ? "*" : siblings.indexOf(element)}`;
  };
  return placeOf;
}

function pathOf(element: Element): number[] {
  const parent = element === document.body ? null : parentOf(element);
  return parent ? [...pathOf(parent), partsOf(parent).indexOf(element)] : [];
}

function isVisible(element: Element): boolean {
  const { width, height } = element.getBoundingClientRect();
  // Editors draw their text themselves and keep a field for the keys that nobody sees.
  const hasSize = (width > 1 && height > 1) || element.matches("[role=textbox]");
  return hasSize && element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
}

/** A button whose only content, like an icon from the network, is missing here. */
const isCollapsed = (element: Element) =>
  element.matches("button,a[href],[role=button]") &&
  !element.textContent?.trim() &&
  element.checkVisibility({ visibilityProperty: true, opacityProperty: true });

const boxAround = (element: Element | null): Element | null =>
  element && (handlerOf(element, POINTER) ? element : boxAround(outsideOf(element)));

/** Some libraries make the field of a select transparent, and the box around it is what gets clicked. */
function boxesOfSelects(): Set<Element | null> {
  const fields = elementsIn(document, "[role=combobox]");
  const transparent = fields.filter((field) => field.checkVisibility() && !isVisible(field));
  return new Set(transparent.map((field) => boxAround(outsideOf(field))));
}

function scrollsOn(element: Element): string[] {
  const { overflowX, overflowY } = getComputedStyle(element);
  if (/auto|scroll/.test(overflowY) && element.scrollHeight > element.clientHeight + 1) return ["scroll y"];
  const isWide = /auto|scroll/.test(overflowX) && element.scrollWidth > element.clientWidth + 1;
  return isWide && handlerOf(element, /^scroll/) ? ["scroll x"] : [];
}

const hasSubmit = (form?: Element | null) => !!form && !!handlerOf(form, /^(submit|action)$/);

/** The button inside of a custom element that submits a form itself. */
function isOfSubmit(element: Element): boolean {
  const host = hostOf(element) as HTMLButtonElement | null;
  return !!host && ((host.type === "submit" && hasSubmit(host.form)) || isOfSubmit(host));
}

/** `click`, `type a`, `press Enter`, `scroll x`, `drag`; what is in `NEVER` only gets listed. */
function actionsOn(element: Element, isBox: boolean): string[] {
  const role = element.getAttribute("role") ?? "";
  const { type = "", form, readOnly } = element as HTMLInputElement;
  const hasKeys = !!handlerOf(element, /^key/);
  const hasArrows = hasKeys && /^(tab|tablist|combobox|menuitem|listbox|menu)$/.test(role);
  const arrows = hasArrows ? [/^tab/.test(role) ? "press ArrowRight" : "press ArrowDown"] : [];
  const escape = hasKeys ? ["press Escape"] : [];
  const submits = hasSubmit(form);
  if (element.matches(FIELDS)) {
    const [, known] = BY_TYPE.find(([types]) => types.test(type)) ?? [];
    // Nobody types into a read-only field, but as a select it opens on a click.
    if (known && !(readOnly && known[0]?.startsWith("press"))) return known;
    if (!readOnly && !/checkbox|radio|button|submit|reset|image/.test(type))
      return [
        ...typingIn(element, role, arrows, hasKeys || (submits && type !== "textarea") || isSentAround(element)),
        ...escape,
      ];
  }
  if (role === "slider") return ["press ArrowRight"];
  if (/dialog$/.test(role)) return ["press Escape"];
  if (/^(listbox|menu|tablist)$/.test(role)) return [...arrows, ...escape, ...scrollsOn(element)];
  const isSubmit = submits && type === "submit";
  if (!isSubmit && !isBox && !isClicked(element, role)) return scrollsOn(element);
  const opens = isBox || role === "combobox" || element.matches("[aria-haspopup]:not([aria-haspopup=false])");
  return [isSubmit ? "click submit" : opens ? "click opens" : "click", ...arrows, ...scrollsOn(element)];
}

/** Around a field of a chat or a search: what waits for Enter without a form. */
const isSentAround = (field: Element): boolean => {
  const around = outsideOf(field);
  return !!around && (/Enter|\b13\b/.test(String(handlerOf(around, /^key/))) || isSentAround(around));
};

function typingIn(field: Element, role: string, arrows: string[], hasEnter: boolean): string[] {
  const { type = "", inputMode } = field as HTMLInputElement;
  const letter = /number|tel|numeric|decimal/.test(type + inputMode) ? 1 : "a";
  const opens = role === "combobox" && reactsToClick(field) ? ["click"] : [];
  return [`type ${letter}`, ...arrows, ...opens, ...(hasEnter ? ["press Enter"] : [])];
}

const HIDDEN = "[aria-hidden=true],[inert]";
const OFF = `${HIDDEN},:disabled,[aria-disabled=true]`;

/** Wherever `freeSpot` would click the element, it clicks the control: the same click twice. */
function covers(control: Element, element: Element): boolean {
  const { left, right, top, bottom } = control.getBoundingClientRect();
  const { x, y, width, height } = element.getBoundingClientRect();
  // An inline element is as high as its font, so that a rim of it can show above or below a button.
  const [rimX, rimY] = [Math.max(width / 10, 4), Math.max(height / 10, 4)];
  const isAcross = left <= x + rimX && right >= x + width - rimX;
  return isAcross && top <= y + rimY && bottom >= y + height - rimY;
}

/** Whether there is nothing to read but the name of the field, its hint, and what it has opened. */
function isAllAbout(field: Element, element: Element): boolean {
  const plain = (text = "") => text.replace(/\s+/g, " ").trim();
  const [said, name] = [plain(textIn(element) ?? ""), labelOf(field)];
  const hint = (field.getRootNode() as Document).getElementById(field.getAttribute("aria-describedby") ?? "");
  // A component may show a picture beside the field, which says nothing either.
  if (!said) return !element.shadowRoot;
  const isOpen = field.matches("[aria-expanded=true]") && said.startsWith(name);
  return isOpen || [name, plain(`${name} ${hint?.textContent}`)].includes(said);
}

/** Whether a click on what is inside of a web component is surely the same one. In doubt both get measured, since a click that is left out hides what it costs. */
function isShell(element: Element): boolean {
  const { shadowRoot } = element;
  if (!shadowRoot && !hostOf(element)) return false;
  const inside = (css: string) =>
    elementsIn(shadowRoot ?? element, css).filter((one) => isVisible(one) && !closestTo(one, OFF));
  // The box around the field of a select opens it, and the component hears of that.
  const isBoxed = (box: Element | null) =>
    shadowRoot ? !!box && box !== element && isWithin(box, element) : box === element;
  if (inside("[role=combobox]").some((field) => isBoxed(boxAround(field)) && isAllAbout(field, element))) return true;
  const boxes = "input:is([type=checkbox],[type=radio])";
  const isTicked = (one: Element) => !(one instanceof HTMLLabelElement) || !!one.control?.matches(boxes);
  return (
    !!shadowRoot && inside(`button,a[href],summary,${boxes},label`).some((one) => isTicked(one) && covers(one, element))
  );
}

/** A label in a web component that no `for` ties to its field, so that it sets the focus itself. */
const isNaming = (label: Element | null) =>
  !!label?.id &&
  !!hostOf(label) &&
  elementsIn(label.getRootNode() as ShadowRoot, `[aria-labelledby~="${CSS.escape(label.id)}"]`).some((one) =>
    one.matches(FIELDS),
  );

function isClicked(element: Element, role: string): boolean {
  if (isShell(element)) return false;
  if ((element.matches("button,a[href],input") || ROLES.test(role)) && reactsToClick(element)) return true;
  if (element.matches("summary,input[type=checkbox],input[type=radio]")) return true;
  // What lies around a dialog only watches for clicks next to it, and a label passes them on to its field.
  const label = (hostOf(element) ? element.closest("label") : element) as HTMLLabelElement | null;
  const isAround = element.matches("[role=presentation],[tabindex='-1'],form") || !!label?.control || isNaming(label);
  return !isAround && !!handlerOf(element, POINTER);
}

/** Of the element itself, whatever its label or field does. */
function dragsOn(element: Element): string[] {
  // SortableJS makes an item draggable only while it is pressed.
  const isSortable = Object.keys(element.parentElement ?? {}).some((key) => /^Sortable\d/.test(key));
  if (element.matches(DRAGGED) || isSortable) return ["drag"];
  return handlerOf(element, /^dragover$/) ? ["drop"] : [];
}

function gesturesOn(element: Element): string[] {
  const gestures = handlersOf(element).flatMap(([name]) => (GESTURES.includes(name) ? [name] : []));
  return handlerOf(element, HOVER) ? ["hover", ...gestures] : gestures;
}

interface Found {
  id: string;
  /** What a control is recognized by, see `Interaction`. */
  action: string;
  label: string;
  /** What is written around one that has no word of its own. */
  near?: string;
  look: string;
  path: number[];
  tag: string;
  code: string;
  place: string;
  isGesture: boolean;
  reason?: string;
  count: number;
}

function handlerFor(action: string, element: Element, target: Element): unknown {
  if (action === "hover") return handlerOf(element, HOVER);
  if (NEVER.has(action)) return handlerOf(target, RegExp(`^${action}$`));
  return handlerOf(target, action.startsWith("click") ? POINTER : /^(input|change|key|scroll|drag)/);
}

/** The first text next to it that belongs to no other control, from at most three elements further out. */
function wordsAround(element: Element, depth = 3): string | undefined {
  const around = parentOf(element);
  if (!around || !depth) return;
  const texts = document.createTreeWalker(around, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const { textContent, parentElement } = texts.currentNode;
    const isApart = !parentElement?.closest("button,a,label,select,script,style,[role=button]");
    if (isApart && /\p{L}{2}/u.test(textContent ?? "")) return textContent?.replace(/\s+/g, " ").trim();
  }
  return wordsAround(around, depth - 1);
}

/** By place and action, so that the rows of a list count once. */
function add(
  found: Map<string, Found>,
  element: Element,
  target: Element,
  action: string,
  place: string,
  why?: string,
) {
  const role = element.getAttribute("role");
  const tag = `<${role && !element.matches("input") ? role : element.tagName.toLowerCase()}>`;
  // Fields that look alike are still different ones when they are not called the same.
  const isField = target.matches(FIELDS) && !action.startsWith("click");
  const { type } = target as HTMLInputElement;
  const code = String(handlerFor(action, element, target) ?? "");
  // Asked for of each of thousands of rows, `labels` would slow the page down for good.
  const id = `${place} ${type} ${isField ? labelOf(element) : ""} ${action} ${why} ${code}`;
  const isRepeated = !why && found.has(id);
  const key = isRepeated ? `${id} again` : id;
  const alike = found.get(key);
  if (alike) return void alike.count++;
  const look = `${action} ${code} ${tag} ${type} ${place.replace(/[\d*]/g, "")}`;
  const label = labelOf(element);
  const near = /\p{L}/u.test(label) ? undefined : wordsAround(element);
  const spot = { label, near, path: pathOf(element), reason: isRepeated ? "the same in another row" : why };
  found.set(key, { id, action, tag, code, look, place, isGesture: GESTURES.includes(action), count: 1, ...spot });
}

export async function findControls() {
  // Nobody clicks into a dialog that is still fading in.
  await finishAnimations();
  const placeOf = placeFinder();
  const boxes = boxesOfSelects();
  const found = new Map<string, Found>();
  for (const element of elementsIn(document.body)) {
    if (closestTo(element, HIDDEN) || isOfSubmit(element)) continue;
    // Behind a styled checkbox is often a hidden one, and the label is what gets clicked.
    const control = element instanceof HTMLLabelElement ? element.control : null;
    const target = control?.matches("[type=checkbox],[type=radio]") && !isVisible(control) ? control : element;
    const isDisabled = !!closestTo(target, ":disabled,[aria-disabled=true]");
    const actions = isDisabled
      ? []
      : [...dragsOn(element), ...actionsOn(target, boxes.has(target)), ...gesturesOn(element)];
    const isNative = target.matches("button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button]");
    if (!actions.length && !isNative) continue;
    if (!isVisible(element)) {
      if (isCollapsed(element)) add(found, element, target, "click", placeOf(element), "it has no size here");
      continue;
    }
    const place = placeOf(element);
    for (const action of actions) add(found, element, target, action, place, NEVER.get(action));
    const why = isDisabled ? "disabled" : "nothing listens to it";
    if (!actions.length) add(found, element, target, target.matches(FIELDS) ? "type" : "click", place, why);
  }
  const { scrollHeight, clientHeight } = document.documentElement;
  const globals = [window, document].flatMap((target) => handlersOf(target));
  const page = { id: "", action: "scroll y", look: "scroll y", tag: "the page", label: "", code: "", place: "" };
  if (scrollHeight > clientHeight && globals.some(([name]) => name === "scroll"))
    found.set("", { ...page, path: [], isGesture: false, count: 1 });
  const shortcuts = globals.flatMap(([name, handler]) => (name.startsWith("key") ? [String(handler)] : []));
  return { found: [...found.values()], shortcuts };
}
