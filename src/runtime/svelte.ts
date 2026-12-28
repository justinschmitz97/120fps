import { elementTree } from "./elements.js";
import { controlledProps, listScenes, resize, sceneMethods } from "./scenes.js";
import type { Any, Harness } from "./state.js";
import { withContexts } from "./svelte-context.js";

interface SvelteHarness extends Harness {
  svelte: Any;
  Frame: Any;
  signal(value: unknown): PropertyDescriptor;
  /** Each puts a component around the measured one, or adds to its context. */
  providers: ((context: Map<unknown, unknown>, around: (component: Any, props?: object) => void) => void)[];
}

const isPlain = (value: unknown): value is object =>
  !!value && typeof value === "object" && !("at120fps" in value) && Object.getPrototypeOf(value) === Object.prototype;

/** What an app changes most; other props are mostly the same functions, elements and switches all the time. */
const isData = (value: unknown) => /^(string|number)$/.test(typeof value) || Array.isArray(value) || isPlain(value);

/** As after `rows = rows.with(0, { ...rows[0], … })`: a list with a new first item, an object of its own. */
function changed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item, index) => (!index && isPlain(item) ? { ...item } : item));
  return isPlain(value) ? { ...value } : value;
}

/** What puts components around the measured one, and what they add to its context. */
async function surroundingsOf({ setup, providers }: SvelteHarness) {
  const around: [component: Any, props?: object][] = setup?.default ? [[setup.default]] : [];
  await setup?.setup?.();
  const context = new Map<unknown, unknown>(setup?.context);
  for (const provide of providers) provide(context, (...one) => around.push(one));
  return { around, context };
}

/** Mounts into the root, or before an anchor in it; a view that fails leaves nothing behind. */
const mounterOf =
  ({ flushSync, mount, unmount }: Any, root: HTMLElement) =>
  (view: Any, options: { anchor?: Node; context: Map<unknown, unknown>; props: object }) => {
    const parent = options.anchor?.parentNode ?? root;
    const before = [...parent.childNodes];
    let instance: unknown;
    withContexts(options.context, () => {
      try {
        instance = mount(view, { target: root, ...options });
        flushSync();
      } catch (error) {
        if (instance) unmount(instance);
        parent.replaceChildren(...before);
        throw error;
      }
    });
    return instance;
  };

/** The props as a parent hands them over, each one a signal. */
function signalled(signal: SvelteHarness["signal"], { $$slots, ...named }: Record<string, unknown>) {
  const change = (next: object) => void Object.assign(props, next);
  const values = Object.entries({ ...named, ...controlledProps(named, change) });
  const props = Object.defineProperties(
    // As a parent hands over what is between its tags.
    { $$slots: { ...($$slots as object), ...(named.children ? { default: true } : {}) } } as Record<string, unknown>,
    Object.fromEntries(values.map(([name, value]) => [name, signal(value)])),
  );
  return props;
}

/** The one view on the page, which `place` says where to put: shown anew, given other data or taken away. */
function viewOn(
  { svelte, signal }: SvelteHarness,
  mounted: ReturnType<typeof mounterOf>,
  place: () => { anchor?: Node; context: Map<unknown, unknown> },
) {
  const { flushSync, unmount } = svelte;
  let shown: { index: number; instance: unknown; props: Record<string, unknown> } | undefined;
  const dataOf = () => Object.entries(shown?.props ?? {}).filter(([key, value]) => key !== "$$slots" && isData(value));
  const clear = () => {
    if (shown) unmount(shown.instance);
    shown = undefined;
    flushSync();
  };
  return {
    clear,
    show(index: number, view: Any, given: Record<string, unknown>) {
      clear();
      const props = signalled(signal, given);
      shown = { index, props, instance: mounted(view, { ...place(), props }) };
    },
    /** Gives the scene that is shown another size in place; false when another one is. */
    resized(index: number, key: string, value: unknown) {
      if (shown?.index !== index) return false;
      shown.props[key] = value;
      flushSync();
      return true;
    },
    // A parent never runs a component again, so only new data makes it do something.
    update() {
      for (const [key, value] of dataOf()) shown!.props[key] = changed(value);
      flushSync();
    },
    hasUpdate: () => dataOf().length > 0,
  };
}

/** A snippet, which is also what a component is to whoever renders it. */
const snippetsOf =
  (createRawSnippet: Any) =>
  (tag: string, attributes: object | null, child: Any = "") => {
    const written = Object.entries(attributes ?? {}).map(([name, value]) => ` ${name}="${value}"`);
    const html = `<${tag}${written.join("")}>${child.html ?? child}</${tag}>`;
    return Object.assign(
      createRawSnippet(() => ({ render: () => html })),
      { html },
    );
  };

function handlersOf(target: Element): [string, Function][] {
  // Until 5.5x each was a field like `__click`, with what it is called with behind it.
  const fields = Object.entries(target)
    .filter(([name]) => name.startsWith("__"))
    .map(([name, value]) => [name.slice(2), [value].flat()[0]] as const);
  const symbol = Object.getOwnPropertySymbols(target).find(({ description }) => description === "events");
  const all = [...fields, ...Object.entries((symbol && Reflect.get(target, symbol)) || {})];
  return all.filter((one): one is [string, Function] => typeof one[1] === "function");
}

export async function start(harness: SvelteHarness): Promise<void> {
  const { Frame, svelte } = harness;
  const fps = window.__fps;
  const component = harness.module.default;
  fps.measured = component;
  listScenes(harness, (sidecar) => typeof sidecar === "function");

  const { around, context } = await surroundingsOf(harness);
  const root = document.getElementById("root") as HTMLElement;
  // Svelte listens on the document as well, which is enough: here it would look as if every element reacted.
  root.addEventListener = () => {};
  let inside: { anchor?: Node; context: typeof context } = { context };
  const place = (anchor: Node, contexts: typeof context) => void (inside = { anchor, context: contexts });
  const mounted = mounterOf(svelte, root);
  if (around.length) mounted(Frame, { context, props: { around, place } });
  const view = viewOn(harness, mounted, () => inside);

  const methods = sceneMethods(snippetsOf(svelte.createRawSnippet), harness.libraries);
  fps.adapter = {
    ...methods,
    addScenes(source, fallbacks) {
      // Icons are written as functions of their props, as other frameworks have them.
      const icons = source.replaceAll("(p) => h(", "h(").replaceAll("className: p.className", 'class: ""');
      methods.addScenes(icons, fallbacks);
    },
    render(index, size) {
      const scene = fps.scenes[index];
      const { view: own, props = {} } = scene ?? {};
      const sized = size ? resize(props, size.key, size.count) : props;
      if (size && view.resized(index, size.key, sized[size.key])) return;
      if (scene) view.show(index, own ?? component, own ? {} : sized);
      else view.clear();
    },
    update: view.update,
    hasUpdate: view.hasUpdate,
    unmount: view.clear,
    tree: () => elementTree(root),
    handlers: handlersOf,
  };
}
