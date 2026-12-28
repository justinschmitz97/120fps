<script module lang="ts">
  import { REST, type SceneProps, type Script } from "./finger";

  const FLICKS = [
    { from: 1000, dy: 8 },
    { from: 2000, dy: 8 },
    { from: 4600, dy: -7 },
    { from: 5400, dy: -7 },
  ];
  const FLICK_MS = 350;

  export const gallery: Script = {
    lengthMs: 7800,
    moves: [
      { at: 0, to: REST, travel: 0 },
      ...FLICKS.flatMap(({ from, dy }) => [
        { at: from, to: "gallery", travel: 400, dx: 5, dy },
        { at: from + FLICK_MS, to: "gallery", travel: FLICK_MS, dx: 5, dy: -dy },
      ]),
      { at: 7400, to: REST, travel: 700 },
    ],
    touches: FLICKS.map(({ from }) => ({ from, to: from + 250 })),
  };
</script>

<script lang="ts">
  import { pictures } from "./pictures";

  let { ms }: SceneProps = $props();

  /** Both flicks are worked off at once, so the list shoots past the photo, and past it again on the way back. */
  const JUMPS = [
    { at: 0, row: 0 },
    { at: 2900, row: 2 },
    { at: 3200, row: 4.5 },
    { at: 3500, row: 7 },
    { at: 3800, row: 10 },
    { at: 6200, row: 6.5 },
    { at: 6500, row: 3.5 },
    { at: 6800, row: 0 },
  ];
  const WANTED = { row: 8, column: 1 };
  const TOP_EM = 3.4;
  const ROW_EM = 6.1;
  const paths = Object.values(pictures);

  const scrolled = $derived(JUMPS.findLast(({ at }) => at <= ms)?.row ?? 0);
  const firstRow = $derived(Math.max(0, Math.floor(scrolled - TOP_EM / ROW_EM)));
  const rows = $derived(Array.from({ length: 8 }, (_, i) => firstRow + i));
</script>

<div class="gallery" data-spot="gallery">
  <div class="strip" style:translate="0 {-scrolled * ROW_EM}em">
    {#each rows as row (row)}
      <div class="row" style:top="{TOP_EM + row * ROW_EM}em">
        {#each { length: 3 }, column}
          <div class={{ wanted: row === WANTED.row && column === WANTED.column }}>
            <svg class="dots" viewBox="0 0 10 8"><path d={paths[(row * 5 + column) % paths.length]} /></svg>
          </div>
        {/each}
      </div>
    {/each}
  </div>
</div>

<style>
  /* the photos run up behind the camera */
  .gallery {
    position: relative;
    height: calc(100% + 3.4em);
    margin-top: -3.4em;
  }

  .strip {
    position: absolute;
    inset: 0 0.3em auto;
  }

  .row {
    position: absolute;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 0.3em;
    width: 100%;
    height: 5.8em;
  }

  .row div {
    display: grid;
    place-items: center;
    padding: 0.9em;
    border-radius: 0.5em;
    background: var(--key);
    color: var(--ink-dim);
  }

  .row .wanted {
    background: var(--ink);
    color: var(--ink-inverse);
  }

  svg {
    width: 100%;
  }
</style>
