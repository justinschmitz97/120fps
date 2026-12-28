// The first of the scripts in `pageScript` of stage.ts: they run in the page before any other, all in one scope.
// Modules and components of a project, whose types nobody knows here.
export type Any = any;

export interface RenderRecord {
  type: number;
  name: string;
  /** Why it rendered although nothing it shows can have changed. */
  wasted?: "parent" | "identity" | "context";
  keys: string[];
  isMemo: boolean;
  /** The components around it, the nearest first, or the one that provides the context it reads. */
  parents: number[];
  /** Components and elements rendered by this one and, when it is the topmost wasted one, by all below it. */
  weight: number;
}

export interface Rebuilt extends Pick<RenderRecord, "type" | "parents" | "weight"> {
  /** What it shows was in another place before. */
  isMoved?: boolean;
}

export interface Commit {
  renders: RenderRecord[];
  /** With the code of the component's effects that ran right before. */
  setState: { type: number; effects: string[] }[];
  remounted: Rebuilt[];
  /** Mounted anew although the same data was on screen: its key changed. */
  rekeyed: Rebuilt[];
  /** Its effects set state, so another commit follows right away. */
  causesNext: boolean;
  weight: number;
  rerendered: number;
  /** Milliseconds since the one before was done, without those of the recording. */
  ms: number;
}

export interface Scene {
  name: string;
  props?: Record<string, unknown>;
  /** Draws the scene when it is more than the component with props. */
  view?: unknown;
}

/** What `start()` of every runtime gets, next to what its framework gives it. */
export interface Harness {
  /** With the component as `exportName`, or as its default export. */
  module: Record<string, Any>;
  exportName: string;
  stories?: Record<string, Any>;
  sidecar?: Record<string, Any>;
  setup?: Record<string, Any>;
  libraries: Record<string, unknown>;
  /** What the providers' code comes to, the outermost first. Only this runtime calls them. */
  providers: Any[];
}

export type Size = { key: string; count: number };

/** With the fields of a vnode. */
export interface PageNode {
  /** The name of an element, or the function or class of a component. */
  type: unknown;
  props?: object;
  /** `null` for an item of a list that should have one. */
  key?: unknown;
  children: PageNode[];
  /** The element of the page. */
  el?: Element;
}

export interface Adapter {
  /** Builds scenes from the JS source the props synthesizer emits; the first `fallbacks` are attempts at the same thing. */
  addScenes(source: string, fallbacks: number): void;
  scaleKey(scene: number): string | undefined;
  given(scene: number): Record<string, unknown> | undefined;
  gaps(): {
    waitsFor: string[];
    awaits: string[];
    hasOthers: boolean;
    empty: string[];
    lists: { empty: number; filled: number };
  };
  /** Whether nothing shows until something in it that awaits is done. */
  isHeld?(): boolean;
  /** Shows the rest without what is not done yet. */
  letGo?(): void;
  /** What is on the page, for the largest parts and the longest list. Of React and of what keeps its vnode on the root that is known. */
  tree?(): PageNode;
  /** Handlers of an element that listeners on it do not show; those of React are known. */
  handlers?(target: object): [name: string, handler: unknown][];
  /** Whether listeners of this element may be those that the framework adds on behalf of others. */
  isDelegate?(target: object): boolean;
  /** `size`: with this list prop (or count) at another size. */
  render(scene: number, size?: Size): void;
  update(): void;
  /** Whether an update has anything to change in what is shown; absent when it always runs. */
  hasUpdate?(): boolean;
  unmount(): void;
}

export interface State {
  /** `isLate`: nothing was on the page any more. `afterAction`: maybe only since a stand-in returned nothing. */
  errors: { message: string; stack: string; isLate: boolean; afterAction?: boolean }[];
  /** A stand-in for a server action has returned nothing since the last look at the errors. */
  calledAction?: boolean;
  isLate: boolean;
  /** The names of the data that is made up here; absent when none is. */
  madeUp?: Set<string>;
  notes: string[];
  /** The requests that got a made-up answer. */
  asked: Set<string>;
  ready: boolean;
  /** Whether the app gets every frame, or only those that a step waits for. */
  isLive: boolean;
  /** How the action under way left the page, like `leads to /cart`; empty when it did not. */
  left?: string;
  scenes: Scene[];
  /** Props from a sidecar; what it leaves out is made up. */
  overrides?: Record<string, unknown>;
  /** The measured component itself; renders above it belong to the harness. */
  measured: Function | null;
  adapter: Adapter;
  types: Function[];
  commits: Commit[] | null;
  /** Intervals and global listeners that were not taken back yet, each with its kind and the stack that started it. */
  handles: Map<unknown, string> | null;
  /** What is due and how often it ran, by what started it; only while looking for what keeps running. */
  timers: { runs: Record<string, number>; stopped: string[]; due: Record<string, string> };
}

const start: Omit<State, "adapter"> = {
  errors: [],
  notes: [],
  asked: new Set(),
  scenes: [],
  types: [],
  commits: null,
  handles: null,
  timers: { runs: {}, stopped: [], due: {} },
  measured: null,
  ready: false,
  isLive: true,
  isLate: false,
};
// The bundle brings the adapter along before anything asks for it.
export const fps = start as State;
