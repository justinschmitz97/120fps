import type { PageNode } from "./state.js";

/** `Adapter.tree` for a framework that keeps no tree of its own. */
export const elementTree = (element: Element): PageNode => ({
  type: element.localName,
  props: Object.fromEntries(Array.from(element.attributes, ({ name, value }) => [name, value])),
  children: grouped([...(element.shadowRoot?.children ?? []), ...element.children].map((child) => elementTree(child))),
  el: element,
});

/** A list with a heading or a button beside it gets a node of its own, or the first of them would give it its name. */
function grouped(children: PageNode[]): PageNode[] {
  const kinds = [...Map.groupBy(children, ({ type }) => type).values()];
  if (kinds.length === 1) return children;
  return kinds.flatMap((alike) => (alike.length < 10 ? alike : { type: undefined, children: alike }));
}
