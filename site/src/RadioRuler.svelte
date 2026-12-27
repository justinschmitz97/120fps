<script lang="ts">
  import type { HTMLFieldsetAttributes } from "svelte/elements";

  type Props = Omit<HTMLFieldsetAttributes, "children" | "class"> & {
    legend: string;
    options: { value: string; label: string; disabled?: boolean }[];
    value: string;
  };

  const id = $props.id();
  let { legend, options, value = $bindable(), name = id, ...rest }: Props = $props();

  const selected = $derived(options.findIndex((option) => option.value === value));
</script>

<fieldset {...rest}>
  <legend>{legend}</legend>
  <div class="track" style:--count={options.length} style:--selected={selected}>
    {#each options as option (option.value)}
      <label>
        <input type="radio" {name} value={option.value} disabled={option.disabled} bind:group={value} />
        {option.label}
      </label>
    {/each}
    <span class="ruler"><span></span></span>
  </div>
</fieldset>

<style>
  fieldset {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  legend {
    margin-bottom: calc(var(--pitch) * 3);
    padding: 0;
    color: var(--ink-dim);
    font-size: var(--text-sm);
  }

  .track {
    position: relative;
    display: inline-grid;
    grid-auto-columns: 1fr;
    grid-auto-flow: column;
    overflow: clip;
    border-radius: calc(var(--pitch) * 5);
    background: var(--raised);
  }

  label {
    position: relative;
    display: grid;
    place-items: center;
    min-height: calc(var(--pitch) * 17);
    box-sizing: border-box;
    padding: 0 calc(var(--pitch) * 6) calc(var(--pitch) * 4);
    border-radius: calc(var(--pitch) * 5);
    color: var(--ink-dim);
    font-weight: 500;
    cursor: pointer;
    transition: color var(--fast) ease;
  }

  label:hover,
  label:has(:checked) {
    color: var(--ink);
  }

  label:has(:disabled) {
    opacity: 0.4;
    cursor: not-allowed;
  }

  label:has(:focus-visible) {
    outline: 2px dotted var(--focus);
    outline-offset: calc(var(--pitch) * -1);
  }

  input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: inherit;
  }

  .ruler {
    position: absolute;
    inset: auto 0 calc(var(--pitch) * 2);
    height: calc(var(--pitch) * 3);
    background: var(--dot-off);
    mask:
      var(--edge-fade),
      linear-gradient(90deg, #000 1px, #0000 1px) 0 100% / calc(var(--pitch) * 2) 60% repeat-x,
      linear-gradient(90deg, #000 1px, #0000 1px) 0 100% / calc(var(--pitch) * 10) 100% repeat-x;
    mask-composite: intersect, add;
    pointer-events: none;
  }

  .ruler > span {
    position: absolute;
    inset: 0 auto 0 0;
    width: calc(100% / var(--count));
    background: linear-gradient(90deg, transparent, var(--ink) 25% 75%, transparent);
    translate: calc(var(--selected) * 100%) 0;
    transition: translate var(--base) var(--ease-in-out);
  }

  .track:has(:focus-visible) .ruler > span {
    transition: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .ruler > span {
      transition: none;
    }
  }

  @media (forced-colors: active) {
    label:has(:checked) {
      outline: 2px solid;
      outline-offset: -2px;
    }
  }
</style>
