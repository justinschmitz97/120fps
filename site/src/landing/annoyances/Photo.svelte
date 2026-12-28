<script module lang="ts">
  import { REST, type SceneProps, type Script } from "./finger";

  const DRAGS = [
    { from: 1100, to: 2350, backMs: 3300 },
    { from: 4500, to: 6000, backMs: Infinity },
  ];

  export const photo: Script = {
    lengthMs: 7600,
    moves: [
      { at: 0, to: REST, travel: 0 },
      { at: 1000, to: "photo", travel: 700 },
      { at: 2200, to: "chat", travel: 1000 },
      { at: 2800, to: "chat", travel: 250, dx: 0.8, dy: -0.8 },
      { at: 4400, to: "photo", travel: 800 },
      { at: 5900, to: "chat", travel: 1300 },
      { at: 7300, to: REST, travel: 800 },
    ],
    touches: DRAGS,
  };
</script>

<script lang="ts">
  import { demos } from "../content";
  import { pictures } from "./pictures";

  let { ms, fingerAt }: SceneProps = $props();

  const slowMs = demos[0].before.ms;

  const drag = $derived(DRAGS.find(({ from, backMs }) => ms >= from && ms < backMs));
  const offset = $derived.by(() => {
    if (!drag) return { x: 0, y: 0 };
    // the picture that is on the screen shows where the finger was when the work on it began
    const updates = Math.floor((Math.min(ms, drag.to) - drag.from) / slowMs);
    const grabbed = fingerAt(drag.from);
    const shown = fingerAt(drag.from + Math.max(0, updates - 1) * slowMs);
    return { x: shown.x - grabbed.x, y: shown.y - grabbed.y };
  });
</script>

{#snippet picture(path: string)}
  <svg class="dots" viewBox="0 0 10 8"><path d={path} /></svg>
{/snippet}

<div class="chat">
  <p>Do you have the photo from Sunday?</p>
  <p class="own">One second!</p>
  <div class="target" data-spot="chat"></div>
  <div class="field">Message</div>
  <div class="photos">
    <div class="photo">{@render picture(pictures.tree)}</div>
    <div class="slot" data-spot="photo">
      <div class="photo sent" style:translate="{offset.x}em {offset.y}em">{@render picture(pictures.mountains)}</div>
    </div>
    <div class="photo">{@render picture(pictures.sea)}</div>
  </div>
</div>

<style>
  .chat {
    display: grid;
    grid-template-rows: auto auto 1fr auto auto;
    justify-items: start;
    gap: 0.6em;
    height: 100%;
    padding-inline: 0.9em;
  }

  p {
    max-width: 13em;
    padding: 0.65em 1em;
    border-radius: 1.1em 1.1em 1.1em 0.3em;
    background: var(--key);
    line-height: 1.35;
  }

  .own {
    justify-self: end;
    border-radius: 1.1em 1.1em 0.3em;
    background: var(--ink-dim);
    color: var(--ink-inverse);
  }

  .target {
    width: 100%;
  }

  .field {
    box-sizing: border-box;
    width: 100%;
    padding: 0.7em 1.1em;
    border-radius: 1.4em;
    background: var(--key);
    color: var(--ink-dim);
  }

  .photos {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 0.4em;
    width: 100%;
    padding-block: 0.4em 2.4em;
  }

  .slot {
    border-radius: 0.9em;
    outline: 2px dotted var(--dot-off);
    outline-offset: -2px;
  }

  .photo {
    display: grid;
    place-items: center;
    box-sizing: border-box;
    aspect-ratio: 1;
    padding: 0.9em;
    border-radius: 0.9em;
    background: var(--key);
    color: var(--ink-dim);
  }

  .sent {
    background: var(--ink);
    color: var(--ink-inverse);
  }

  svg {
    width: 100%;
  }
</style>
