import { fps } from "./state.js";

/** What a component throws is its text, so it must not read like lines of ours. */
function quote(text: string): string {
  const line = text
    .replace(/data:[^,\s]*;base64,[\w+/=]+/g, "data:…")
    .replace(/\s+/g, " ")
    .trim()
    .replaceAll('"', "'");
  return line && `"${line.length > 196 ? `${line.slice(0, 195)}…` : line}"`;
}

export function report(error: unknown, shown = quote): void {
  const { name, message, stack = "" } = error instanceof Error ? error : new Error(String(error));
  // A cleanup that aborts its request rejects it, since requests stay open here.
  if (/ResizeObserver loop/.test(message) || name === "AbortError") return;
  const afterAction = fps.calledAction && /undefined/.test(message);
  if (fps.errors.length < 20) fps.errors.push({ message: shown(message), stack, isLate: fps.isLate, afterAction });
}
window.addEventListener("error", (event) => report(event.error ?? event.message));
window.addEventListener("unhandledrejection", (event) => report(event.reason));

type Navigation = { navigationType: string; destination: { url: string; sameDocument: boolean } };
/** Without an action the component itself ends the page, over and over for a user. */
function reportEnd(what: string): void {
  if (fps.left !== undefined) fps.left = what;
  else report(new Error(`It ${what} by itself, so nobody could use it.`), String);
}
(window as unknown as { navigation: EventTarget }).navigation.addEventListener("navigate", (event) => {
  const { navigationType, destination } = event as Event & Navigation;
  if (navigationType === "reload") reportEnd("reloads the page");
  else if (!destination.sameDocument) reportEnd(`leads to ${destination.url.replace(origin, "")}`);
});
const quiet = { open: () => null, alert() {}, print() {}, confirm: () => true, prompt: () => "" };
Object.assign(window, quiet, { close: () => reportEnd("closes the window"), process: { env: {}, browser: true } });
