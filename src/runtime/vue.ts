import { controlledProps, resize, sceneMethods, storiesOf } from "./scenes.js";
import type { Any, Harness } from "./state.js";

export interface VueHarness extends Harness {
  vue: Any;
  /** Nuxt, and some other apps, have `<Suspense>` around every page, so the children that await are there too. */
  isSuspended: boolean;
  /** Each adds to the app, or puts a component around the measured one. */
  providers: ((app: Any, surround: (component: Any, props?: object) => void) => void)[];
}

export async function start(harness: VueHarness): Promise<void> {
  const { createApp, h, shallowRef, Suspense } = harness.vue;
  const fps = window.__fps;
  const component = harness.module[harness.exportName] ?? harness.module.default;
  if (!component) throw new Error("this file has no default export to mount");
  fps.measured = component;

  const sidecar = harness.sidecar?.default;
  if (sidecar?.setup || sidecar?.render) fps.scenes.push({ name: "sidecar", view: sidecar });
  else fps.overrides = sidecar;
  for (const { name, story, meta } of storiesOf(harness.stories))
    fps.scenes.push({ name, props: { ...meta.args, ...story.args } });

  const around: [component: Any, props?: object][] = harness.setup?.default ? [[harness.setup.default]] : [];
  await harness.setup?.setup?.();
  const tick = shallowRef(0);
  // The app and its plugins stay, so that they are not part of the scene's cost.
  const shown = shallowRef(() => null);
  const draw = ([outermost, ...others] = around): Any =>
    outermost ? h(outermost[0], outermost[1], { default: () => draw(others) }) : shown.value();
  const app = createApp({ render: () => (void tick.value, draw()) });
  app.config.errorHandler = (error: unknown) => window.dispatchEvent(new ErrorEvent("error", { error }));
  for (const install of harness.providers) install(app, (...surrounding) => around.push(surrounding));
  const isAsync = component.setup?.constructor.name === "AsyncFunction";
  // With it nothing shows until everything in it that awaits is done, without it none of that ever does.
  const hold = { isPending: false, isGivenUp: false };
  const onPending = () => (hold.isPending = true);
  const onResolve = () => (hold.isPending = false);
  if (harness.isSuspended || isAsync)
    around.push([
      (_: object, { slots }: Any) => (hold.isGivenUp ? slots.default() : h(Suspense, { onPending, onResolve }, slots)),
    ]);
  app.mount("#root");

  fps.adapter = {
    ...sceneMethods(h, harness.libraries),
    render(index, size) {
      const scene = fps.scenes[index];
      if (!scene) return;
      const { "v-slots": slots, ...props } = scene.props ?? {};
      const sized = size ? resize(props, size.key, size.count) : props;
      const model = shallowRef({});
      const change = (next: object) => (model.value = { ...model.value, ...next });
      const handlers = controlledProps(sized, change);
      for (const key of Object.keys(sized)) handlers[`onUpdate:${key}`] = (value: unknown) => change({ [key]: value });
      shown.value = () =>
        scene.view
          ? h(scene.view)
          : // Stable, like the slots of a template: a parent that renders again must not force them to.
            h(component, { ...sized, ...handlers, ...model.value }, slots && { ...slots, $stable: true });
    },
    update: () => void tick.value++,
    isHeld: () => hold.isPending,
    letGo() {
      // It shows nothing of its own without.
      if (isAsync || !hold.isPending) return;
      Object.assign(hold, { isPending: false, isGivenUp: true });
      tick.value++;
    },
    unmount() {
      hold.isPending = false;
      shown.value = () => null;
    },
  };
}
