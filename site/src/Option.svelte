<script lang="ts">
  import type { Snippet } from "svelte";

  type Props = {
    input: Snippet<[notesId: string | undefined]>;
    mark: Snippet;
    children: Snippet;
    description?: string;
    error?: string;
  };

  let { input, mark, children, description, error }: Props = $props();

  const id = $props.id();
</script>

<label>
  <span class="cell">
    {@render input(description || error ? id : undefined)}
    {@render mark()}
  </span>
  <span>{@render children()}</span>
</label>
{#if description || error}
  <div class="notes" {id}>
    {#if description}<p>{description}</p>{/if}
    {#if error}<p class="error">{error}</p>{/if}
  </div>
{/if}

<style>
  label {
    display: inline-flex;
    gap: calc(var(--pitch) * 4);
    line-height: calc(var(--pitch) * 7);
    cursor: pointer;
  }

  label:has(:global(:disabled)) {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .cell {
    position: relative;
    flex: none;
    width: calc(var(--pitch) * 7);
    height: calc(var(--pitch) * 7);
  }

  .cell > :global(input) {
    position: absolute;
    top: calc(var(--pitch) * -1);
    left: calc(var(--pitch) * -1);
    width: calc(var(--pitch) * 9);
    height: calc(var(--pitch) * 9);
    margin: 0;
    opacity: 0;
    cursor: inherit;
  }

  .cell > :global(svg) {
    display: block;
    width: 100%;
    fill: none;
    stroke-linecap: round;
    transition:
      scale var(--fast) var(--ease-out),
      box-shadow var(--fast) ease;
    pointer-events: none;
  }

  .cell > :global(input:enabled:active ~ svg) {
    scale: 0.9;
  }

  .cell > :global(input:focus-visible ~ svg) {
    --moves: 0;

    outline: 2px dotted var(--focus);
    outline-offset: var(--pitch);
    transition-duration: 0s;
  }

  .notes {
    padding-inline-start: calc(var(--pitch) * 11);
    color: var(--ink-dim);
    font-size: var(--text-sm);
    line-height: calc(var(--pitch) * 6);
  }

  p {
    margin: 0;
  }

  .error {
    color: var(--fail);
  }

  @media (prefers-reduced-motion: reduce) {
    .cell > :global(input:enabled:active ~ svg) {
      scale: 1;
    }
  }

  @media (forced-colors: active) {
    .cell > :global(input) {
      opacity: 1;
    }

    .cell > :global(svg) {
      display: none;
    }
  }
</style>
