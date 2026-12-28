import { elementTree } from "./elements.js";
import { storyScenes } from "./react.js";
import { looksSame, typeId } from "./same.js";
import { resize, sceneMethods } from "./scenes.js";
import type { Any, Harness, RenderRecord } from "./state.js";

interface LitHarness extends Harness {
  lit: Any;
}

/** What a slot gets: its text, a template or a node; with the names of several slots as fields. */
type Children = Any;

export async function start(harness: LitHarness): Promise<void> {
  const { lit, exportName, stories, setup } = harness;
  const { html, nothing, render: draw } = lit;
  const fps = window.__fps;
  const root = document.getElementById("root")!;
  // Many files export nothing and only define their tag, or export another one.
  const component = [customElements.get(exportName), harness.module[exportName], harness.module.default].find(
    (one) => one?.prototype instanceof HTMLElement,
  );
  if (!component) throw new Error(`"${exportName}" is no custom element of this file`);
  if (!customElements.getName(component)) customElements.define("measured-120fps", component);
  fps.measured = component;
  recordUpdates(lit.ReactiveElement.prototype, component);

  const isTemplate = (value: Any) => !!value?._$litType$;
  const partsOf = (children: Children) =>
    children?.constructor === Object && !isTemplate(children)
      ? Object.entries(children).map(([name, content]) =>
          name === "default" ? content : html`<span slot=${name}>${content}</span>`,
        )
      : children;
  const isProperty = (element: Any, key: string) => !!element.constructor.elementProperties?.has(key);
  /** As a template does it: with all its properties before it is on the page. */
  const elementOf = (of: Any, { children, ...props }: Record<string, unknown>, element?: Any) => {
    element ??= typeof of === "string" ? document.createElement(of) : new of();
    for (const [key, value] of Object.entries(props))
      if (typeof element[key] === "function" && typeof value !== "function" && !isProperty(element, key))
        element[key](value);
      else element[key] = value;
    if (children !== undefined) draw(partsOf(children), element);
    return element;
  };

  const sidecar = harness.sidecar?.default;
  if (typeof sidecar === "function" || isTemplate(sidecar))
    fps.scenes.push({ name: "sidecar", view: isTemplate(sidecar) ? () => sidecar : sidecar });
  else fps.overrides = sidecar;
  const make = (_: unknown, { of, props }: Any) => elementOf(of, props);
  if (stories) fps.scenes.push(...(await storyScenes(make, stories, component, undefined)));

  await setup?.setup?.();
  const contexts: Map<unknown, unknown> = setup?.contexts ?? new Map();
  root.addEventListener("context-request", (event) => {
    const { context, callback } = event as Any;
    if (!contexts.has(context)) return;
    event.stopPropagation();
    callback(contexts.get(context));
  });

  const show = (content: unknown) => draw(content === nothing ? nothing : (setup?.default?.(content) ?? content), root);
  let shown: { index: number; element: Any } | undefined;
  fps.adapter = {
    ...sceneMethods((_: string, __: null, text: string) => html`<span>${text}</span>`, harness.libraries),
    render(index, size) {
      const { view, props = {} } = fps.scenes[index] ?? { view: () => nothing };
      if (view) return show((view as () => unknown)());
      const sized = size ? resize(props, size.key, size.count) : props;
      const element = elementOf(component, sized, shown?.index === index ? shown.element : undefined);
      shown = { index, element };
      show(element);
    },
    // A parent that passes the same values again wakes nobody, so each element draws itself once more.
    update() {
      const all: Any[] = [...root.querySelectorAll("*")];
      const own = all.filter((one) => one instanceof component);
      for (const one of own.length ? own : all) {
        one.requestUpdate?.();
        // One that only draws when certain properties have changed hears that all have.
        if (one.shouldUpdate && one.shouldUpdate !== lit.ReactiveElement.prototype.shouldUpdate)
          for (const key of one.constructor.elementProperties.keys()) one.requestUpdate(key);
      }
    },
    unmount() {
      shown = undefined;
      // As when an app takes away what is around it: a dialog that removes itself from its parent still has one.
      document.createElement("div").append(...root.children);
      show(nothing);
    },
    tree: () => elementTree(root),
  };
}

/** The elements whose templates hold this one, the nearest first; what it is only a slot's content of is none. */
function ownersOf(element: Any): Any[] {
  const owners: Any[] = [];
  for (let node = element.parentNode; node; node = node.parentNode ?? node.host)
    if (node instanceof ShadowRoot) owners.push(node.host);
    else if (node.renderRoot === node) owners.push(node);
  return owners;
}

const holdsFunction = (value: Any, depth = 0): boolean =>
  typeof value === "function" ||
  (typeof value === "object" && depth < 5 && Object.values(value ?? {}).some((one) => holdsFunction(one, depth + 1)));

/** With what is in its fields, which the markup does not say. */
function shownIn(root: Element): string {
  const fields = [...root.querySelectorAll<HTMLInputElement>("input,select,textarea")];
  return [root.innerHTML, ...fields.map(({ value, checked }) => `${value} ${checked}`)].join();
}

/** Keeps each update of the elements inside, and whether all that is new for it looks like what it had. */
function recordUpdates(prototype: Any, measured: Function): void {
  const fps = window.__fps;
  const { performUpdate } = prototype;
  let wasted = new Map<unknown, RenderRecord>();
  const record = (element: Any) => {
    const owners = ownersOf(element);
    const types = owners.map(({ constructor }) => constructor);
    if (!fps.commits || element instanceof measured || !types.includes(measured)) return;
    if (!fps.commits.length) {
      wasted = new Map();
      const lists = { renders: [], setState: [], remounted: [], rekeyed: [] };
      fps.commits.push({ ...lists, weight: 0, rerendered: 0, causesNext: false, ms: 0 });
    }
    const [commit] = fps.commits as [Any];
    // Lit's own name for what has changed, with the old values; both versions have it.
    const changed: [string, unknown][] = element.hasUpdated ? [...(element._$AL ?? [])] : [];
    // What it sets itself nobody has passed.
    const isOwn = (key: string) => element.constructor.elementProperties.get(key)?.state;
    // What these draw with a function, or set with it, no markup shows.
    const isBlind = element.updated !== prototype.updated || element.firstUpdated !== prototype.firstUpdated;
    const isSame = ([key, old]: [string, unknown]) =>
      !isOwn(key) && old !== element[key] && looksSame(old, element[key]) && !(isBlind && holdsFunction(old));
    const above = owners.map((owner) => wasted.get(owner)).find(Boolean);
    const render: RenderRecord = {
      ...{ type: typeId(element.constructor), name: element.localName, weight: 1, isMemo: false },
      keys: changed.map(([key]) => String(key)),
      parents: types.slice(0, 10).map(typeId),
    };
    if (above) {
      above.weight++;
      // It passes on something that did change, which a function has closed over.
      if (changed.length && !changed.every(isSame)) delete above.wasted;
    } else if (changed.length && changed.every(isSame))
      wasted.set(element, Object.assign(render, { wasted: "identity" }));
    commit.renders.push(render);
    commit.weight++;
    if (element.hasUpdated) commit.rerendered++;
    return render;
  };
  prototype.performUpdate = function (this: Any) {
    const render = fps.commits && this.isUpdatePending ? record(this) : undefined;
    if (!render?.wasted) return performUpdate.call(this);
    // Functions with the same source count as the same, but not when they make it show something else.
    const before = shownIn(this.renderRoot);
    const result = performUpdate.call(this);
    if (shownIn(this.renderRoot) !== before) delete render.wasted;
    return result;
  };
}
