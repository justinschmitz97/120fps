import path from "node:path";
import type { Stage } from "./browser.js";
import { CLEAR_SHARE, LONG_LIST, NOTABLE_SHARE } from "./limits.js";
import { attributesOf, findImport, findTags } from "./locate.js";
import { FRAMEWORK, type Profiled } from "./profile.js";
import type { Component } from "./renders.js";
import type { Overview } from "./runtime/lists.js";
import type { Candidate, Sample } from "./types.js";

export function describeLargeDom(
  { bundle }: Stage,
  cost: Sample,
  page: Overview,
  owners: (Component | undefined)[],
): Candidate {
  const { nodes, tag, count } = page;
  const [owner, measured] = owners;
  const isList = count > LONG_LIST;
  const items = `; ${owner?.name || "The component"} renders ${count.toLocaleString("en-US")} <${tag}>`;
  const title = `${nodes.toLocaleString("en-US")} DOM nodes${isList ? items : ""}`;
  const fix = isList
    ? "Render only the rows in view (virtualize), a page of them, or for options the first matches of a search; find in page then only reaches those."
    : "Render only what is in view or open, and the rest when somebody gets there.";
  // Building them, painting, and one layout: that much is the price of the nodes themselves.
  const ms = cost.total - cost.script - cost.layout + cost.layout / Math.max(1, cost.layouts);
  // The code does not tell which of several is the long one.
  const found = isList ? findTags(bundle, tag, owner?.at).filter(({ isItem }) => isItem) : [];
  const props = page.props.split(",");
  const isLongOne = ({ text }: { text: string }) => attributesOf(text).every((name) => props.includes(name));
  const [item, another] = found.length > 1 ? found.filter(isLongOne) : found;
  const at = [another ? undefined : item, owner, findUse(bundle, page), measured].find((part) => part?.at)?.at;
  return { id: "large-dom", ms, title, fix, at };
}

/** The innermost component that is much of the page and that the project writes; Vue's own ones only hold what others render. */
function findMainPart(bundle: Stage["bundle"], { parts, size }: Overview) {
  return Object.entries(parts)
    .filter(([name]) => /^(?!Teleport$|Suspense$|KeepAlive$|Transition)[A-Z]\w*$/.test(name))
    .filter(([, weight]) => weight >= size * CLEAR_SHARE && weight <= size)
    .sort(([, a], [, b]) => a - b)
    .find(([name]) => findTags(bundle, name).length)?.[0];
}

/** Which of these the page has the most of, or the outermost, and its line: in the measured file, or else in another one. */
function findUse(bundle: Stage["bundle"], page: Overview, names = [findMainPart(bundle, page) ?? ""]) {
  const own = { ...bundle, files: bundle.files.slice(0, 1) };
  const weigh = ({ name }: { name: string }) => page.parts[name] ?? 0;
  const find = (names: string[] = [], where = own) =>
    names
      .flatMap((name) => findTags(where, name).map(({ at }) => ({ name, at })))
      .sort((a, b) => weigh(b) - weigh(a) || a.at.line - b.at.line)[0];
  const use = find(names) ?? find(names, bundle);
  // A shared button is no place to render fewer of them.
  return (use && find(findImport(own, use.at.file)?.names)) ?? use;
}

/** The packages that take what no function of the project explains. */
export function findPackages({ bundle }: Stage, page: Overview, profiled: Profiled, cost: Sample): Candidate[] {
  const isPackage = (name: string) => bundle.packages.has(name) && !path.isAbsolute(name) && !FRAMEWORK.test(name);
  // The function that calls it is the better place.
  const isKnown = (name: string) => profiled.functions.slice(0, 3).some(({ via }) => via === name);
  return [...profiled.packages]
    .map(([name, ms]) => ({ name, ms: ms * (cost.script / profiled.ms), ...findImport(bundle, name) }))
    .filter(({ name, ms }) => ms >= cost.total * NOTABLE_SHARE && isPackage(name) && !isKnown(name))
    .flatMap(({ name, ms, at, names }): Candidate[] => {
      const title = `${name} and what it loads take the time, not your own code`;
      // Without an import it is a component that the build makes known everywhere.
      const use = findUse(bundle, page, names);
      const count = page.counts[use?.name ?? ""] ?? 0;
      const fix = !use
        ? `Call ${names?.join(", ") || name} less often, or with less to work on.`
        : count > 1
          ? `Render fewer than these ${count} <${use.name}> at once: only what is in view or open, and the rest when somebody gets there.`
          : `Render <${use.name}> only once it is in view or open, or give it less to show at once.`;
      return use || at ? [{ id: "hot-function", ms, title, fix, at: use?.at ?? at, subject: name }] : [];
    });
}
