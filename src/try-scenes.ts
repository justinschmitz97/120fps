import { HangError, type Stage } from "./browser.js";
import type { Thrown } from "./failure.js";
import { FAR_TOO_SLOW, MAX_NODES, TOO_LONG, LAZY_PARTS_MS } from "./limits.js";
import { OTHER_VALUES } from "./props.js";
import { UserError, type Report } from "./types.js";

/** What the harness draws for it is nothing but the providers. */
const EMPTY_SCENE = -1;

export type Scenes = Awaited<ReturnType<Stage["addScenes"]>>;

export type Tried = { index: number; cost: number } & Awaited<ReturnType<typeof lookAt>>;

/** Mounts every scene a few times. The first `fallbacks` scenes are attempts at one and the same thing; of them, `isOther` takes the one with other values. */
export async function tryScenes(
  stage: Stage,
  { names, fallbacks }: Scenes,
  report: Report,
  advice: string,
  isOther = false,
) {
  const healthy: Tried[] = [];
  const page = { stage, empty: await emptyNodes(stage) };
  // Only the reason if nothing renders, since these may have nothing to do with the component.
  const early = await stage.takeErrors();
  const errors: Thrown[] = [];
  for (const [index, name] of names.entries()) {
    if (index < fallbacks && healthy.length) continue;
    if (isOther !== (index < fallbacks && name === OTHER_VALUES)) continue;
    if (fallbacks && index >= fallbacks && healthy[0]?.index !== 0) break;
    try {
      const tried = await mountScene(page, index, errors);
      if (tried) healthy.push(tried);
    } catch (hang) {
      if (!(hang instanceof HangError)) throw hang;
      page.stage = await page.stage.reopen();
      const { at, fix = advice } = await page.stage.stuckAt(() => page.stage.step("render", index));
      if (!healthy.length) throw new UserError(`Rendering it ${TOO_LONG} or never ends.`, { kind: "hang", at, fix });
      const place = at ? `, see line ${at.line}` : "";
      report.notes.push(`Scene "${name}" ${TOO_LONG} to render or never ends${place}.`);
      page.stage = await page.stage.reopen();
      break;
    }
  }
  if (!healthy.length) {
    report.notes = [...new Set([...report.notes, ...page.stage.gaps])];
    report.requests = [...page.stage.network.all];
  }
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
  stage.run(
    async (patience) => {
      const { domNodes, unknownTags, lacks, stillShows, elementsIn, textOf } = window.__fps;
      const deadline = performance.now() + patience;
      while ((/^(nothing|a loading state)$/.test(lacks() ?? "") || stillShows()) && performance.now() < deadline)
        await new Promise((done) => setTimeout(done, 50));
      // A select of a library keeps a field for forms that nobody sees.
      const others =
        "img,svg,canvas,input:not([aria-hidden=true]),button,select:not([aria-hidden=true]),textarea,a,[role=button]";
      const isBare = /^(Text)?$/.test(textOf(document.body).trim()) && !elementsIn(document.body, others).length;
      const missing = { lacks: lacks(), still: stillShows(), ...window.__fps.adapter.gaps() };
      return { nodes: domNodes(), isBare, unknown: unknownTags(), ...missing };
    },
    isPatient ? LAZY_PARTS_MS : 0,
  );

/** The providers' own markup is not the component's. */
export async function emptyNodes(stage: Stage): Promise<number> {
  await stage.step("render", EMPTY_SCENE);
  const nodes = await stage.run(() => window.__fps.domNodes());
  await stage.step("unmount");
  return nodes;
}
