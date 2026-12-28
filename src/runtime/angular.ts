import { STARTED_AFTER_MS } from "../limits.js";
import { elementTree } from "./elements.js";
import { resize, sceneMethods, storiesOf } from "./scenes.js";
import type { Any, Harness } from "./state.js";
import { anyData } from "./values.js";

/** All of it can be called, and nothing ever happens. */
const standIn = (): unknown =>
  new Proxy(() => {}, {
    get(_, name) {
      if (name === Symbol.toPrimitive) return () => "";
      if (name === "then" || typeof name === "symbol") return;
      return name === "subscribe" ? () => ({ unsubscribe() {} }) : standIn();
    },
    apply: standIn,
  });

interface AngularHarness extends Harness {
  core: Any;
  browser: Any;
  APP_BASE_HREF: unknown;
  /** Each adds to what the app provides, or does something once the app is there. */
  providers: ((
    add: (...providers: unknown[]) => void,
    help: { after(use: (app: Any) => void): void; standIn: typeof standIn; any: typeof anyData },
  ) => void)[];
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

  const withoutZone =
    core.provideZonelessChangeDetection ??
    core.provideExperimentalZonelessChangeDetection ??
    core.ɵprovideZonelessChangeDetection;
  const providers: unknown[] = [
    { provide: harness.APP_BASE_HREF, useValue: "/" },
    // With Zone.js it depends on the version and on what the app provides.
    "Zone" in globalThis ? [] : withoutZone(),
  ];
  const late: ((app: Any) => void)[] = [];
  const after = (use: (app: Any) => void) => void late.push(use);
  for (const provide of harness.providers)
    provide((...more) => void providers.push(...more), { after, standIn, any: anyData });
  await setup?.setup?.();
  const handleError = (error: unknown) => window.dispatchEvent(new ErrorEvent("error", { error }));
  providers.push(...(setup?.providers ?? []), { provide: core.ErrorHandler, useValue: { handleError } });
  // Requests stay open here, and an app that waits for one would never start.
  const goOn = (injector: Any) => () => {
    const status = injector.get(core.ApplicationInitStatus);
    setTimeout(() => status.resolve(Object.assign(status, { done: true })), STARTED_AFTER_MS);
  };
  providers.push({ provide: core.APP_INITIALIZER, multi: true, useFactory: goOn, deps: [core.Injector] });
  const app = await harness.browser.createApplication({ providers });
  for (const use of late) use(app);
  const zone = app.injector.get(core.NgZone);

  const root = document.getElementById("root") as HTMLElement;
  let shown: { index: number; ref: Any } | undefined;
  /** As in the app: with Zone.js, Angular looks for changes as soon as the zone is left. */
  const act = (work: () => void) => {
    zone.run(work);
    if (!(zone instanceof core.NgZone)) app.tick();
  };
  const clear = () => {
    if (!shown) return;
    const { ref } = shown;
    shown = undefined;
    act(() => ref.destroy());
  };
  const show = (index: number, view: Any, { children, ...props }: Record<string, unknown>) =>
    act(() => {
      const { inputs, outputs, ngContentSelectors } = core.reflectComponentType(view);
      const content = ngContentSelectors.map((selector: string) =>
        children && selector === "*" ? [(children as Node).cloneNode(true)] : [],
      );
      const ref = core.createComponent(view, { environmentInjector: app.injector, projectableNodes: content });
      const passedOn = (view.ɵcmp.hostDirectives ?? []).flatMap((one: Any) => Object.values(one.inputs ?? {}));
      const names = [...inputs.map((one: Any) => one.templateName), ...passedOn];
      const known = Object.entries(props).filter(([name]) => names.includes(name));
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
    // Its own view: the reference of `ref` is that of the host around it, which skips an OnPush component.
    update: () => act(() => shown?.ref.injector.get(core.ChangeDetectorRef).markForCheck()),
    unmount: clear,
    tree: () => elementTree(root),
  };
}
