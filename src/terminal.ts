import { styleText } from "node:util";
import { wrap } from "./report.js";

export const toStdout = process.stdout.write.bind(process.stdout);
export const toStderr = process.stderr.write.bind(process.stderr);
export const print = (text: string) => (toStdout(`${text}\n`), 0);

/** For people: at the width of their terminal. */
export function show(text: string): void {
  const { isTTY, columns } = process.stdout;
  print(isTTY ? wrap(text, Math.max(40, columns)) : text);
}

/** Neither a person nor a build log: most likely a coding agent, which reads all of it when the run is over. */
export const isForAgent = !process.stdout.isTTY && !process.env.CI;

export const hasColor = () => styleText("bold", "", { stream: process.stdout }) !== "";

/** The project's own config files and plugins print what they like, Sass for example its deprecations. */
export function silenceOthers(): void {
  process.stdout.write = process.stderr.write = (_text: unknown, encoding?: unknown, done = encoding) => {
    if (typeof done === "function") done();
    return true;
  };
}

let step = "";
// Without a terminal, a long step is named again, so that the run does not look stuck.
const beat = setInterval(() => step && toStderr(`${step}\n`), isForAgent ? 20_000 : 4500).unref();

/** `isNews`: worth a line of its own where lines cannot be replaced. */
export function status(text: string, isNews = false): void {
  // The step at the end tells more than the folders at the start.
  if (process.stderr.isTTY) return void toStderr(`\r\x1b[K${text.slice(1 - process.stderr.columns)}`);
  step = text;
  if (!isNews) return;
  toStderr(`${text}\n`);
  beat.refresh();
}
