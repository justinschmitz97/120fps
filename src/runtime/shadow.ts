/** Without any, the page is asked the way it always was. */
let hasShadow = false;
const { attachShadow } = Element.prototype;
Element.prototype.attachShadow = function (options) {
  hasShadow ||= options.mode === "open";
  return attachShadow.call(this, options);
};

export const hostOf = (element: Element): Element | null => {
  const root = hasShadow && element.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
};

/** Elements below, also those in open shadow roots, which come right after their host. The selector sees only one root at a time. */
export function elementsIn(parent: ParentNode, css = "*"): Element[] {
  if (!hasShadow) return [...parent.querySelectorAll(css)];
  const own = (parent as Element).shadowRoot;
  const below = [...parent.querySelectorAll("*")].flatMap((one) => [
    ...(one.matches(css) ? [one] : []),
    ...(one.shadowRoot ? elementsIn(one.shadowRoot, css) : []),
  ]);
  return own ? [...elementsIn(own, css), ...below] : below;
}

export const partsOf = ({ shadowRoot, children }: Element): Element[] => [...(shadowRoot?.children ?? []), ...children];
/** The one that has it among its `partsOf`. */
export const parentOf = (element: Element): Element | null => element.parentElement ?? hostOf(element);
/** Where an event goes next: what is put into a slot also lies in what is around the slot. */
export const outsideOf = (element: Element): Element | null => element.assignedSlot ?? parentOf(element);

export const closestTo = (element: Element | null, css: string): Element | null =>
  element && (element.closest(css) ?? closestTo(hostOf(element), css));

export const isWithin = (inner: Element | null, outer: Element): boolean =>
  !!inner && (outer.contains(inner) || isWithin(outsideOf(inner), outer));

export function topmostAt(x: number, y: number): Element | null {
  let top = document.elementFromPoint(x, y);
  for (let inner = top; inner?.shadowRoot;) {
    inner = inner.shadowRoot.elementFromPoint(x, y);
    if (!inner || hostOf(inner) !== top) break;
    top = inner;
  }
  return top;
}

export function focused(): Element | null {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

const isPierced = (element: Element) =>
  hasShadow && [element, ...element.querySelectorAll("*")].some((one) => one.shadowRoot || one.localName === "slot");

/** With what shadow roots show and slots hold, neither of which `innerText` knows. It reads the rest, since it knows more and is faster. */
export const textOf = (element: HTMLElement): string => (isPierced(element) ? shownIn(element) : element.innerText);

function shownIn(node: Node): string {
  if (node instanceof Text) return node.data.replace(/\s+/g, " ");
  if (!(node instanceof Element)) return "";
  const { display, visibility } = getComputedStyle(node);
  if (display === "none" || node.matches("script,style,template,noscript,title")) return "";
  if (node.localName === "br") return "\n";
  const isBlock = !/^(inline|contents)/.test(display);
  const text = node instanceof HTMLElement && !isPierced(node) ? node.innerText : shownInParts(node);
  const own = visibility === "visible" || !/\S/.test(text) ? text : "";
  return isBlock ? `\n${own}\n` : own;
}

function shownInParts(element: Element): string {
  const slotted = element instanceof HTMLSlotElement ? element.assignedNodes() : [];
  const parts = [...(slotted.length ? slotted : (element.shadowRoot ?? element).childNodes)];
  const isClosed = element.matches("details:not([open])");
  return parts.map((one) => (isClosed && one.nodeName !== "SUMMARY" ? "" : shownIn(one))).join("");
}

const rootsIn = (target: Document | Element): ShadowRoot[] =>
  hasShadow ? elementsIn(target).flatMap(({ shadowRoot }) => shadowRoot ?? []) : [];

/** The document only tells of those outside of shadow roots. */
export const animations = (): Animation[] => [document, ...rootsIn(document)].flatMap((root) => root.getAnimations());

/** Follows changes in shadow roots, too, which report to nobody outside. */
export function observeAll(
  observer: MutationObserver,
  target: Document | Element,
  options: MutationObserverInit,
): void {
  for (const root of [target, ...rootsIn(target)]) observer.observe(root, { subtree: true, ...options });
}
