import { readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";
import { angularApp, angularShell, appOf, filesNamed, moduleOf, polyfillsOf } from "../angular-app.js";
import { angularCompiler } from "../angular-compiler.js";
import { componentIn, inputsAsProps } from "../angular-props.js";
import { contentOf, posix, sourceFiles } from "../files.js";
import { silent } from "../made-up-data.js";
import type { BundleInput, Provider } from "../types.js";
import { ANGULAR } from "./facts.js";
import type { Framework, KnownProvider } from "./index.js";

const KNOWN: KnownProvider[] = [
  {
    when: /No provider (found )?for `?_?(ActivatedRoute|ChildrenOutletContexts)/,
    imports: `import { provideRouter as __router } from "@angular/router";`,
    wrap: `(add) => add(__router([]))`,
  },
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
  plugins: async (input): Promise<Plugin[]> => [await angularCompiler(input)],
  imports: `import * as core from "@angular/core"; import * as browser from "@angular/platform-browser"; import { APP_BASE_HREF } from "@angular/common";`,
  given: () => "core, browser, APP_BASE_HREF",
  propsOf(file, source, _, requested) {
    const component = componentIn(file, source, requested);
    const { template, templateUrl, exportName } = component;
    const html = template ?? contentOf(path.resolve(path.dirname(file), templateUrl ?? "")) ?? "";
    return { code: inputsAsProps(source, component, html), exportName };
  },
  h: "const h = (tag, props, text) => Object.assign(document.createElement(tag), props, { textContent: text });",
  known: KNOWN,
  arrange({ shells, providers, data }, input) {
    return [...providers, ...shells, ...data, ...declaring(input)];
  },
  shell: angularShell,
  styles(project) {
    const app = appOf(project);
    const importer = path.join(app?.base ?? project.root, "angular.json");
    return [...polyfillsOf(project), ...(app ? filesNamed(app, "styles") : [])].map((specifier) => ({
      specifier,
      importer,
    }));
  },
  words: {
    provide: (key, value) => `const providers = [{ provide: ${key}, useValue: ${value} }]`,
    install: "const providers = [ … ]",
    memo: "computed()",
    cleanup: "In ngOnDestroy,",
    lazy: "@defer { … }",
    once: (name) =>
      `The template calls ${name} on every change detection: keep the result in a computed() or a field, for a list one for all rows.`,
  },
};

/** A component without `imports` of its own gets what its template uses from the module that declares it. */
function declaring({ file, project, exportName }: BundleInput): Provider[] {
  const { name, isStandalone, node } = componentIn(file, readFileSync(file, "utf8"), exportName);
  if (isStandalone || /\bimports\s*:/.test(node.getText())) return [];
  const module = moduleOf(name, sourceFiles("**/*.ts", project.appRoot));
  return module && path.resolve(module) !== path.resolve(file)
    ? [silent(`import ${JSON.stringify(posix(module))};`, "() => {}")]
    : [];
}
