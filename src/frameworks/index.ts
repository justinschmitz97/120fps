import { preact } from "./preact.js";
import { react } from "./react.js";
import { vue } from "./vue.js";

/** All that 120fps knows of one framework; the browser's half is in `runtime/<id>.ts`. */
export interface Framework {
  /** Libraries write it into their names: `@tanstack/<id>-query`. */
  id: string;
  /** As messages write it. */
  name: string;
  /** An import of one or a dependency names the framework; the first has to be installed. */
  packages: [string, ...string[]];
  /** The first major version of that package which works here. */
  oldest?: number;
  /** What its files with script and markup end with; components in `.tsx`, `.jsx` and `.js` with JSX are known. */
  ending?: string;
  /** What a `.ts` or `.js` file contains that holds a component without any JSX. */
  marks?: RegExp;
  /** The call that starts an app. */
  mounts: RegExp;
  /** Where an app starts, as globs, when no usual name like `src/main.ts` is there. */
  entries?: string[];
  /** Files around whatever page is open, which are empty without one, and what those pages are called from there. */
  layouts: [layout: RegExp, pages: RegExp][];
  /** The line that gives a file `h(tag, props, child)`. Without it, components are written in JSX. */
  h?: string;
}

/** The first one that a project depends on counts for a file that says nothing itself. */
export const FRAMEWORKS: Framework[] = [react, vue, preact];
