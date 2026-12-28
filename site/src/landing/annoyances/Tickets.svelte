<script module lang="ts">
  import { REST, type SceneProps, type Script, tap } from "./finger";

  const MORE = [tap(1100), tap(2000), tap(2450), tap(2700)];
  const COUNTED_MS = 3900;
  const NEXT_MS = 160;

  export const tickets: Script = {
    lengthMs: 7600,
    moves: [
      { at: 0, to: REST, travel: 0 },
      { at: 1000, to: "more", travel: 700, dx: 1, dy: 1.1 },
      { at: 1700, to: "more", travel: 250, dx: 1.6, dy: 1.7 },
      { at: 1950, to: "more", travel: 200, dx: 1, dy: 1.1 },
      { at: 3400, to: "more", travel: 300, dx: 2, dy: 2.4 },
      { at: 5400, to: "less", travel: 600, dx: 1, dy: 1.1 },
      { at: 7200, to: REST, travel: 700 },
    ],
    touches: [...MORE, tap(5500), tap(6100), tap(6350)],
  };
</script>

<script lang="ts">
  import Dots from "../../Dots.svelte";

  let { ms }: SceneProps = $props();

  const PRICE = 24;
  const count = $derived(1 + MORE.filter((_, i) => ms >= COUNTED_MS + i * NEXT_MS).length);
</script>

<div class="order">
  <div class="tickets">
    <span>Tickets for Thursday</span>
    <div class="stepper">
      <div class="step" data-spot="less"><svg class="dots" viewBox="0 0 5 5"><Dots glyph="dash" /></svg></div>
      <strong>{count}</strong>
      <div class="step" data-spot="more"><svg class="dots" viewBox="0 0 5 5"><Dots glyph="plus" /></svg></div>
    </div>
  </div>
  <div class="button">Pay €{count * PRICE}</div>
</div>

<style>
  .order {
    display: grid;
    grid-template-rows: 1fr auto;
    box-sizing: border-box;
    height: 100%;
    padding: 0 0.9em 2.6em;
  }

  .tickets {
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 1.8em;
    color: var(--ink-dim);
  }

  .stepper {
    display: flex;
    align-items: center;
    justify-content: space-between;
    box-sizing: border-box;
    width: 100%;
    padding-inline: 0.6em;
  }

  .step {
    display: grid;
    place-items: center;
    width: 4em;
    height: 4em;
    border-radius: 50%;
    background: var(--key);
    color: var(--ink);
  }

  svg {
    width: 1.3em;
  }

  strong {
    color: var(--ink);
    font-size: 6.5em;
    font-weight: 600;
    letter-spacing: -0.04em;
    line-height: 1;
  }

  .button {
    display: grid;
    place-items: center;
    height: 3.4em;
    border-radius: 1.1em;
    background: var(--ink);
    color: var(--ink-inverse);
    font-weight: 600;
  }
</style>
