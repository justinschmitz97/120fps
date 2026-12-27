import { elementTree } from "./elements.js";
import { storyScenes } from "./react.js";
import { controlledProps, resize, sceneMethods } from "./scenes.js";
import type { Any, Harness } from "./state.js";

type Draw = () => unknown;

export interface SolidHarness extends Harness {
  solid: Any;
  render(code: Draw, root: Element): () => void;
  h: ReturnType<typeof elementsWith>;
  /** Each puts what it adds around what it is given. */
  providers: ((children: Draw) => Draw)[];
}

const SVG = /^(svg|g|path|circle|rect|line|poly\w+|ellipse|text|defs|use)$/;

/** Makes functions, like those of JSX: whoever shows one calls it, within the providers around that place, and gets elements of its own. */
export const elementsWith =
  (createComponent: Any) =>
  (type: Any, props: Record<string, unknown> | null, ...children: unknown[]): Draw =>
  () => {
    const inner = children.length > 1 ? children : children[0];
    if (typeof type === "function")
      return createComponent(type, { ...props, ...(children.length && { children: inner }) });
    const element = SVG.test(type)
      ? document.createElementNS("http://www.w3.org/2000/svg", type)
      : document.createElement(type);
    for (const [name, value] of Object.entries(props ?? {}))
      if (value !== undefined) element.setAttribute(name === "className" ? "class" : name, String(value));
    element.append(...children.map((child) => (typeof child === "function" ? child() : child)));
    return element;
  };

const isPlain = (value: unknown): value is object =>
  !!value && typeof value === "object" && !("at120fps" in value) && Object.getPrototypeOf(value) === Object.prototype;

/** As after `setRows(rows.with(0, { ...rows[0], … }))`: a list with a new first item, an object of its own. */
function changed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item, index) => (!index && isPlain(item) ? { ...item } : item));
  return isPlain(value) ? { ...value } : value;
}

export async function start(harness: SolidHarness): Promise<void> {
  const { solid, render, h, stories, setup, providers } = harness;
  const { createSignal, createComponent, createRoot } = solid;
  const fps = window.__fps;
  const component = harness.module[harness.exportName];
  if (typeof component !== "function" && !stories && !harness.sidecar) {
    const found = Object.keys(harness.module).filter((name) => typeof harness.module[name] === "function");
    throw new Error(`"${harness.exportName}" is not a component. This file exports: ${found.join(", ") || "none"}`);
  }
  fps.measured = component;

  let change = (_: (value: unknown) => unknown) => {};
  /** What a parent does that keeps each prop in a signal; around a value it is one more object, since functions mean something else to a signal. */
  function Controlled({ of, props }: { of: Any; props: Record<string, unknown> }) {
    const signals = Object.fromEntries(Object.entries(props).map(([key, value]) => [key, createSignal({ value })]));
    const set = (key: string, value: unknown) => signals[key]?.[1]({ value });
    change = (next) => {
      for (const [key, [read]] of Object.entries<Any>(signals)) {
        const { value } = solid.untrack(read);
        const other = next(value);
        if (other !== value) set(key, other);
      }
    };
    const getters = Object.entries<Any>(signals).map(([key, [read]]) => [
      key,
      { enumerable: true, configurable: true, get: () => read().value },
    ]);
    const handlers = controlledProps(props, (values) => {
      for (const [key, value] of Object.entries(values)) set(key, value);
    });
    const constant = Object.entries(handlers).map(([key, value]) => [key, { enumerable: true, value }]);
    return createComponent(of, Object.defineProperties({}, Object.fromEntries([...getters, ...constant])));
  }

  const sidecar = harness.sidecar?.default;
  if (typeof sidecar === "function") fps.scenes.push({ name: "sidecar", view: sidecar });
  else fps.overrides = sidecar;
  if (stories) fps.scenes.push(...(await storyScenes(h, stories, component, Controlled)));

  if (setup?.default) providers.push((children) => h(setup.default, null, children));
  await setup?.setup?.();
  const [shown, show] = createSignal({ draw: () => null });
  let isRunning = false;
  /** Solid 2 collects changes until then, Solid 1 makes them at once. */
  const finish = (work: () => void) => {
    try {
      work();
      solid.flush?.();
    } catch (error) {
      // What is left of the app does not follow its signals any more.
      isRunning = false;
      window.dispatchEvent(new ErrorEvent("error", { error }));
    }
  };
  let end = () => {};
  const display = (draw: Draw) =>
    finish(() => {
      show({ draw });
      if (isRunning) return;
      end();
      isRunning = true;
      const app = providers.reduceRight((inner, provide) => provide(inner), (() => shown().draw()) as Draw);
      end = render(() => app, document.querySelector("#root") as Element);
    });
  display(() => null);

  fps.adapter = {
    ...sceneMethods(h, harness.libraries, (hook) => createRoot(hook)),
    render(index, size) {
      const { view, props = {} } = fps.scenes[index] ?? {};
      const sized = size ? resize(props, size.key, size.count) : props;
      display(
        !fps.scenes[index]
          ? () => null
          : view
            ? h(view, null)
            : () => createComponent(Controlled, { of: component, props: sized }),
      );
    },
    update: () => finish(() => change(changed)),
    unmount: () => display(() => null),
    tree: () => elementTree(document.querySelector("#root") as Element),
    // Of an event that bubbles only the element knows, by its name: `$$click`, in Solid 2 `_$$click`.
    handlers: (target) =>
      Object.entries(target).flatMap(([name, handler]): [string, unknown][] => {
        const [, event] = /^_?\$\$([a-z]+)$/.exec(name) ?? [];
        return event && handler ? [[event, handler]] : [];
      }),
  };
}
