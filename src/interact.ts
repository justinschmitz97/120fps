import path from "node:path";
import type { Stage } from "./browser.js";
import { locateCode } from "./locate.js";
import { findReworded } from "./renamed.js";
import type { Report } from "./types.js";

export interface Interaction {
  name: string;
  kind: "click" | "type" | "press" | "choose" | "scroll" | "drag" | "hover";
  /** Child indexes from <body>, which survive a remount because the tree is rebuilt the same way. */
  path: number[];
  key?: string;
  text?: string;
  /** The control's own text without what a counter or a random id changes, to notice when another one is in its place. */
  label: string;
  /** Its action, the code behind it and the tags around it: the same for all days of a calendar and most fields of a form. */
  look: string;
  /** Of what handles it. */
  code: string;
  /** In a list, and where the pointer only passes, the text is what it holds, not which control it is. */
  isInRow: boolean;
  /** The same control in the next row, for when the first row is the one already chosen. */
  other?: Pick<Interaction, "name" | "path" | "label">;
  /** Clicked on what it holds, since a click on itself did nothing. */
  isInside?: boolean;
  /** What has to be clicked first for this element to exist. */
  after?: Interaction;
}

/** What opens a popup draws more than the rest. */
const ORDER = "click opens|click submit|type|click|choose|press Arrow|drag|press|scroll|late|hover".split("|");
/** The main one first. What looks like an earlier one comes late, and so do all but 5 buttons and the last, often the main one: others get their turn. */
function inOrder<T extends { look: string }>(controls: T[]): T[] {
  // What a field does on Enter is why somebody types into it.
  const isSent = (look: string) => /^press Enter .*\b(Enter|13)\b/s.test(look);
  const rankOf = (look: string) => ORDER.findIndex((start) => (isSent(look) ? "type" : look).startsWith(start));
  const seen = new Set<string>();
  let buttons = 0;
  const sorted = controls.toSorted((a, b) => rankOf(a.look) - rankOf(b.look));
  const last = sorted.findLast(({ look }) => rankOf(look) === rankOf("click"))?.look;
  const late = sorted.filter(({ look }) => {
    // Each form has its own way to send it, and hovers come last anyway.
    const isLate =
      !/^(click submit|hover)/.test(look) &&
      (seen.has(look) || (/^click/.test(look) && ++buttons > 5 && look !== last));
    seen.add(look);
    return isLate;
  });
  const lateRankOf = (control: T) => rankOf(late.includes(control) ? "late" : control.look);
  return sorted.sort((a, b) => lateRankOf(a) - lateRankOf(b));
}

/** Finds each control in the old version: by name, else by a text that only counts something else, else by place, role and handler, else by its turn among the others. Returns what is gone. */
export function fileOld(filed: Map<string, Interaction>, controls: Interaction[], old: Interaction[]): Interaction[] {
  const left = new Set(old);
  const byText = ({ name }: Interaction) => name.replace(/\d+/g, "#");
  const byPlace = ({ look, path }: Interaction) => `${look} ${path}`;
  for (const keyOf of [({ name }: Interaction) => name, byText, byPlace])
    for (const control of controls) {
      const match = !filed.has(control.name) && [...left].find((one) => keyOf(one) === keyOf(control));
      if (match && left.delete(match)) filed.set(control.name, match);
    }
  for (const [control, match] of findReworded(filed, controls, old))
    if (left.delete(match)) filed.set(control.name, match);
  return [...left];
}

/** Which of several that are called alike; a bare number reads like a count. */
const ordinal = (n: number) => `${n}${["st", "nd", "rd"][((((n + 90) % 100) - 10) % 10) - 1] ?? "th"}`;

type Found = Awaited<ReturnType<typeof window.__fps.findControls>>["found"][number];

function nameOf(stage: Stage, { action, label, near, tag, code }: Found): string {
  const [kind, key] = action.split(" ");
  // The text of whatever scrolls says nothing about it.
  const short = (text: string) => (text.length > 40 ? `${text.slice(0, 39)}…` : text);
  // The cells of a calendar, or the numbers of a pager, name nothing.
  const text = kind !== "scroll" && !/^[^\p{L}]{20,}/u.test(label) && short(label);
  const at = !text && code ? locateCode(stage, code) : undefined;
  const place = kind !== "scroll" && !at && near ? ` near "${short(near)}"` : "";
  const which = `${text ? `"${text}"` : `${tag}${at ? ` (${path.basename(at.file)}:${at.line})` : ""}`}${place}`;
  return `${kind} ${kind === "press" ? `${key} in ` : kind === "choose" ? "in " : ""}${which}`;
}

export async function discover(stage: Stage): Promise<{ controls: Interaction[]; untried: Report["untried"] }> {
  const { found, shortcuts } = await stage.run(() => window.__fps.findControls());
  const usable = found.filter(({ reason }) => !reason);
  const listed = [...inOrder(usable), ...found.filter(({ reason }) => reason)].slice(0, 200);
  const timesUsed = new Map<string, number>();
  const controls = new Map<string, Interaction>();
  const untried: Report["untried"] = [];
  for (const one of listed) {
    const [kind, key] = one.action.split(" ") as [Interaction["kind"], string?];
    const name = nameOf(stage, one);
    const used = (timesUsed.get(name) ?? 0) + 1;
    timesUsed.set(name, used);
    const label = one.label.replace(/\S*\d\S*/g, "");
    const spot = { name: used > 1 ? `${name} (${ordinal(used)})` : name, path: one.path, label };
    const isForeign = (kind === "hover" || one.isGesture) && !locateCode(stage, one.code);
    // Libraries listen for gestures on every button they draw.
    if (isForeign && one.isGesture) continue;
    const why = one.reason ?? (isForeign ? "no code of yours listens to it" : undefined);
    if (!why) {
      const isInRow = one.place.includes("*") || kind === "hover";
      controls.set(one.id, { ...spot, kind, key, look: one.look, code: one.code, isInRow });
      continue;
    }
    const first = controls.get(one.id);
    if (first) first.other = spot;
    untried.push({ control: name, reason: one.count > 1 ? `${why} (${one.count} alike)` : why });
  }
  // Those of a library are no shortcuts: it notices how the user moves the focus.
  if (shortcuts.some((code) => locateCode(stage, code)))
    untried.push({ control: "keyboard shortcuts", reason: "which keys they use is not known" });
  if (found.length > 200) untried.push({ control: "all further controls", reason: "only the first 200 are listed" });
  return { controls: [...controls.values()], untried };
}

const hoverPoints = new WeakMap<Stage, [x: number, y: number]>();
/** Brings the page to where the interaction can happen. Returns false when its control is not there, or why it is no use. */
export async function prepare(stage: Stage, interaction: Interaction): Promise<boolean | string> {
  if (interaction.after) {
    if ((await prepare(stage, interaction.after)) !== true) return false;
    await perform(stage, interaction.after);
  }
  const { path, kind, key, label, isInside } = interaction;
  const point = await stage.run((target) => window.__fps.aim(target), { path, kind, key, label, isInside });
  if (typeof point !== "object") return point ?? false;
  if (interaction.kind === "hover") hoverPoints.set(stage, [point.x, point.y]);
  else {
    // Chrome holds back the frame after a move for 1/60 s, unless others are on their way.
    const drawing = stage.run(() => window.__fps.settle(true));
    await Promise.all([drawing, stage.untilHung(stage.page.mouse.move(point.x, point.y), interaction.name)]);
  }
  if (interaction.text) await stage.untilHung(stage.page.keyboard.type(interaction.text), interaction.name);
  await stage.run(() => window.__fps.settle(true));
  const hasNoFocus = () => document.activeElement === document.body;
  if (interaction.text && (await stage.run(hasNoFocus))) return "it loses the focus while somebody types";
  return true;
}

export async function perform(stage: Stage, interaction: Interaction): Promise<void> {
  const { mouse, keyboard } = stage.page;
  const { kind, key = "" } = interaction;
  const act = async () => {
    if (kind === "scroll") return key === "x" ? mouse.wheel(400, 0) : mouse.wheel(0, 400);
    if (kind === "press" || kind === "type") return keyboard.press(key);
    // On a Mac the arrow keys open a menu of the system instead.
    if (kind === "choose") return stage.run((path) => window.__fps.choose(path), interaction.path);
    if (kind === "hover") return mouse.move(...(hoverPoints.get(stage) ?? [0, 0]));
    const drop = kind === "drag" && (await stage.run((path) => window.__fps.dropPoint(path), interaction.path));
    await mouse.down();
    // In steps, since a drag only starts once the pointer has moved a little.
    if (drop) {
      await mouse.move(drop.x, drop.y, { steps: 5 });
      // Libraries look once per frame at what lies below the pointer.
      await stage.run(() => window.__fps.settle());
    }
    await mouse.up();
  };
  await stage.untilHung(act(), interaction.name);
  await stage.run(() => window.__fps.settle());
}
