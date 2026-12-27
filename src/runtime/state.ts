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

export type Rebuilt = Pick<RenderRecord, "type" | "parents" | "weight">;

export interface Commit {
  renders: RenderRecord[];
  /** With the code of the component's effects that ran right before. */
  setState: { type: number; effects: string[] }[];
  remounted: Rebuilt[];
  /** Mounted anew although the same data was on screen: its key changed. */
  rekeyed: Rebuilt[];
  /** Its effects set state, so another commit follows right away. */
  causesNext: boolean;
  /** Components and elements React created or rendered again. */
  weight: number;
  /** Those that were there before. */
  rerendered: number;
}

export interface Scene {
  name: string;
  props?: Record<string, unknown>;
  /** Draws the scene when it is more than the component with props. */
  view?: unknown;
}

export type Size = { key: string; count: number };

export interface Adapter {
  /** Builds scenes from the JS source the props synthesizer emits; the first `fallbacks` are attempts at the same thing. */
  addScenes(source: string, fallbacks: number): void;
  scaleKey(scene: number): string | undefined;
  /** An excerpt of the scene's props. */
  given(scene: number): Record<string, unknown> | undefined;
  /** What is missing next to the rest of the component. */
  gaps(): { waitsFor: string[]; hasOthers: boolean };
  /** `size`: with this list prop (or count) at another size. */
  render(scene: number, size?: Size): void;
  update(): void;
  unmount(): void;
}

/** What the page, the harness and the command line share. */
export interface State {
  /** `isLate`: nothing was on the page any more. `afterAction`: maybe only since a stand-in returned nothing. */
  errors: { message: string; stack: string; isLate: boolean; afterAction?: boolean }[];
  /** A stand-in for a server action has returned nothing since the last look at the errors. */
  calledAction?: boolean;
  isLate: boolean;
  notes: string[];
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
