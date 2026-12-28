import type { Framework } from "./frameworks/index.js";
import type { DEFAULT_BUDGETS } from "./limits.js";

/** The one of the project, or the one that comes with 120fps. */
export type Vite = typeof import("vite");

export type Budgets = typeof DEFAULT_BUDGETS;

export type MetricKind = keyof Budgets;

export interface Metric {
  name: string;
  kind: MetricKind;
  total: number;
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
  metric: string;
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
  /** What the update is; absent when the parent rendered again with the same props. */
  update?: string;
  scaling?: Scaling;
  findings: Finding[];
  /** Controls that were found, but not measured. */
  untried: { control: string; reason: string }[];
  notes: string[];
  /** Those of the page that got no answer or a made-up one, in full. */
  requests: string[];
  next: string[];
  error?: { kind?: ErrorKind; message: string; at?: Location; fix?: string };
}

/** `usage`: the command; `setup`: browser or installation; `build`: does not compile; `render`: throws or shows nothing; `internal`: a bug of 120fps. */
type ErrorKind = "usage" | "setup" | "build" | "render" | "hang" | "internal";

/** Something the reader can fix, so it is shown without a stack trace. */
export class UserError extends Error {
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

export interface Project {
  /** The nearest directory with a package.json or a config of its own. */
  root: string;
  /** Where index.html lies: Vite's `root`, which bundle() sets once it has loaded the config. */
  appRoot: string;
  /** Topmost package.json that still belongs to the same repository. */
  workspace: string;
  dependencies: Record<string, string>;
  framework: Framework;
  viteConfig?: string;
}

export interface Import {
  specifier: string;
  importer: string;
}

/** Contents at another git ref: undefined when unchanged since, null when the file did not exist. */
export interface OtherFiles {
  get(file: string): string | null | undefined;
  /** Where a moved file was, since that is what its old imports start from. */
  origin(file: string): string;
  /** Where most of it is new. */
  editedLine(file: string): number;
}

/** The files of the old version. */
export interface Overlay extends OtherFiles {
  /** The commit. */
  base: string;
  /** The same as bytes; nothing for a file that is new, not changed, or in Git LFS. */
  read(file: string): Buffer | undefined;
  /** The files that are different by now, also new ones. */
  changed: string[];
  /** The old code among them, for tools that search a whole project. */
  scripts(): { content: string; extension: string }[];
}

export interface BundleInput {
  file: string;
  exportName: string;
  project: Project;
  setup?: string;
  stories?: string;
  sidecar?: string;
  /** Stands for the sidecar of a set of parts. */
  together?: Together;
  /** What the made-up props take from packages and files of the project. */
  libraries: string[];
  providers: Provider[];
  /** What answers and fills its contexts and stores with made-up data, once it showed nothing without. */
  data?: Provider[];
  /** Its props are other values than the usual ones, with which it showed nothing. */
  isOther?: boolean;
  /** Values for variables nothing sets, used once the component did not load without them. */
  madeUp?: Record<string, string>;
  shell?: Map<string, string>;
  /** The translations that the app loads for all of its pages do not build. */
  withoutTexts?: boolean;
  /** What the page has on `<html>` and `<body>`; null to leave it out. */
  frame?: Frame | null;
  /** Readable error messages instead of production's error codes. */
  development?: boolean;
  /** The other side of `--vs`: file contents that replace the ones on disk. */
  overlay?: Overlay;
}

/** A module that writes on `<html>` and `<body>`; `without` says what is missing when it fails. */
export interface Frame {
  id: string;
  source: string;
  without?: string;
}

/** A scene that a file of the project, `from`, shows how to write. */
export interface Together {
  id: string;
  code: string;
  from: string;
  parts: string[];
}

export interface Provider {
  from: string;
  without?: string;
  imports: string;
  wrap: string;
  /** What it imports of a file that does not export it. */
  exposes?: { file: string; name: string };
  /** It has gone around the others a second time. */
  again?: boolean;
}

export interface Bundle {
  assets: Map<string, string | Uint8Array>;
  html: string;
  publicFile(name: string): Uint8Array | undefined;
  /** What the component itself pulls in: bytes per npm package or project file, what the project imports to get it, and whether it waits for that. */
  packages: Map<string, { bytes: number; through: string; isFirst: boolean }>;
  /** The same for two versions of which the browser gets the same. */
  fingerprint: string;
  /** Changed files that this build of the old version could only take as they are now. */
  missed: string[];
  /** The project's files among it, the measured one first. */
  files: string[];
  /** The project's stylesheets on the page, also partials and those that the app loads for all of it. */
  sheets: string[];
  notes: string[];
  /** The project file that pulls in Node's own modules. */
  serverFile?: string;
  locate(asset: string, line: number, column?: number): (Location & { external?: string }) | undefined;
  /** The file's text as this build saw it, empty when there is no such file. */
  sourceOf(file: string): string;
  framework: Project["framework"];
}
/** A finding before it is known whether it matters; without a place it is nothing the reader can change. */
export type Candidate = Omit<Finding, "metric">;
export interface Sample {
  total: number;
  script: number;
  layout: number;
  layouts: number;
  /** The device factor it was multiplied by. */
  factor?: number;
  /** How often the device had shown its speed before it. */
  pacedAt?: number;
}
