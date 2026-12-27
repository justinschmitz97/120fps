import { fps } from "./state.js";

/** Elements on the page; text without any element counts as one. */
export function domNodes(): number {
  const elements = document.querySelectorAll("body *:not(script,style,link,template)").length - 1;
  return elements || Number(!!document.body.innerText.trim());
}

/** What is there in place of the component as users see it; undefined when nothing seems to be missing. */
export function lacks(): string | undefined {
  const text = document.body.innerText.trim();
  // Vuetify keeps one in every field that has no height until something loads.
  const has = (css: string, minWidth = 0) =>
    [...document.querySelectorAll(css)].some((it) => {
      const { width, height } = it.getBoundingClientRect();
      return it.checkVisibility({ checkOpacity: true }) && height > 0 && width > minWidth;
    });
  const signs = `[aria-busy="true"], [class*="skeleton" i], [class*="spinner" i], [role="progressbar"]:not([aria-valuenow])`;
  // A single small one is the light next to something that is live.
  const isPulsing =
    has('[class*="animate-pulse"] > *, [class*="animate-pulse"] + [class*="animate-pulse"]') ||
    has('[class*="animate-pulse"]', 60);
  if (text.length < 30 && (/^(loading|please wait)/i.test(text) || has(signs) || (!text && isPulsing)))
    return "a loading state";
  if (!text && ![...document.querySelectorAll("body *")].some(isPainted)) return "nothing";
  const isLogin = text.length < 300 && has('input[type="password"]') && /^((sign|log) ?in|login)$/im.test(text);
  if (!isLogin && (text.length > 120 || has("input, select, textarea"))) return;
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
  return [...document.querySelectorAll("body *:not(svg, svg *)")]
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
  const labelledBy = ids.map((id) => document.getElementById(id)?.textContent).join(" ");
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
function textIn(element: Element): string | null | undefined {
  const text = (element as Partial<HTMLElement>).innerText ?? element.textContent;
  const icon = element.querySelector("img[alt],svg[aria-label],svg title");
  return text || icon?.getAttribute("alt") || icon?.getAttribute("aria-label") || icon?.textContent;
}
