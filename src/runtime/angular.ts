import { elementTree } from "./elements.js";
import { resize, sceneMethods, storiesOf } from "./scenes.js";
import type { Any, Harness } from "./state.js";

export interface AngularHarness extends Harness {
  core: Any;
  browser: Any;
  APP_BASE_HREF: unknown;
  /** Each adds to what the app provides. */
  providers: ((add: (...providers: unknown[]) => void) => void)[];
}

export async function start(harness: AngularHarness): Promise<void> {
  const { core, setup } = harness;
  const fps = window.__fps;
  const component = harness.module.default;
  fps.measured = component;

  const sidecar = harness.sidecar?.default;
  if (sidecar?.ɵcmp) fps.scenes.push({ name: "sidecar", view: sidecar });
  else fps.overrides = sidecar;
  for (const { name, story, meta } of storiesOf(harness.stories))
    fps.scenes.push({ name, props: { ...meta.args, ...story.args } });

  const hasZone = "Zone" in globalThis;
  const withoutZone = core.provideZonelessChangeDetection ?? core.provideExperimentalZonelessChangeDetection;
  const providers: unknown[] = [
    { provide: harness.APP_BASE_HREF, useValue: "/" },
    hasZone ? core.provideZoneChangeDetection() : withoutZone(),
  ];
  for (const provide of harness.providers) provide((...more) => void providers.push(...more));
  await setup?.setup?.();
  const handleError = (error: unknown) => window.dispatchEvent(new ErrorEvent("error", { error }));
  providers.push(...(setup?.providers ?? []), { provide: core.ErrorHandler, useValue: { handleError } });
  const app = await harness.browser.createApplication({ providers });
  const zone = app.injector.get(core.NgZone);

  const root = document.getElementById("root") as HTMLElement;
  let shown: { index: number; ref: Any } | undefined;
  /** As in the app: with Zone.js, Angular looks for changes as soon as the zone is left. */
  const act = (work: () => void) => {
    zone.run(work);
    if (!(zone instanceof core.NgZone) || zone.hasPendingMicrotasks) app.tick();
  };
  const clear = () => {
    if (!shown) return;
    const { ref } = shown;
    shown = undefined;
    act(() => {
      app.detachView(ref.hostView);
      ref.destroy();
    });
  };
  const show = (index: number, view: Any, { children, ...props }: Record<string, unknown>) =>
    act(() => {
      const { inputs, outputs, ngContentSelectors } = core.reflectComponentType(view);
      const content = ngContentSelectors.map((selector: string) =>
        children && selector === "*" ? [(children as Node).cloneNode(true)] : [],
      );
      const ref = core.createComponent(view, { environmentInjector: app.injector, projectableNodes: content });
      const known = Object.entries(props).filter(([name]) => inputs.some((one: Any) => one.templateName === name));
      for (const [name, value] of known) {
        ref.setInput(name, value);
        // The parent holds the state of `[(value)]`.
        const change = outputs.find((one: Any) => one.templateName === `${name}Change`);
        if (change) ref.instance[change.propName].subscribe((next: unknown) => ref.setInput(name, next));
      }
      root.append(ref.location.nativeElement);
      app.attachView(ref.hostView);
      shown = { index, ref };
    });

  const h = (tag: string, props: object | null, text = "") =>
    Object.assign(document.createElement(tag), props, { textContent: text });
  fps.adapter = {
    ...sceneMethods(h, harness.libraries),
    render(index, size) {
      const scene = fps.scenes[index];
      const { view, props = {} } = scene ?? {};
      const sized = size ? resize(props, size.key, size.count) : props;
      if (shown?.index === index && size) {
        const { ref } = shown;
        return act(() => ref.setInput(size.key, sized[size.key]));
      }
      clear();
      if (scene) show(index, view ?? component, view ? {} : sized);
    },
    // What a click elsewhere in the app does.
    update: () => act(() => shown?.ref.changeDetectorRef.markForCheck()),
    unmount: clear,
    tree: () => elementTree(root),
  };
}
