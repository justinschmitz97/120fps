import { HangError, type Stage } from "./browser.js";
import type { Thrown } from "./failure.js";
import { FAR_TOO_SLOW, MAX_NODES } from "./limits.js";
import { UserError, type Report } from "./types.js";

/** What the harness draws for it is nothing but the providers. */
const EMPTY_SCENE = -1;

export type Scenes = Awaited<ReturnType<Stage["addScenes"]>>;

export type Tried = { index: number; cost: number } & Awaited<ReturnType<typeof lookAt>>;

/** Mounts every scene a few times. The first `fallbacks` scenes are attempts at one and the same thing. */
export async function tryScenes(stage: Stage, { names, fallbacks }: Scenes, report: Report, advice: string) {
  const healthy: Tried[] = [];
  const page = { stage, empty: await emptyNodes(stage) };
  // Only the reason if nothing renders, since these may have nothing to do with the component.
  const early = await stage.takeErrors();
  const errors: Thrown[] = [];
  for (const [index, name] of names.entries()) {
    if (index < fallbacks && healthy.length) continue;
    if (fallbacks && index >= fallbacks && healthy[0]?.index !== 0) break;
    try {
      const tried = await mountScene(page, index, errors);
      if (tried) healthy.push(tried);
    } catch (hang) {
      if (!(hang instanceof HangError)) throw hang;
      page.stage = await page.stage.reopen();
      const at = await page.stage.stuckAt(() => page.stage.step("render", index));
      if (!healthy.length)
        throw new UserError("Rendering it takes over 15 s or never ends.", { kind: "hang", at, fix: advice });
      const place = at ? `, see line ${at.line}` : "";
      report.notes.push(`Scene "${name}" takes over 15 s to render or never ends${place}.`);
      page.stage = await page.stage.reopen();
      break;
    }
  }
  if (!healthy.length) report.notes = [...new Set([...report.notes, ...page.stage.gaps])];
  return { stage: page.stage, healthy, error: errors[0] ?? early[0] };
}

/** `empty`: the nodes on the page without the component. */
async function mountScene(page: { stage: Stage; empty: number }, index: number, errors: Thrown[]) {
  const { stage } = page;
  let cost = Infinity;
  for (let round = 1; ; round++) {
    cost = Math.min(cost, (await stage.cost(() => stage.step("render", index))).total);
    const thrown = await stage.takeErrors();
    // A lazy component may still be on its way; what threw, or a request that nobody answers, is not.
    const seen = await lookAt(stage, index + round === 1 && !thrown.length && !stage.network.requests.size);
    thrown.push(...(await stage.takeErrors()));
    await stage.step("unmount");
    thrown.push(...(await stage.takeErrors()));
    errors.push(...thrown);
    // A progress bar of the app's router may have come down since the page was counted without the component.
    if (seen.nodes <= page.empty) page.empty = Math.min(page.empty, await emptyNodes(stage));
    // The second one gets what a lazy component has loaded meanwhile.
    if (thrown.length || (round > 1 && (seen.nodes <= page.empty || seen.lacks === "nothing"))) return;
    if (round === 3 || seen.nodes > MAX_NODES || (cost > FAR_TOO_SLOW && !seen.lacks)) return { index, cost, ...seen };
  }
}

/** What is on the page, as soon as there is something to see. */
const lookAt = (stage: Stage, isPatient: boolean) =>
  stage.run(async (isPatient) => {
    const { domNodes, unknownTags, lacks, stillShows, adapter } = window.__fps;
    // The code of a lazy part comes soon even when a request stays open.
    const deadline = performance.now() + (isPatient ? 1500 : adapter.isHeld?.() ? 300 : 0);
    while ((/^(nothing|a loading state)$/.test(lacks() ?? "") || stillShows()) && performance.now() < deadline)
      await new Promise((done) => setTimeout(done, 50));
    const others = "img,svg,canvas,input,button,select,textarea,a,[role=button]";
    const isBare = document.body.innerText.trim() === "Text" && !document.querySelector(`body :is(${others})`);
    const missing = { lacks: lacks(), still: stillShows(), ...adapter.gaps() };
    return { nodes: domNodes(), isBare, unknown: unknownTags(), ...missing };
  }, isPatient);

/** Mounts it once more when nothing shows: what never comes may have kept everything back. */
export async function nodesOf(stage: Stage, scene: number, empty: number): Promise<number> {
  const count = () => stage.step("render", scene).then(() => stage.run(() => window.__fps.domNodes()));
  const nodes = await count();
  return nodes > empty ? nodes : stage.step("unmount").then(count);
}

/** The providers' own markup is not the component's. */
export async function emptyNodes(stage: Stage): Promise<number> {
  await stage.step("render", EMPTY_SCENE);
  const nodes = await stage.run(() => window.__fps.domNodes());
  await stage.step("unmount");
  return nodes;
}
