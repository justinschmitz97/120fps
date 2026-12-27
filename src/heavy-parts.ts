import path from "node:path";
import type { Stage } from "./browser.js";
import { CLEAR_SHARE, LARGE_DOM, LONG_LIST, NOTABLE_SHARE } from "./limits.js";
import { attributesOf, findCode, findImport, findTags, lineIn } from "./locate.js";
import { findOwnOption } from "./own-options.js";
import { isCore, placeOf, type Profiled } from "./profile.js";
import type { Component } from "./renders.js";
import type { Overview } from "./runtime/lists.js";
import { elementsOf, lineOf } from "./syntax.js";
import type { Candidate, Location, Sample } from "./types.js";

/** What the framework, the browser and packages spend on the longest list, when that is most of the page; what a function of the project takes for its items is a cause of its own. */
function costOfList(stage: Stage, list: Overview, { shares, rendering }: Profiled, cost: Sample): number {
  const { count, weight, size, codes, isClosed } = list;
  if (count <= LONG_LIST || weight < size / 2) return 0;
  const inItems = codes.reduce((sum, { name, code }) => {
    const found = findCode(stage, code, name);
    const isOwn = found?.at && !found.at.external;
    return sum + (found && !isOwn ? (shares.get(placeOf(found.asset, found.line)) ?? 0) : 0);
  }, 0);
  // What is not displayed only has to be built.
  const drawing = (isClosed ? 0 : cost.total - cost.script) + cost.script * rendering;
  const ms = drawing * Math.min(weight / size, list.share) + cost.script * Math.min(inItems, 1 - rendering);
  return ms < cost.total * NOTABLE_SHARE ? 0 : ms;
}

/** The causes together with the longest list, when that costs enough to explain what they do not. */
export function withLongList(
  stage: Stage,
  causes: Candidate[],
  list: Overview,
  profiled: Profiled,
  cost: Sample,
  owners: (Component | undefined)[],
): Candidate[] {
  const ms = costOfList(stage, list, profiled, cost);
  if (!ms) return causes;
  const cause = describeLargeDom(stage, cost, list, owners);
  const isAlone = !causes.some(({ id }) => id === "hot-function");
  const title = isAlone ? cause.title : cause.title.replace(", not a function of yours", "");
  return [...causes.filter(({ id }) => id !== "large-dom"), { ...cause, title, ms }];
}

/** How the project may write what a library calls `SelectItem` or `@lib/core/SelectItem`: `<Select.Item>` as well. */
function writtenAs(name: string): string[] {
  const own = name.replace(/^.*[./]/, "");
  const parts = [...own.matchAll(/(?<=.)[A-Z]/g)].map(({ index }) => `${own.slice(0, index)}.${own.slice(index)}`);
  return [...new Set([name, own, ...parts])];
}

export function describeLargeDom(
  { bundle }: Stage,
  cost: Sample,
  page: Overview,
  owners: (Component | undefined)[],
): Candidate {
  const { nodes, count, isClosed } = page;
  const [owner, measured] = owners;
  const isList = count > LONG_LIST;
  // The code does not tell which of several is the long one.
  const isWritten = ({ isItem }: { isItem: boolean }) => isItem;
  const namesOf = (name: string) =>
    writtenAs(name).flatMap((one) => findTags(bundle, one, owner?.at).filter(isWritten));
  const found = isList ? namesOf(page.tag) : [];
  const tag = (found.length ? page.tag : page.item).replace(/^.*\//, "");
  const items = `; ${owner?.name || "The component"} renders ${count.toLocaleString("en-US")} <${tag}>`;
  const isLarge = nodes > LARGE_DOM;
  const title = isLarge
    ? `${nodes.toLocaleString("en-US")} DOM nodes${isList ? items : ""}`
    : `${count.toLocaleString("en-US")} <${tag}> at once take the time, not a function of yours`;
  const advice = isList
    ? "Render only the rows in view (virtualize), a page of them, or for options the first matches of a search; find in page then only reaches those."
    : "Render only what is in view or open, and the rest when somebody gets there.";
  // Building them, painting, and one layout: that much is the price of the nodes themselves.
  const ms = cost.total - cost.script - cost.layout + cost.layout / Math.max(1, cost.layouts);
  const props = page.props.split(",");
  const isLongOne = ({ text }: { text: string }) => attributesOf(text).every((name) => props.includes(name));
  const [item, another] = found.length > 1 ? found.filter(isLongOne) : found;
  const outermost = isList && !isLarge ? { at: findOutermost(bundle, measured?.at) } : undefined;
  const row = isList ? bundle.framework.findRow?.(bundle, page.tag) : undefined;
  const parts = [another ? undefined : item, owner, findUse(bundle, page), row, outermost, measured];
  const at = parts.find((part) => part?.at)?.at;
  const isHidden = isList && isClosed;
  // No library virtualizes elements that the project writes itself.
  const isOwn = found.length > 0 && /^[a-z]/.test(page.tag);
  const option = isList && at && (isHidden || !isOwn) ? findOwnOption(bundle, at.file, page.around, isHidden) : "";
  const fix = `${isHidden ? "They are not to be seen yet: render them only once somebody opens it." : advice}${option}`;
  return { id: "large-dom", ms, title, fix, at };
}

/** The first component in the markup of the measured one, for a list that a package makes of what it is given. */
function findOutermost(bundle: Stage["bundle"], measured?: Location): Location | undefined {
  const [file = ""] = bundle.files;
  if (measured) {
    const [first] = elementsOf(bundle, measured, (tag) => /^[A-Z]/.test(tag));
    return first && { file: measured.file, line: lineOf(first) };
  }
  const code = bundle.sourceOf(file);
  const start = code.search(/^<template/m);
  const index = start < 0 ? -1 : code.slice(start).search(/<([A-Z]|[a-z]+-)/);
  return index < 0 ? undefined : lineIn({ file, line: 1 }, code, start + index);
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

export function findPackages({ bundle }: Stage, page: Overview, profiled: Profiled, cost: Sample, metric: string) {
  const isPackage = (name: string) => bundle.packages.has(name) && !path.isAbsolute(name) && !isCore(name);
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
        ? (bundle.framework.words.fewer?.(names ?? [name]) ??
          `Call ${names?.join(", ") || name} less often, or with less to work on.`)
        : count > 1
          ? `Render fewer than these ${count} <${use.name}> at once: only what is in view or open, and the rest when somebody gets there.`
          : metric === "mount" || metric === "update"
            ? `Render <${use.name}> only once it is in view or open, or give it less to show at once.`
            : `Give <${use.name}> less to show at once, or prepare what stays the same before this step.`;
      return use || at ? [{ id: "hot-function", ms, title, fix, at: use?.at ?? at, subject: name }] : [];
    });
}
