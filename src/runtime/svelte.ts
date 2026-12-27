import { elementTree } from "./elements.js";
import { controlledProps, resize, sceneMethods, storiesOf } from "./scenes.js";
import type { Any, Harness } from "./state.js";

export interface SvelteHarness extends Harness {
  svelte: Any;
  Frame: Any;
  signal(value: unknown): PropertyDescriptor;
  /** Each puts a component around the measured one, or adds to its context. */
  providers: ((context: Map<unknown, unknown>, around: (component: Any, props?: object) => void) => void)[];
}

export async function start(harness: SvelteHarness): Promise<void> {
  const { createRawSnippet, flushSync, mount, unmount } = harness.svelte;
  const { Frame, setup, signal } = harness;
  const fps = window.__fps;
  const component = harness.module.default;
  fps.measured = component;

  const sidecar = harness.sidecar?.default;
  if (typeof sidecar === "function") fps.scenes.push({ name: "sidecar", view: sidecar });
  else fps.overrides = sidecar;
  for (const { name, story, meta } of storiesOf(harness.stories))
    fps.scenes.push({ name, props: { ...meta.args, ...story.args } });

  const surrounding: [component: Any, props?: object][] = setup?.default ? [[setup.default]] : [];
  await setup?.setup?.();
  const context = new Map<unknown, unknown>(setup?.context);
  for (const provide of harness.providers) provide(context, (...one) => surrounding.push(one));

  const root = document.getElementById("root") as HTMLElement;
  // Svelte listens on the document as well, which is enough: here it would look as if every element reacted.
  root.addEventListener = () => {};
  let anchor: Node | undefined;
  let inside = context;
  const place = (at: Node, contexts: typeof context) => void ([anchor, inside] = [at, contexts]);
  if (surrounding.length) {
    mount(Frame, { target: root, context, props: { around: surrounding, place } });
    flushSync();
  }

  let shown: { index: number; instance: unknown; props: Record<string, unknown> } | undefined;
  const clear = () => {
    if (shown) unmount(shown.instance);
    shown = undefined;
    flushSync();
  };
  const show = (index: number, view: Any, given: Record<string, unknown>) => {
    const { $$slots, ...named } = given;
    const change = (next: object) => void Object.assign(props, next);
    const values = Object.entries({ ...named, ...controlledProps(named, change) });
    const props = Object.defineProperties(
      // As a parent hands over what is between its tags.
      { $$slots: { ...($$slots as object), default: !!named.children } } as Record<string, unknown>,
      Object.fromEntries(values.map(([name, value]) => [name, signal(value)])),
    );
    shown = { index, props, instance: mount(view, { target: root, anchor, context: inside, props }) };
    flushSync();
  };

  // A snippet, which is also what a component is to whoever renders it.
  const h = (tag: string, attributes: object | null, child: Any = "") => {
    const written = Object.entries(attributes ?? {}).map(([name, value]) => ` ${name}="${value}"`);
    const html = `<${tag}${written.join("")}>${child.html ?? child}</${tag}>`;
    return Object.assign(createRawSnippet(() => ({ render: () => html })), { html });
  };
  const methods = sceneMethods(h, harness.libraries);
  fps.adapter = {
    ...methods,
    addScenes(source, fallbacks) {
      // Icons are written as functions of their props, as other frameworks have them.
      const icons = source.replaceAll("(p) => h(", "h(").replaceAll("className: p.className", 'class: ""');
      methods.addScenes(icons, fallbacks);
    },
    render(index, size) {
      const scene = fps.scenes[index];
      const { view, props = {} } = scene ?? {};
      const sized = size ? resize(props, size.key, size.count) : props;
      if (shown?.index === index && size) {
        shown.props[size.key] = sized[size.key];
        return flushSync();
      }
      clear();
      if (scene) show(index, view ?? component, view ? {} : sized);
    },
    // A parent that changes does not touch a component whose props stay the same.
    update() {},
    unmount: clear,
    tree: () => elementTree(root),
    handlers(target) {
      // Until 5.5x each was a field like `__click`, with what it is called with behind it.
      const fields = Object.entries(target).map(([name, value]) => [name.replace(/^__/, ""), [value].flat()[0]] as const);
      const symbol = Object.getOwnPropertySymbols(target).find(({ description }) => description === "events");
      const all = [...fields, ...Object.entries((symbol && Reflect.get(target, symbol)) || {})];
      return all.filter((one): one is [string, Function] => typeof one[1] === "function");
    },
  };
}
