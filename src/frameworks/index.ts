import type { Plugin, UserConfig } from "vite";
import type { AppFile } from "../app-shell.js";
import type { Stage } from "../browser.js";
import type { HotFunction, Named } from "../profile.js";
import type { Component } from "../renders.js";
import type { Bundle, BundleInput, Import, Location, Project, Provider } from "../types.js";
import type { OwnConfig } from "../user-config.js";
import type { Facts } from "./facts.js";
import { angular } from "./angular.js";
import { lit } from "./lit.js";
import { preact } from "./preact.js";
import { react } from "./react.js";
import { solid } from "./solid.js";
import { svelte } from "./svelte.js";
import { vue } from "./vue.js";

/** All that 120fps knows of one framework; the browser's half is in `runtime/<id>.ts`. */
export interface Framework extends Facts {
  /** Libraries write it into their names: `@tanstack/<id>-query`. */
  id: string;
  /** As messages write it. */
  name: string;
  /** An import of one or a dependency names the framework, see `SAYS_NOTHING`; the first has to be installed. */
  packages: [string, ...string[]];
  /** The first major version of that package which works here. */
  oldest?: number;
  /** The call that starts an app. */
  mounts: RegExp;
  /** Files around whatever page is open, which are empty without one, and what those pages are called from there. */
  layouts: [layout: RegExp, pages: RegExp][];
  /** Vite options that the project's own ones go over; of `build` only `rollupOptions`. */
  config?: UserConfig;
  /** Its compiler: none when the project's own plugins bring it, else the project's or ours, else a UserError that says what to install. */
  plugins?(input: BundleInput, own: OwnConfig, notes: string[]): Promise<Plugin[]>;
  /** What the entry of the page imports for `start()` of its runtime and for the code of the providers. */
  imports: string;
  /** The names of these that `start()` gets next to the common ones, as fields of an object. */
  given(project: Project): string;
  /** For a file whose component is no function with the props as its parameter: TypeScript that declares it as a function `PROPS`, and which export is mounted. */
  propsOf?(
    file: string,
    source: string,
    project: Project,
    requested?: string,
  ): { code: string; exportName: string } | undefined;
  /** For a framework without JSX: the line that gives the user's own file `h(tag, props, child)`. */
  h?: string;
  /** Providers that need nothing from the app, by the error that asks for them; its words TEXTS, PATH, ROUTES and LOADED get their values. */
  known: KnownProvider[];
  /** All that goes around the component, in the order its runtime wants, with what every app has: router, translations. */
  arrange?(given: Record<"shells" | "providers" | "data", Provider[]>, input: BundleInput): Provider[];
  /** The parent that a part asks for by an error, when the project or a library has it. */
  parentOf?(message: string, input: BundleInput, at?: Location): Provider | undefined;
  /** What an error names that nobody provides. */
  asksFor?(message: string, input: BundleInput): { key: string; file?: string } | undefined;
  /** What this file of the app puts around its pages: a script that exports `__wrap` as a provider, or for a file with markup another one with a slot. */
  shell?(file: AppFile, project: Project): string | undefined;
  /** The folder of the app that shows this file, where that is not the one with the package.json. */
  appRoot?(file: string, workspace: string): string | undefined;
  /** Folders and files that the app serves beside its public folder, and at which address. */
  served?(project: Project): { from: string; at: string }[];
  /** The file that starts the app, where a setting names it. */
  entry?(project: Project): string | undefined;
  /** Besides the app's entry and what that imports, the files around this one in the app, outermost first. */
  layoutsOf?(file: string, project: Project): string[];
  /** Global styles that no import names. */
  styles?(project: Project): Import[];
  /** Where the loop is that draws the rows `<tag>`, for a page that only has elements and no components. */
  findRow?(bundle: Bundle, tag: string): { at: Location } | undefined;
  /** Its files that answer when code reads a reactive value: their time counts for the function that reads. */
  reads?: RegExp;
  /** What a function is, by the name of the call or option that holds it: effect, computed, setup, watcher, callback. */
  kinds?: [holder: RegExp, kind: string][];
  /** The methods of a component's class that an update calls beside `render()`. */
  updates?: RegExp;
  /** Throws for a version that had another name, which `oldest` cannot tell. */
  checkVersion?(root: string, dependencies: Project["dependencies"]): void;
  /** For a function in a profile that only the compiler's output has, which starts there at `place`: `asset:line`. */
  describe?(name: string, at: Location, bundle: Bundle, place: string): Named | undefined;
  /** For a slow function whose code shows no reason; `line`: where most of its time goes. */
  advise?(stage: Stage, hot: HotFunction, metric: string, line: string): string | undefined;
  /** For a component that got new values which look like the old ones, where props are not written as in JSX: who passes them, where, and what to do. */
  adviseWaste?(
    stage: Stage,
    tag: string,
    keys: string[],
    parents: Component[],
  ): { by: string; at?: Location; fix: string } | undefined;
  /** Parts of messages. */
  words: {
    /** What a setup file exports to give a value to a context or an injection key. */
    provide(key: string, value: string, project: Project): string;
    /** What it exports to put a provider around the children, where they are more than a parameter. */
    around?(provider: string): string;
    /** What it exports to add something to the app, where a component around the children cannot do that. */
    install?: string;
    /** What it exports to make a tag known, where that takes more than an import. */
    register?(tag: string): string;
    /** What the update is, where a parent never renders again with the same props. */
    update?: string;
    /** What keeps a computed value, after "in a". */
    memo: string;
    /** Where to end what a component starts, before "call …" or "remove …". */
    cleanup: string;
    /** For parts of a package that take the time and are not found in the markup by their names. */
    fewer?(names: string[]): string;
    /** What loads a component late, after "load that with". */
    lazy: string;
    /** For a function that rendering calls every time. */
    once(name: string): string;
    /** How a component is not rendered again for the same props, for a runtime that records renders. */
    skip?(name: string): string;
  };
}

export type KnownProvider = Omit<Provider, "from"> & { when: RegExp };

/** The first one that a project depends on counts for a file that says nothing itself. */
export const FRAMEWORKS: Framework[] = [react, vue, preact, lit, solid, svelte, angular];
