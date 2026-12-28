<script module lang="ts">
  import { isDuring, REST, type SceneProps, type Script, tap } from "./finger";

  const WORD = "hannah";
  const keys = [...WORD].map((letter, i) => ({ letter, touch: tap(1500 + i * 240) }));
  /** The app needs that long for each letter, so it falls further behind with every one. */
  const LETTER_MS = 620;

  export const search: Script = {
    lengthMs: 7000,
    moves: [
      { at: 0, to: REST, travel: 0 },
      { at: 800, to: "field", travel: 600 },
      ...keys.map(({ letter, touch }) => ({ at: touch.from, to: `key ${letter}`, travel: 180 })),
      { at: 3500, to: "people", travel: 550, dx: 5, dy: 5 },
      { at: 4400, to: "people", travel: 250, dx: 5.6, dy: 4.2 },
      { at: 6600, to: REST, travel: 700 },
    ],
    touches: [tap(850), ...keys.map(({ touch }) => touch)],
  };
</script>

<script lang="ts">
  import Dots from "../../Dots.svelte";

  let { ms }: SceneProps = $props();

  const PEOPLE = ["Alex", "Hannah", "Hannes", "Harry", "Jonas", "Noah"];
  const KEYBOARD = ["qwertyuiop", "asdfghjkl", "zxcvbnm", " "];

  const typed = $derived(WORD.slice(0, Math.max(0, Math.floor((ms - keys[0].touch.from) / LETTER_MS))));
  const found = $derived(PEOPLE.filter((name) => name.toLowerCase().includes(typed)));
  const pressed = $derived(keys.find(({ touch }) => isDuring(ms, touch))?.letter);
</script>

<div class="search">
  <div class="field" data-spot="field">
    <svg class="dots" viewBox="0 0 5 5"><Dots glyph="search" /></svg>
    <span class={["typed", { focused: ms > 1000 }]}>{typed}</span>
    {#if !typed}<span class="placeholder">Search</span>{/if}
  </div>
  <div data-spot="people">
    <ul>
      {#each found as name (name)}<li>{name}</li>{/each}
    </ul>
  </div>
  <div class="keyboard">
    {#each KEYBOARD as row}
      <div class="keys">
        {#each row as letter}
          <span class={{ key: true, pressed: letter === pressed, space: letter === " " }} data-spot="key {letter}">
            {letter}
          </span>
        {/each}
      </div>
    {/each}
  </div>
</div>

<style>
  .search {
    display: grid;
    grid-template-rows: auto 1fr auto;
    gap: 0.5em;
    height: 100%;
  }

  .field {
    display: flex;
    align-items: center;
    height: 2.8em;
    margin-inline: 0.9em;
    padding-inline: 1em;
    border-radius: 0.9em;
    background: var(--key);
  }

  svg {
    width: 1.1em;
    margin-right: 0.8em;
    color: var(--ink-dim);
  }

  .typed {
    height: 1.4em;
    border-right: 2px solid #0000;
    line-height: 1.4;
  }

  .focused {
    border-color: var(--ink);
  }

  .placeholder {
    color: var(--ink-dim);
  }

  ul {
    margin-inline: 0.9em;
  }

  li {
    display: flex;
    align-items: center;
    height: 3em;
    padding-inline: 1em;
    border-bottom: 1px solid var(--key);
  }

  .keyboard {
    display: grid;
    gap: 0.5em;
    padding: 0.7em 0.35em 2.2em;
    background: var(--raised);
  }

  .keys {
    display: flex;
    justify-content: center;
    gap: 0.28em;
  }

  .key {
    display: grid;
    place-items: center;
    width: 1.52em;
    height: 2.3em;
    border-radius: 0.35em;
    background: var(--dot-off);
  }

  .space {
    width: 9em;
  }

  .pressed {
    background: var(--ink-dim);
    color: var(--ink-inverse);
  }
</style>
