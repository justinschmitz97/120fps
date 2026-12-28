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

const FOR_WHAT = "\\b[a-z' ]{0,50}$";
const DENIES = RegExp(
  [
    "^(access|permission) (is )?denied$",
    "^(forbidden|unauthori[sz]ed)( access)?$",
    "^(not (allowed|authori[sz]ed)|insufficient permissions?|admins? only)$",
    `^you (do not|don.t) have (the )?(required |necessary |sufficient )?(access|permissions?)${FOR_WHAT}`,
    `^you (are not|aren.t) (allowed|authori[sz]ed|permitted)${FOR_WHAT}`,
    `^this \\w+ is (restricted|only)${FOR_WHAT}`,
  ].join("|"),
  "i",
);
const ASKS_TO_SIGN_IN = RegExp(
  [
    "^(please|you (must|need to|have to)) (sign|log) ?in$",
    `^((please|you (must|need to|have to)) )?(sign|log) ?in (first|to (see|view|continue|use|access|manage|leave|post|comment|reply))${FOR_WHAT}`,
    `^you (must|need to|have to) be (signed|logged) in${FOR_WHAT}`,
    "^you (are not|aren.t) (signed|logged) in$",
  ].join("|"),
  "i",
);
const LEADS_ON =
  /^((sign|log) ?(in|up)( here| now| to\b.*)?|register|create (an )?account|request access|((go |take me )?back|go|return)\b[a-z ]{0,20})$/i;
const HELPS = /^((please )?(contact|ask|try)|if you)\b|^(error )?40[13]$/i;
/** Whether nothing else is there but this sentence, at most with a title, an icon, what to do about it, and links that lead on. */
function isAllSaid(sentence: RegExp): boolean {
  const nameOf = (one: Element) => one.textContent.trim().toLowerCase();
  const isOther = (one: Element) =>
    one.matches("svg")
      ? one.getBoundingClientRect().height > 96
      : !one.matches("a, button") || !LEADS_ON.test(nameOf(one));
  const others = "img, svg, canvas, video, audio, iframe, input, select, textarea, a, button";
  if (elementsIn(document.body, others).some(isOther)) return false;
  const titles = elementsIn(document.body, "h1, h2, h3, h4, h5, h6").map(nameOf);
  const sentences = textOf(document.body)
    .split(/\n|(?<=[.!])\s+/)
    .map((one) => one.trim().replace(/[.!:]+$/, ""))
    .filter(Boolean);
  const isFit = (one: string) =>
    [sentence, HELPS, LEADS_ON].some((known) => known.test(one)) || titles.includes(one.toLowerCase());
  return sentences.some((one) => sentence.test(one)) && sentences.every(isFit);
}

/** What is there in place of the component as users see it; undefined when nothing seems to be missing. */
export function lacks(): string | undefined {
  const text = textOf(document.body).trim();
  // A single small one is the light next to something that is live.
  const isPulsing =
    has('[class*="animate-pulse"] > *, [class*="animate-pulse"] + [class*="animate-pulse"]') ||
    has('[class*="animate-pulse"]', 60);
  if (/^fetching\b[\w ]{0,30}(…|\.{3})$/i.test(text)) return "a loading state";
  if (text.length < SHORT_TEXT.loading && (/^(loading|please wait)/i.test(text) || has(WAITS) || (!text && isPulsing)))
    return "a loading state";
  // A frame around the root is the app's.
  if (!text && !elementsIn(document.body, ":not(#root)").some(isPainted)) return "nothing";
  if (text.length < SHORT_TEXT.page && isAllSaid(DENIES)) return "its text for a user without access";
  if (text.length < SHORT_TEXT.page && isAllSaid(ASKS_TO_SIGN_IN)) return "its request to sign in";
  const isLogin =
    text.length < SHORT_TEXT.page && has('input[type="password"]') && /^((sign|log) ?in|login)$/im.test(text);
  if (!isLogin && (text.length > SHORT_TEXT.gate || has("input, select, textarea"))) return;
  const isGate = /^(sign|log) ?in$|\b(sign|log) ?in to (see|view|continue|use)\b|\b(not|must be) (signed|logged) in\b/i;
  if (isLogin || isGate.test(text)) return "what it shows without a signed-in user";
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
