import { styleText } from "node:util";
import { REPEATED_STEP_MS } from "./limits.js";
import { wrap } from "./report.js";

export const toStdout = process.stdout.write.bind(process.stdout);
export const toStderr = process.stderr.write.bind(process.stderr);
export const print = (text: string) => (toStdout(`${text}\n`), 0);

const { isTTY = false } = process.stdout;
const isColored = styleText("bold", "", { stream: process.stdout }) !== "";
export const hasColor = () => isColored;

/** For people: at the width of their terminal. */
export function show(text: string): void {
  print(isTTY ? wrap(text, Math.max(40, process.stdout.columns)) : text);
}

/** Neither a person nor a build log: most likely a coding agent, which reads all of it when the run is over. */
export const isForAgent = !isTTY && !process.env.CI;

/** The project's own config files and plugins print what they like, Sass for example its deprecations. */
export function silenceOthers(): void {
  // To a terminal, Vite shows the progress of a slow build past this process.
  process.stdout.isTTY = false;
  process.stdout.write = process.stderr.write = (_text: unknown, encoding?: unknown, done = encoding) => {
    if (typeof done === "function") done();
    return true;
  };
}

let step = "";
// Without a terminal, a long step is named again, so that the run does not look stuck.
const beat = setInterval(() => step && toStderr(`${step}\n`), REPEATED_STEP_MS).unref();

/** `isNews`: worth a line of its own where lines cannot be replaced. */
export function status(text: string, isNews = false): void {
  // The step at the end tells more than the folders at the start.
  if (process.stderr.isTTY) return void toStderr(`\r\x1b[K${text.slice(1 - process.stderr.columns)}`);
  step = text;
  if (!isNews) return;
  toStderr(`${text}\n`);
  beat.refresh();
}
