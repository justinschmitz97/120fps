import { SHORT_TEXT } from "../limits.js";
import { elementsIn, textOf } from "./shadow.js";
import { fps } from "./state.js";

/** Elements on the page; text without any element counts as one. */
export function domNodes(): number {
  const elements = elementsIn(document.body, ":not(script,style,link,template)").length - 1;
  return elements || Number(!!textOf(document.body).trim());
}

const WAITS = `[aria-busy="true"], [class*="skeleton" i], [class*="spinner" i], [role="progressbar"]:not([aria-valuenow])`;
// Vuetify keeps one in every field that has no height until something loads.
const has = (css: string, minWidth = 0) =>
  elementsIn(document, css).some((it) => {
    const { width, height } = it.getBoundingClientRect();
    return it.checkVisibility({ checkOpacity: true }) && height > 0 && width > minWidth;
  });

/** What says next to the rest of the component that something is yet to come. */
export function stillShows(): string | undefined {
  const lines = textOf(document.body)
    .split("\n")
    .map((line) => line.trim());
  const line = lines.find((line) => /^(loading|please wait)\b([\w ]{0,30}(…|\.{3})|)$/i.test(line));
  return line ? `"${line}"` : has(WAITS) ? "a spinner or skeleton" : undefined;
}

const DENIES =
  /^(access denied|you (do not|don.t) have (access|permission)\b[a-z' ]{0,40}|you are not (authori[sz]ed|allowed)\b[a-z' ]{0,40})[.!]?$/i;
const ASKS_TO_SIGN_IN =
  /^(please )?(sign|log) ?in (first|to (access|manage|leave|post|comment|reply)\b[a-z' ]{0,40})[.!]?$|^you (must|need to|have to) be (signed|logged) in\b[a-z' ]{0,40}[.!]?$/i;
/** Whether one sentence is all there is, at most with a button or link to sign in. */
function isOnlyText(sentence: RegExp, text: string): boolean {
  const signIn = /\s*\b(sign|log) ?in$/i;
  const others = elementsIn(
    document.body,
    "img, svg, canvas, video, audio, iframe, input, select, textarea, button, a",
  );
  const isSignIn = (one: Element) => /^(sign|log) ?in$/i.test(one.textContent.trim());
  return others.every(isSignIn) && sentence.test(others.length ? text.replace(signIn, "") : text);
}

/** What is there in place of the component as users see it; undefined when nothing seems to be missing. */
export function lacks(): string | undefined {
  const text = textOf(document.body).trim();
  // A single small one is the light next to something that is live.
  const isPulsing =
    has('[class*="animate-pulse"] > *, [class*="animate-pulse"] + [class*="animate-pulse"]') ||
    has('[class*="animate-pulse"]', 60);
  if (isOnlyText(/^fetching\b[\w ]{0,30}(…|\.{3})$/i, text)) return "a loading state";
  if (text.length < SHORT_TEXT.loading && (/^(loading|please wait)/i.test(text) || has(WAITS) || (!text && isPulsing)))
    return "a loading state";
  // A frame around the root is the app's.
  if (!text && !elementsIn(document.body, ":not(#root)").some(isPainted)) return "nothing";
  const isLogin =
    text.length < SHORT_TEXT.login && has('input[type="password"]') && /^((sign|log) ?in|login)$/im.test(text);
  if (!isLogin && (text.length > SHORT_TEXT.gate || has("input, select, textarea"))) return;
  const isGate = /^(sign|log) ?in$|\b(sign|log) ?in to (see|view|continue|use)\b|\b(not|must be) (signed|logged) in\b/i;
  if (isLogin || isGate.test(text) || isOnlyText(ASKS_TO_SIGN_IN, text))
    return "what it shows without a signed-in user";
  if (isOnlyText(DENIES, text)) return "its text for a user without access";
  const noData = /^(oops|something went|not found|(could not|couldn.t|failed to|unable to) |no .*(yet|found)\b)/im;
  // Made-up data that does not fit ends in the component's own message, whatever it says.
  const hasFailed = fps.madeUp && (/^(error|failed)\b/im.test(text) || has('[role="alert"]'));
  if (hasFailed || noData.test(text)) return "its message for missing data";
}

/** Media, controls, and boxes with a color, a border or an icon font, even when only the app gives them a size. */
function isPainted(element: Element): boolean {
  const { backgroundColor, backgroundImage, borderWidth, boxShadow } = getComputedStyle(element);
  const isBox = !/^rgba\(.*, 0\)$/.test(backgroundColor) || `${backgroundImage}${boxShadow}` !== "nonenone";
  const hasIcon = ["::before", "::after"].some((pseudo) => /["(]/.test(getComputedStyle(element, pseudo).content));
  const media = "img, svg, canvas, video, audio, iframe, input, textarea, select, button, progress, meter";
  return isBox || /[1-9]/.test(borderWidth) || hasIcon || element.matches(media);
}

/** Elements no browser knows: what Vue makes of a component that is not registered. */
export function unknownTags(): string[] {
  return elementsIn(document.body, ":not(svg, svg *)")
    .filter((element) => element instanceof HTMLUnknownElement || element.localName.includes("-"))
    .flatMap(({ localName }) => (customElements.get(localName) ? [] : [localName]));
}

/** The names that icon sets give in classes: `lucide-plus`, `fa-solid fa-xmark`, `i-tabler:x`. */
const ICON =
  /class="[^"]*\b(?:lucide|tabler(?:-icon)?|anticon|mdi|pi|fa|ri|bi)[-:](?!solid|regular|brands|icon|spinner|loader)([a-z][\w-]+)/;
const CONTAINERS = "dialog,[role$=dialog],[role=listbox],[role=menu],[role=tablist],ul,ol,table";
export function labelOf(element: Element): string {
  const field = element as HTMLInputElement;
  const ids = element.getAttribute("aria-labelledby")?.split(" ") ?? [];
  // The root of one that is no longer on the page is an element.
  const root = element.getRootNode() as Partial<Document>;
  const labelledBy = ids.map((id) => root.getElementById?.(id)?.textContent).join(" ");
  // A list, a dialog or an editor is not called by everything in it.
  const isContainer = element.matches(`${CONTAINERS},select,[contenteditable]`);
  const text =
    element.getAttribute("aria-label") ||
    labelledBy.trim() ||
    // A label around a select also holds its options.
    field.labels?.[0]?.textContent.replace(element.textContent, "") ||
    field.placeholder ||
    (!isContainer && textIn(element)) ||
    element.getAttribute("title") ||
    field.name ||
    (!isContainer && ICON.exec(element.outerHTML)?.[1]) ||
    // Counted up by React, in letters too: `:rq:`, `_r_q_`.
    (/[\d:«]|_r_/.test(element.id) ? "" : element.id);
  // Made-up props leave these behind, and nobody calls a control that.
  return text.replace(/(\bundefined\b|\[object Object\]|\s)+/g, " ").trim();
}

/** What is read, with its blocks apart, or how its icon is called. SVG elements have no innerText. */
export function textIn(element: Element): string | null | undefined {
  const text = element instanceof HTMLElement ? textOf(element).trim() : element.textContent;
  const icon = element.querySelector("img[alt],svg[aria-label],svg title");
  return text || icon?.getAttribute("alt") || icon?.getAttribute("aria-label") || icon?.textContent;
}
