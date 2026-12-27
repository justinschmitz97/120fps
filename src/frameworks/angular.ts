import path from "node:path";
import {
  angularApp,
  angularShell,
  appOf,
  assetsOf,
  entryOf,
  filesNamed,
  missingIn,
  modulesOf,
  polyfillsOf,
  routeTo,
  takesFrom,
} from "../angular-app.js";
import { angularPlugins } from "../angular-compiler.js";
import { componentIn, inputsAsProps, type AngularComponent } from "../angular-props.js";
import { captured, contentOf, filesIn, foldersUpTo, posix, sourceFiles } from "../files.js";
import { silent } from "../made-up-data.js";
import { packageDirectory } from "../packages.js";
import type { Bundle, BundleInput, Location, Provider } from "../types.js";
import { ANGULAR } from "./facts.js";
import type { Framework, KnownProvider } from "./index.js";

const KNOWN: KnownProvider[] = [
  {
    when: /No provider (found )?for `?_?HttpClient/,
    imports: `import { provideHttpClient as __http } from "@angular/common/http";`,
    wrap: `(add) => add(__http())`,
  },
  {
    when: /NG05105|synthetic (property|listener)/,
    imports: `import { provideAnimations as __animations } from "@angular/platform-browser/animations";`,
    wrap: `(add) => add(__animations())`,
  },
];

export const angular: Framework = {
  ...ANGULAR,
  id: "angular",
  name: "Angular",
  packages: ["@angular/core"],
  oldest: 17,
  mounts: /\bbootstrap(Application|Module)\s*\(/,
  layouts: [],
  appRoot: (file, workspace) => angularApp(path.dirname(file), workspace)?.folder,
  plugins: angularPlugins,
  imports: `import * as core from "@angular/core"; import * as browser from "@angular/platform-browser"; import { APP_BASE_HREF } from "@angular/common";`,
  given: () => "core, browser, APP_BASE_HREF",
  propsOf(file, source, _, requested) {
    const component = componentIn(file, source, requested);
    return { code: inputsAsProps(file, source, component), exportName: component.exportName };
  },
  h: "const h = (tag, props, text) => Object.assign(document.createElement(tag), props, { textContent: text });",
  known: KNOWN,
  arrange({ shells, providers, data }, input) {
    const { file, exportName, project } = input;
    const component = componentIn(file, readIn(input)(file), exportName);
    const routes = packageDirectory("@angular/router", project.root) ? [router(input, component.name)] : [];
    return [...routes, ...providers, ...shells, ...data, ...declaring(input, component)];
  },
  entry: entryOf,
  served(project) {
    const app = appOf(project);
    return app ? assetsOf(app) : [];
  },
  shell: angularShell,
  styles(project) {
    if (project.framework.id !== "angular") return [];
    const app = appOf(project);
    const importer = path.join(app?.base ?? project.root, "angular.json");
    const all = [...polyfillsOf(project), ...(app ? filesNamed(app, "styles") : [])];
    return all.map((specifier) => ({ specifier, importer }));
  },
  asksFor: missingIn,
  parentOf(message, input) {
    const { key, file, from, isService } = missingIn(message, input) ?? {};
    const module = file ? posix(file) : from;
    if (!key || !module || (file && !isService) || input.providers.some(({ from }) => from === key)) return;
    // Whoever opens a dialog gives it these.
    const isGiven = /(Ref|ActiveModal|ActiveOffcanvas)$/.test(key);
    const given = isGiven ? "standIn()" : isService ? "" : `any("data", 0, false)`;
    // A directive of a package belongs to an element, so here it would be an empty one.
    const service = file ? `add(__${key})` : `__${key}.ɵprov && add(__${key})`;
    return {
      from: key,
      imports: `import { ${key} as __${key} } from ${JSON.stringify(module)};`,
      wrap: `(add, { standIn, any }) => ${given ? `add({ provide: __${key}, useValue: ${given} })` : service}`,
      ...(given && { without: "what whoever opens it passes" }),
    };
  },
  findRow,
  // What holds others comes first.
  kinds: [
    [/^(computed|linkedSignal)$/, "computed"],
    [/^(effect|afterRenderEffect|after(Next|Every)?Render|ngAfter(View|Content)Init)$/, "effect"],
    [/^(constructor|ngOnInit)$/, "setup"],
  ],
  describe(name, at, { sourceOf }) {
    const base = path.basename(at.file);
    if (/_Template_.*_listener$/.test(name))
      return { name: `A handler in the template of ${base}`, at, kind: "callback" };
    if (/_Template$/.test(name)) return { name: `The template of ${base}`, at };
    const line = sourceOf(at.file).split("\n")[at.line - 1] ?? "";
    if (name === "<instance_members_initializer>")
      return { name: `The fields of a class in ${base}`, at, kind: "setup" };
    if (/^\s*constructor\b|\bclass \w/.test(line)) return { name: `The constructor of ${name}`, at, kind: "setup" };
  },
  advise(_, { name, hook }) {
    if (name.startsWith("The template"))
      return "Compute this once in a computed(), for all rows of a list: the template runs again on every change detection.";
    if (/\.(ngDoCheck|ngAfter(View|Content)Checked)$/.test(name))
      return "Angular calls it on every change detection, whatever changed: do this only where the value it needs is set, or in a computed().";
    if (hook === "setup")
      return "It runs before the component shows: move what is the same for every instance out of the class, and what can wait into afterNextRender().";
  },
  words: {
    provide: (key, value) => `const providers = [{ provide: ${key}, useValue: ${value} }]`,
    install: "const providers = [ … ]",
    memo: "computed()",
    cleanup: "In ngOnDestroy,",
    fewer: (names) => `Show fewer parts of ${names.join(", ")} at once, or only once they are in view or open.`,
    lazy: "@defer { … }",
    once: (name) =>
      `The template calls ${name} on every change detection: keep the result in a computed() or a field, for a list one for all rows.`,
  },
};

/** `<tr>` in an `@for` or with an `*ngFor`. */
function findRow({ files, sourceOf }: Bundle, tag: string, seen = [tag]): { at: Location } | undefined {
  for (const file of files) {
    const source = sourceOf(file);
    for (const { 0: element, index } of source.matchAll(new RegExp(`<${tag}(?=[\\s/>])[^>]*`, "g"))) {
      const loop = /\*ngFor\b/.test(element) ? index : enclosingLoop(source.slice(0, index));
      if (loop >= 0) return { at: { file, line: source.slice(0, loop).split("\n").length } };
      // The loop is around the component that has it.
      const code = file.endsWith(".html") ? sourceOf(file.replace(/html$/, "ts")) : source.slice(0, index);
      const owner = captured(code, /\bselector:\s*["'`]([\w-]+)/g).at(-1);
      const outer = owner && !seen.includes(owner) && findRow({ files, sourceOf } as Bundle, owner, [...seen, owner]);
      if (outer) return outer;
    }
  }
}

/** Where the last `@for` starts whose block is still open at the end of this text. */
function enclosingLoop(text: string): number {
  const loops = [...text.matchAll(/@for\s*\(/g)].reverse();
  const isOpen = ({ index }: { index: number }) => {
    const inside = text.slice(index);
    return inside.split("{").length > inside.split("}").length;
  };
  return loops.find(isOpen)?.index ?? -1;
}

/** As this version of the project has it, where null says that it does not have it yet. */
const readIn =
  ({ overlay }: BundleInput) =>
  (file: string) => {
    const old = overlay?.get(file);
    return (old === undefined ? contentOf(file) : old) ?? "";
  };

/** Nobody goes anywhere: a link that works in the app must not fail here, where its pages are missing. */
function router({ file, project }: BundleInput, name: string): Provider {
  const { url, params } = routeTo(file, name, project);
  const imports = `import { provideRouter as __routes, Router as __Router, UrlSegment as __Segment } from "@angular/router";`;
  const settle = `({ injector }) => {
    const router = injector.get(__Router), { root } = router.routerState;
    router.navigateByUrl = async () => true;
    const at = { url: ${JSON.stringify(url)}.map((part) => new __Segment(part, {})), params: ${JSON.stringify(params)} };
    for (const [name, value] of Object.entries(at)) root[name].next((root.snapshot[name] = value));
  }`;
  return silent(imports, `(add, { after }) => { add(__routes([])); after(${settle}); }`);
}

/** A component without `imports` of its own gets what its template uses from the module that declares it, most often in a folder around it. */
function declaring(input: BundleInput, { name, node }: AngularComponent): Provider[] {
  const { file, project, overlay } = input;
  if (/\bstandalone\s*:\s*true|\bimports\s*:/.test(node.getText())) return [];
  // Also one that is gone by now.
  const old = overlay?.changed.filter((one) => one.endsWith(".ts")) ?? [];
  const around = foldersUpTo(project.workspace, path.dirname(file)).flatMap((folder) => [
    ...filesIn(folder, "*.ts"),
    ...old.filter((one) => path.dirname(one) === folder),
  ]);
  const read = readIn(input);
  const isOwn = (module: string) => takesFrom(file, name, module, read(module));
  const near = modulesOf(name, [...around, ...old], read);
  const others = near.some(isOwn) ? [] : modulesOf(name, sourceFiles("**/*.ts", project.workspace), read);
  const modules = [...near, ...others];
  const module = modules.find(isOwn) ?? modules[0];
  return module && module !== file ? [silent(`import ${JSON.stringify(posix(module))};`, "() => {}")] : [];
}
