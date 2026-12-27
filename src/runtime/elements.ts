import type { PageNode } from "./state.js";

/** `Adapter.tree` for a framework that keeps no tree of its own. */
export const elementTree = (element: Element): PageNode => ({
  type: element.localName,
  props: Object.fromEntries(Array.from(element.attributes, ({ name, value }) => [name, value])),
  children: [...(element.shadowRoot?.children ?? []), ...element.children].map((child) => elementTree(child)),
  el: element,
});
