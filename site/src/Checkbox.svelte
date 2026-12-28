<script module lang="ts">
  import { pathOf } from "./patterns";

  const squares = [
    [".......", ".......", ".......", "...#...", ".......", ".......", "......."],
    [".......", ".......", "..###..", "..#.#..", "..###..", ".......", "......."],
    [".......", ".#####.", ".#...#.", ".#...#.", ".#...#.", ".#####.", "......."],
    ["#######", "#.....#", "#.....#", "#.....#", "#.....#", "#.....#", "#######"],
  ].map(pathOf);
</script>

<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLInputAttributes } from "svelte/elements";
  import Dots from "./Dots.svelte";
  import Option from "./Option.svelte";

  type Props = Omit<HTMLInputAttributes, "children" | "class" | "type" | "aria-invalid" | "aria-describedby"> & {
    children: Snippet;
    description?: string;
    error?: string;
  };

  let {
    children,
    description,
    error,
    checked = $bindable(false),
    indeterminate = $bindable(false),
    ...rest
  }: Props = $props();
</script>

<div>
  <Option {description} {error} {children}>
    {#snippet input(notesId)}
      <input
        {...rest}
        type="checkbox"
        bind:checked
        bind:indeterminate
        aria-invalid={error ? "true" : undefined}
        aria-describedby={notesId}
      />
    {/snippet}
    {#snippet mark()}
      <svg viewBox="0 0 7 7" aria-hidden="true">
        {#each squares as square, i}
          <path class="fill" d={square} style:--i={i} />
        {/each}
        <g class="tick" transform="translate(1 0.5)"><Dots glyph="tick" /></g>
        <g class="dash" transform="translate(1 1)"><Dots glyph="dash" /></g>
      </svg>
    {/snippet}
  </Option>
</div>

<style>
  svg {
    --edge: var(--dot-edge);

    border-radius: calc(var(--pitch) * 2);
    box-shadow: inset 0 0 0 calc(var(--pitch) / 2) var(--edge);
  }

  /* 1.5 covers the gaps between the dots, so that they close to a surface */
  .fill {
    stroke: var(--ink);
    stroke-width: 1.5;
    opacity: 0;
    transition: opacity calc(var(--exit) * var(--moves, 1)) ease;
  }

  g {
    --lit: 0;
    --draw: var(--exit);
    --step: 0s;

    stroke: var(--ink-inverse);
    stroke-width: 1.2;
  }

  svg:is(:global(input[aria-invalid="true"] ~ *)) {
    --edge: var(--fail-strong);
  }

  @media (hover: hover) {
    svg:is(:global(input:enabled:hover ~ *)) {
      --edge: var(--ink);
    }
  }

  svg:is(:global(input:is(:checked, :indeterminate) ~ *)) {
    --edge: var(--ink);
  }

  svg:is(:global(input:is(:checked, :indeterminate) ~ *)) .fill {
    opacity: 1;
  }

  svg:is(:global(input:checked:not(:indeterminate) ~ *)) .tick,
  svg:is(:global(input:indeterminate ~ *)) .dash {
    --lit: 1;
    --draw: var(--fast);
    --step: calc(var(--frame) * 2);
  }

  @media (prefers-reduced-motion: no-preference) {
    .fill {
      stroke-width: 0;
      transition:
        stroke-width calc(var(--exit) * var(--moves, 1)) ease,
        opacity calc(var(--exit) * var(--moves, 1)) ease;
    }

    svg:is(:global(input:is(:checked, :indeterminate) ~ *)) .fill {
      stroke-width: 1.5;
      transition:
        stroke-width calc(var(--fast) * var(--moves, 1)) var(--ease-out)
          calc(var(--i) * var(--frame) * 2 * var(--moves, 1)),
        opacity 0s;
    }
  }
</style>
