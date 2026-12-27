/** Main-thread milliseconds on the reference device (a mid-range phone): one long task, one frame at 120 fps, and what users still feel as instant. */
export const DEFAULT_BUDGETS = { mount: 50, update: 8, interaction: 100 };

export type Budgets = typeof DEFAULT_BUDGETS;

export type MetricKind = keyof Budgets;

export interface Metric {
  name: string;
  kind: MetricKind;
  /** Main-thread milliseconds on the reference device. */
  total: number;
  /** The part of it that is style and layout. */
  layout: number;
  /** The middle half of all rounds lies within this many milliseconds. */
  spread: number;
  budget: number;
  before?: number;
  change?: "faster" | "slower" | "same";
  /** Over budget or slower than before, see `toMetric`. */
  fails: boolean;
}

export interface Location {
  file: string;
  line: number;
}

export interface Finding {
  id:
    | "hot-function"
    | "wasted-renders"
    | "remount"
    | "cascade"
    | "large-dom"
    | "layout-thrash"
    | "style-injection"
    | "superlinear"
    | "leak"
    | "idle-work"
    | "heavy-import"
    | "hang"
    | "error";
  /** The one that `ms` belongs to. */
  metric: string;
  /** Other metrics with the same cause. */
  also?: string[];
  ms: number;
  title: string;
  fix: string;
  at?: Location;
  /** The function or package it is about, when its place is a line in there; only until findings are merged. */
  subject?: string;
  /** Next to an old version only; `worse`: new or dearer, in a file that did not change. */
  status?: "new" | "worse" | "remaining" | "fixed";
  /** For `worse`: what did change of the code it runs. */
  edited?: Location[];
}

export interface Scaling {
  prop: string;
  points: { count: number; ms: number }[];
  growth: "flat" | "linear" | "superlinear";
}

export interface Report {
  /** Of 120fps. */
  version: string;
  /** What the numbers depend on; `deviceFactor` turns times of this machine into those of a mid-range phone. */
  environment?: { browserVersion: string; deviceFactor: number; build: string; rounds: Record<MetricKind, number> };
  file: string;
  component: string;
  /** `skip`: there is nothing to measure, for example because it renders nothing on its own. */
  verdict: "pass" | "fail" | "skip" | "error";
  /** Where the props came from: a story, a sidecar file, or the component's types. */
  props: string;
  /** An excerpt of their values, at most a kilobyte; absent when the scene is a component of its own. */
  given?: Record<string, unknown>;
  scene: string;
  domNodes: number;
  metrics: Metric[];
  scaling?: Scaling;
  findings: Finding[];
  /** Controls that were found, but not measured. */
  untried: { control: string; reason: string }[];
  notes: string[];
  /** What to run after this. */
  next: string[];
  error?: { kind?: ErrorKind; message: string; at?: Location; fix?: string };
}

/** `usage`: the command; `setup`: browser or installation; `build`: does not compile; `render`: throws or shows nothing; `internal`: a bug of 120fps. */
export type ErrorKind = "usage" | "setup" | "build" | "render" | "hang" | "internal";

/** Something the reader can fix, so it is shown without a stack trace. */
export class UserError extends Error {
  /** The one that is missing. */
  file?: string;
  constructor(
    message: string,
    readonly details: { kind?: ErrorKind; at?: Location; fix?: string } = {},
  ) {
    super(message);
  }
}

/** Not a mistake: this file just has nothing that can be measured. */
export class NothingToMeasure extends UserError {}

export const ENDLESS_LOOP =
  "A loop in it never ends or does far too much: check when it stops and what it goes through.";
