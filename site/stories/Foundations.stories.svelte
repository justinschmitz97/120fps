<script module lang="ts">
  import { defineMeta } from "@storybook/svelte-vite";
  import Dots from "../src/Dots.svelte";
  import Loader from "../src/Loader.svelte";
  import { glyphs, type Glyph } from "../src/patterns";

  const { Story } = defineMeta({ title: "Foundations" });

  const colors = {
    Surface: ["void", "panel", "raised", "key", "fail-surface"],
    Ink: ["ink", "ink-dim"],
    Dots: ["dot-off", "dot-edge"],
    Signal: ["pass", "pass-strong", "fail", "fail-strong", "focus"],
  };
  const names = Object.keys(glyphs) as Glyph[];
  const pitches = [3, 6, 12];
</script>

<Story name="Colors" asChild>
  <div class="sheet">
    {#each Object.entries(colors) as [group, tokens]}
      <section>
        <h2>{group}</h2>
        <ul>
          {#each tokens as token}
            <li><span class="swatch" style:background="var(--{token})"></span>{token}</li>
          {/each}
        </ul>
      </section>
    {/each}
  </div>
</Story>

<Story name="Glyphs" asChild>
  <div class="sheet">
    {#each pitches as pitch}
      <div class="glyphs" style:--pitch="{pitch}px">
        {#each names as name}
          <svg class="dots" viewBox="0 0 5 5" role="img" aria-label={name}><Dots glyph={name} /></svg>
        {/each}
        <Loader />
      </div>
    {/each}
  </div>
</Story>

<Story name="Type" asChild>
  <div class="sheet">
    <p class="display">120 fps</p>
    <p>Geist carries headlines, labels and text. Doto is for numbers from 24 px up.</p>
    <p class="small">Small text, 13 px, never darker than ink-dim.</p>
  </div>
</Story>

<style>
  .sheet {
    display: grid;
    gap: 2rem;
    max-width: 40rem;
  }

  h2 {
    margin: 0 0 0.75rem;
    color: var(--ink-dim);
    font-size: var(--text-sm);
    font-weight: 400;
  }

  ul {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: grid;
    gap: 0.5rem;
    width: 6rem;
    font-size: var(--text-sm);
  }

  .swatch {
    height: 3rem;
    border-radius: calc(var(--pitch) * 5);
    box-shadow: inset 0 0 0 1px var(--dot-off);
  }

  .glyphs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: calc(var(--pitch) * 4);
  }

  .glyphs svg {
    width: calc(var(--pitch) * 5);
  }

  p {
    margin: 0;
  }

  .display {
    font: 800 5rem / 1 var(--font-dot);
    font-variation-settings: "ROND" 100;
  }

  .small {
    color: var(--ink-dim);
    font-size: var(--text-sm);
  }
</style>
