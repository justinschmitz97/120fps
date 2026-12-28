<script module lang="ts">
  import { REST, type SceneProps, type Script, tap } from "./finger";

  const MUTED_MS = 3300;
  const BACK_MS = 3950;
  const TOLD_MS = 4700;

  export const call: Script = {
    lengthMs: 7800,
    moves: [
      { at: 0, to: REST, travel: 0 },
      { at: 900, to: "mute", travel: 700, dx: 1.2, dy: 1.2 },
      { at: 1700, to: "mute", travel: 250, dx: 1.8, dy: 1.7 },
      { at: 2150, to: "mute", travel: 200, dx: 1.2, dy: 1.2 },
      { at: 2800, to: "mute", travel: 300, dx: 2.4, dy: 2.2 },
      { at: 5500, to: "mute", travel: 300, dx: 1.2, dy: 1.2 },
      { at: 7100, to: REST, travel: 700 },
    ],
    touches: [tap(1000), tap(2200), tap(5600)],
  };
</script>

<script lang="ts">
  import Dots from "../../Dots.svelte";
  import { pathOf } from "../../patterns";

  let { ms }: SceneProps = $props();

  const MIC = pathOf([
    "...###...",
    "...###...",
    "...###...",
    ".#.###.#.",
    ".#.###.#.",
    "..#...#..",
    "...###...",
    "....#....",
    "...###...",
  ]);
  const MIC_OFF = pathOf([
    "#..###...",
    ".#.###...",
    "..#.##...",
    ".#.#.#.#.",
    ".#.##..#.",
    "..#..#...",
    "...####..",
    "....#..#.",
    "...###..#",
  ]);
  const SPEAKER = pathOf([
    "....#....",
    "...##..#.",
    ".####...#",
    ".####.#.#",
    ".####.#.#",
    ".####.#.#",
    ".####...#",
    "...##..#.",
    "....#....",
  ]);
  const COLUMNS = 19;
  const MIDDLE = 5;
  const LEVEL_MS = 90;
  const BEGUN_S = 724;

  // both taps are worked off one after the other, so the second one takes the first one back
  const isMuted = $derived(ms >= MUTED_MS && ms < BACK_MS);
  const beat = $derived(Math.floor(ms / LEVEL_MS));
  const seconds = $derived(BEGUN_S + Math.floor(ms / 1000));
  const voice = $derived(
    Array.from({ length: COLUMNS }, (_, x) => {
      const swell = 0.35 + 0.65 * Math.abs(Math.sin(beat * 0.23));
      const height = Math.abs(Math.sin(beat * 1.7 + x * 2.3) * Math.cos(beat * 0.6 - x));
      const envelope = Math.sin((Math.PI * (x + 1)) / (COLUMNS + 1));
      const level = isMuted ? 0 : Math.round(MIDDLE * swell * envelope * (0.3 + 0.7 * height));
      return Array.from({ length: 2 * level + 1 }, (_, i) => `M${x + 0.5} ${MIDDLE - level + i + 0.5}h0`).join("");
    }).join(""),
  );
</script>

<div class="call">
  <div class={["notice", { late: ms < TOLD_MS }]}><strong>Mia</strong> You’re not muted.</div>
  <div class="title">
    <strong>Team call</strong>
    <span>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
  </div>
  <svg class={["dots", "voice", { muted: isMuted }]} viewBox="0 0 {COLUMNS} {2 * MIDDLE + 1}"><path d={voice} /></svg>
  <div class="buttons">
    <div><svg class="dots" viewBox="0 0 9 9"><path d={SPEAKER} /></svg></div>
    <div class={{ on: isMuted }} data-spot="mute">
      <svg class="dots" viewBox="0 0 9 9"><path d={isMuted ? MIC_OFF : MIC} /></svg>
    </div>
    <div class="end"><svg class="dots" viewBox="0 0 5 5"><Dots glyph="cross" /></svg></div>
  </div>
</div>

<style>
  .call {
    position: relative;
    display: grid;
    grid-template-rows: auto 1fr auto;
    justify-items: center;
    box-sizing: border-box;
    height: 100%;
    padding: 5em 1.4em 3.4em;
  }

  .notice {
    position: absolute;
    inset: 0 0.6em auto;
    display: flex;
    align-items: center;
    gap: 0.8em;
    height: 3.2em;
    padding-inline: 1.1em;
    border-radius: 1.1em;
    background: var(--key);
    transition:
      opacity var(--fast) ease,
      translate var(--base) var(--ease-out);
  }

  .late {
    opacity: 0;
    translate: 0 -1.5em;
    transition: none;
  }

  .title {
    display: grid;
    justify-items: center;
    gap: 0.6em;
    color: var(--ink-dim);
    font-variant-numeric: tabular-nums;
  }

  .title strong {
    color: var(--ink);
    font-size: 2em;
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1.1;
  }

  .notice strong {
    font-weight: 600;
  }

  .voice {
    align-self: center;
    width: 100%;
  }

  .muted {
    color: var(--dot-edge);
  }

  .buttons {
    display: flex;
    justify-content: space-between;
    width: 100%;
  }

  .buttons div {
    display: grid;
    place-items: center;
    width: 4.6em;
    height: 4.6em;
    border-radius: 50%;
    background: var(--key);
  }

  .buttons svg {
    width: 1.9em;
  }

  .buttons .on {
    background: var(--ink);
    color: var(--ink-inverse);
  }

  .buttons .end {
    background: var(--fail-surface);
    color: var(--fail);
  }

  .end svg {
    width: 1.3em;
  }

  @media (prefers-reduced-motion: reduce) {
    .notice {
      transition: opacity var(--fast) ease;
    }
  }
</style>
