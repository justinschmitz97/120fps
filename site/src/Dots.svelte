<svelte:options namespace="svg" />

<script lang="ts">
  import { glyphs, type Glyph } from "./patterns";

  let { glyph }: { glyph: Glyph } = $props();
</script>

{#each glyphs[glyph] as column, i}
  <path d={column} style:--i={i} />
{/each}

<style>
  path {
    opacity: calc(var(--lit, 1) * (1 - var(--tail, 0) * (1 - var(--i) / 4)));
    transition: opacity calc(var(--draw, var(--fast)) * var(--moves, 1)) ease
      calc(var(--i) * var(--step, var(--frame)) * var(--moves, 1));
  }

  @media (prefers-reduced-motion: reduce) {
    path {
      transition-delay: 0s;
    }
  }
</style>
