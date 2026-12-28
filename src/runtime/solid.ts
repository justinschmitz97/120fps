import { elementTree } from "./elements.js";
import { storyScenes } from "./react.js";
import { controlledProps, resize, sceneMethods } from "./scenes.js";
import type { Any, Harness } from "./state.js";

type Draw = () => unknown;

interface SolidHarness extends Harness {
  solid: Any;
  render(code: Draw, root: Element): () => void;
  h: ReturnType<typeof elementsWith>;
  /** Each puts what it adds around what it is given. */
  providers: ((children: Draw) => Draw)[];
}

const SVG = /^(svg|g|path|circle|rect|line|poly\w+|ellipse|text|defs|use)$/;

const drawn = (child: unknown) => (typeof child === "function" ? child() : child);

/** Makes functions, since a component has to be made within the providers around it, by whoever shows it. */
export const elementsWith =
  (createComponent: Any) =>
  (type: Any, props: Record<string, unknown> | null, ...children: unknown[]): Draw =>
  () => {
    if (typeof type === "function") {
      // As in compiled JSX. Given as a function, it would be made anew for each change of what it shows.
      const inner = { get: () => (children.length > 1 ? children.map(drawn) : drawn(children[0])), enumerable: true };
      return createComponent(type, Object.defineProperties({ ...props }, children.length ? { children: inner } : {}));
    }
    const element = SVG.test(type)
      ? document.createElementNS("http://www.w3.org/2000/svg", type)
      : document.createElement(type);
    for (const [name, value] of Object.entries(props ?? {}))
      if (value !== undefined) element.setAttribute(name === "className" ? "class" : name, String(value));
    element.append(...children.map(drawn));
    return element;
  };

const isPlain = (value: unknown): value is object =>
  !!value && typeof value === "object" && !("at120fps" in value) && Object.getPrototypeOf(value) === Object.prototype;

/** What an app changes most; other props are mostly the same functions, elements and switches all the time. */
const isData = (value: unknown) => /^(string|number)$/.test(typeof value) || Array.isArray(value) || isPlain(value);

/** As after `setRows(rows.with(0, { ...rows[0], … }))`: a list with a new first item, an object of its own. */
function changed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item, index) => (!index && isPlain(item) ? { ...item } : item));
  return isPlain(value) ? { ...value } : value;
}

function checkIsComponent({ module, exportName, stories, sidecar }: SolidHarness): void {
  if (typeof module[exportName] === "function" || stories || sidecar) return;
  const found = Object.keys(module).filter((name) => typeof module[name] === "function");
  throw new Error(`"${exportName}" is not a component. This file exports: ${found.join(", ") || "none"}`);
}

/** What a parent does that keeps each prop in a signal; `takes` gets how all the data is replaced, if there is any. */
const controlledBy = (solid: Any, takes: (change: (() => void) | undefined) => void) =>
  // Around a value the signal holds one more object, since functions mean something else to a signal.
  function Controlled({ of, props }: { of: Any; props: Record<string, unknown> }) {
    const signals = Object.fromEntries(
      Object.entries(props).map(([key, value]) => [key, solid.createSignal({ value })]),
    );
    const set = (key: string, value: unknown) => signals[key]?.[1]({ value });
    const valueOf = (key: string) => solid.untrack(signals[key]![0]).value;
    const data = Object.keys(props).filter((key) => isData(props[key]));
    const lists = data.filter((key) => typeof props[key] === "object");
    // A signal says nothing about a text that stays the same. Only where there is nothing else, it stands for a new one.
    const changing = lists.length ? lists : data;
    const setAll = () => changing.forEach((key) => set(key, changed(valueOf(key))));
    // Without it, Solid 1 runs what reads several of them once for each.
    takes(changing.length ? () => (solid.batch ? solid.batch(setAll) : setAll()) : undefined);
    const getters = Object.entries<Any>(signals).map(([key, [read]]) => [
      key,
      { enumerable: true, configurable: true, get: () => read().value },
    ]);
    const keep = (values: object) => Object.entries(values).forEach(([key, value]) => set(key, value));
    const handlers = controlledProps(props, keep, ["onChange", "onInput"]);
    const constant = Object.entries(handlers).map(([key, value]) => [key, { enumerable: true, value }]);
    return solid.createComponent(of, Object.defineProperties({}, Object.fromEntries([...getters, ...constant])));
  };

/** Solid 2 collects changes until then, Solid 1 makes them at once. */
function finish(solid: Any, work: () => void): void {
  try {
    work();
    solid.flush?.();
  } catch (error) {
    window.dispatchEvent(new ErrorEvent("error", { error }));
  }
}

/** The app on the page, within its providers, which is told what to draw. */
function appOf({ solid, render, providers }: SolidHarness): (draw: Draw) => void {
  const [shown, show] = solid.createSignal({ draw: () => null });
  let isRunning = false;
  let end = () => {};
  // What is left of the app does not follow its signals any more, and Solid 2 stops altogether.
  addEventListener("error", () => (isRunning = false));
  return (draw) =>
    finish(solid, () => {
      if (isRunning) return show({ draw });
      end();
      solid.resetErrorHalt?.();
      show({ draw });
      solid.flush?.();
      isRunning = true;
      const scene: Draw = () => solid.createMemo(() => solid.untrack(shown().draw));
      const app = providers.reduceRight((inner, provide) => provide(inner), scene);
      end = render(app, document.querySelector("#root") as Element);
    });
}

/** Of an event that bubbles only the element knows, by its name: `$$click`, in Solid 2 `_$$click`. */
const handlersOf = (target: Element) =>
  Object.entries(target).flatMap(([name, handler]): [string, unknown][] => {
    const [, event] = /^_?\$\$([a-z]+)$/.exec(name) ?? [];
    return event && handler ? [[event, handler]] : [];
  });

export async function start(harness: SolidHarness): Promise<void> {
  const { solid, h, stories, setup, providers } = harness;
  const fps = window.__fps;
  checkIsComponent(harness);
  const component = harness.module[harness.exportName];
  fps.measured = component;

  let change: (() => void) | undefined;
  const Controlled = controlledBy(solid, (given) => (change = given));
  const sidecar = harness.sidecar?.default;
  if (typeof sidecar === "function") fps.scenes.push({ name: "sidecar", view: sidecar });
  else fps.overrides = sidecar;
  if (stories) fps.scenes.push(...(await storyScenes(h, stories, component, Controlled)));

  if (setup?.default) providers.push((children) => h(setup.default, null, children));
  await setup?.setup?.();
  const app = appOf(harness);
  const display = (draw: Draw) => {
    change = undefined;
    app(draw);
  };
  display(() => null);

  fps.adapter = {
    ...sceneMethods(h, harness.libraries, (hook) => solid.createRoot(hook)),
    render(index, size) {
      const { view, props = {} } = fps.scenes[index] ?? {};
      const sized = size ? resize(props, size.key, size.count) : props;
      display(
        !fps.scenes[index]
          ? () => null
          : view
            ? h(view, null)
            : () => solid.createComponent(Controlled, { of: component, props: sized }),
      );
    },
    update: () => finish(solid, () => change?.()),
    hasUpdate: () => !!change,
    unmount: () => display(() => null),
    tree: () => elementTree(document.querySelector("#root") as Element),
    // The page's body for what a portal shows.
    isDelegate: (target) => target === document.body || (target as Element).id === "root",
    handlers: handlersOf,
  };
}
