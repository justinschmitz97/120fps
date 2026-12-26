import { controlledProps, resize, sceneMethods, storiesOf } from "./scenes.js";
import type { Scene } from "./state.js";

type Any = any;
type Module = Record<string, Any>;

export interface ReactHarness {
  React: Any;
  createRoot(container: Element): { render(node: unknown): void; unmount(): void };
  flushSync(work: () => void): void;
  module: Module;
  exportName: string;
  stories?: Module;
  sidecar?: Module;
  libraries: Record<string, unknown>;
  setup?: Module;
  /** Providers added after a first attempt failed without them, outermost first. */
  providers: ((children: unknown) => unknown)[];
}

const isComponent = (value: Any) => typeof value === "function" || (typeof value === "object" && !!value?.$$typeof);

function measuredIn({ module, exportName, stories, sidecar }: ReactHarness): Any {
  const exported = module[exportName];
  // A route of TanStack Router names its component in its options.
  const component = exported?.options?.component ?? exported;
  if (isComponent(component) || stories || sidecar) return component;
  const found = Object.keys(module).filter((name) => isComponent(module[name]));
  throw new Error(`"${exportName}" is not a component. This file exports: ${found.join(", ") || "none"}`);
}

/** Around a component it is the parent that keeps what the component reports as changed. */
const controlledBy = (React: Any) =>
  function Controlled({ of, props }: { of: Any; props: Record<string, unknown> }) {
    const [state, setState] = React.useState({});
    const [handlers] = React.useState(() =>
      controlledProps(props, (change) => setState((current: object) => ({ ...current, ...change }))),
    );
    return React.createElement(of, { ...props, ...handlers, ...state });
  };

/** Shows a node within the providers, which stay and are not part of its cost. */
function displayIn({ React, createRoot, providers }: ReactHarness): (node: unknown) => void {
  let root: ReturnType<typeof createRoot> | undefined;
  let show: ((node: unknown) => void) | undefined;
  function Slot({ first }: { first: unknown }) {
    const [node, setNode] = React.useState(first);
    React.useLayoutEffect(() => {
      show = setNode;
      return () => void (show = undefined);
    }, []);
    return node;
  }
  return (node) => {
    if (show) return show(node);
    // The first time, or after an error that no boundary caught, which empties the root.
    root?.unmount();
    root = createRoot(document.querySelector("#root") as Element);
    root.render(providers.reduceRight((inner, provide) => provide(inner), React.createElement(Slot, { first: node })));
  };
}

export async function start(harness: ReactHarness): Promise<void> {
  const { React, createRoot, flushSync, stories, setup } = harness;
  const h = React.createElement;
  const fps = window.__fps;
  const component = measuredIn(harness);
  let inner = component;
  while (inner && typeof inner === "object") inner = inner.type ?? inner.render;
  fps.measured = inner ?? null;

  const Controlled = controlledBy(React);
  const sidecar = harness.sidecar?.default;
  if (isComponent(sidecar)) fps.scenes.push({ name: "sidecar", view: sidecar });
  else fps.overrides = sidecar;
  if (stories) fps.scenes.push(...(await storyScenes(h, stories, component, Controlled)));

  if (setup?.default) harness.providers.push((node) => h(setup.default, null, node));
  await setup?.setup?.();
  const display = displayIn(harness);
  display(null);

  const use = (hook: () => unknown) => {
    let made: unknown;
    const root = createRoot(document.createElement("div"));
    flushSync(() => root.render(h(() => ((made = hook()), null))));
    root.unmount();
    return made;
  };
  let draw = () => {};
  fps.adapter = {
    ...sceneMethods(h, harness.libraries, use),
    render(index, size) {
      const scene = fps.scenes[index];
      const { view, props = {} } = scene ?? {};
      const sized = size ? resize(props, size.key, size.count) : props;
      draw = () => display(!scene ? null : view ? h(view) : h(Controlled, { of: component, props: sized }));
      draw();
    },
    update: () => draw(),
    // As after a click: at once with the cleanup, so that no timer finds the elements gone and the component alive.
    unmount: () => flushSync(() => display(null)),
  };
}

/** Component Story Format: args, render functions and decorators, as Storybook applies them. */
export function storyScenes(h: Any, stories: Module, component: Any, Controlled: Any): Promise<Scene[]> {
  const scenes = storiesOf(stories).map(async ({ name, story, meta }) => {
    const args = { ...meta.args, ...story.args };
    const render = story.render ?? (typeof story === "function" ? story : meta.render);
    const parameters = { ...meta.parameters, ...story.parameters };
    const context = { args, globals: {}, parameters, loaded: {}, viewMode: "story", name, id: name, title: meta.title };
    const loaders = [meta.loaders, story.loaders].flat().filter(Boolean);
    const loading = loaders.map(async (load) => void Object.assign(context.loaded, await load(context)));
    // Nobody answers a request here; the story then shows what it does without that data.
    await Promise.race([Promise.all(loading), new Promise((done) => setTimeout(done, 1000))]);
    const decorators = [story.decorators, meta.decorators].flat().filter(Boolean);
    const of = story.component ?? meta.component ?? component;
    if (!render && of === component && !decorators.length) return { name, props: args };
    const plain = render ? () => render(args, context) : () => h(Controlled, { of, props: args });
    const view = decorators.reduce((Inner, decorate) => () => decorate(Inner, context), plain);
    return { name, view, props: args };
  });
  return Promise.all(scenes);
}
