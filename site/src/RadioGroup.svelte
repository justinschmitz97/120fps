<script module lang="ts">
  import { pathOf } from "./patterns";

  const field = pathOf(["..###..", ".#####.", "#######", "#######", "#######", ".#####.", "..###.."]);
  const frame = pathOf(["..###..", ".#...#.", "#.....#", "#.....#", "#.....#", ".#...#.", "..###.."]);
</script>

<script lang="ts">
  import type { HTMLFieldsetAttributes } from "svelte/elements";
  import Dots from "./Dots.svelte";
  import Option from "./Option.svelte";

  type Props = Omit<HTMLFieldsetAttributes, "children" | "class"> & {
    legend: string;
    options: { value: string; label: string; description?: string; disabled?: boolean }[];
    value?: string;
  };

  const id = $props.id();
  let { legend, options, value = $bindable(), name = id, ...rest }: Props = $props();

  const selected = $derived(options.findIndex((option) => option.value === value));
  let route = $state({ from: 0, to: 0 });

  function select(index: number) {
    route = { from: selected < 0 ? index : selected, to: index };
    value = options[index].value;
  }

  const lights = $derived(options.map((_, rail) => lightOn(rail)));

  function lightOn(rail: number) {
    const { from, to } = route;
    if (rail < Math.min(from, to) || rail >= Math.max(from, to)) return;
    return from < to ? { direction: "down", order: rail - from } : { direction: "up", order: from - 1 - rail };
  }
</script>

<fieldset {...rest} style:--length={Math.abs(route.to - route.from)}>
  <legend>{legend}</legend>
  {#each options as option, i (option.value)}
    <div class="stop">
      <Option description={option.description}>
        {#snippet input(notesId)}
          <input
            type="radio"
            {name}
            value={option.value}
            checked={i === selected}
            disabled={option.disabled}
            aria-describedby={notesId}
            onchange={() => select(i)}
          />
        {/snippet}
        {#snippet mark()}
          <svg viewBox="0 0 7 7" aria-hidden="true">
            <path class="field" d={field} />
            <path class="frame" d={frame} />
            <g transform="translate(1 1)"><Dots glyph="core" /></g>
          </svg>
        {/snippet}
        {option.label}
      </Option>
      {#if i < options.length - 1}
        <span class="rail" data-direction={lights[i]?.direction} style:--order={lights[i]?.order}><span></span></span>
      {/if}
    </div>
  {/each}
</fieldset>

<style>
  fieldset {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  legend {
    margin-bottom: calc(var(--pitch) * 4);
    padding: 0;
    color: var(--ink-dim);
    font-size: var(--text-sm);
  }

  .stop {
    position: relative;
  }

  .stop:not(:last-child) {
    padding-bottom: calc(var(--pitch) * 5);
  }

  svg {
    overflow: visible;
    border-radius: 50%;
  }

  .field {
    stroke: var(--dot-off);
    stroke-width: 0.5;
  }

  .frame {
    stroke: var(--dot-edge);
    stroke-width: 0.7;
  }

  g {
    --lit: 0;
    --draw: var(--exit);
    --step: 0s;

    stroke: currentColor;
    stroke-width: 0.95;
  }

  @media (hover: hover) {
    svg:is(:global(input:enabled:hover ~ *)) g {
      --lit: 0.3;
    }
  }

  svg:is(:global(input:checked ~ *)) g {
    --lit: 1;
    --draw: var(--fast);
    --step: var(--frame);
  }

  .rail {
    position: absolute;
    top: calc(var(--pitch) * 8);
    bottom: var(--pitch);
    left: calc(var(--pitch) * 3);
    width: var(--pitch);
    overflow: hidden;
    background: var(--dot-off);
    mask: var(--dot-mask) 0 0 / var(--pitch) var(--pitch) no-repeat round;
  }

  .rail > span {
    position: absolute;
    inset: 0;
    background: linear-gradient(transparent, var(--ink), transparent);
    translate: 0 -100%;
  }

  /* each rail starts when the light is halfway through the one before, together they take --base */
  [data-direction] > span {
    --share: calc(var(--base) / (var(--length) + 1));

    animation: down calc(var(--share) * 2) linear calc(var(--share) * var(--order)) both;
  }

  [data-direction="up"] > span {
    animation-name: up;
  }

  @keyframes down {
    from {
      translate: 0 -100%;
    }
    to {
      translate: 0 100%;
    }
  }

  @keyframes up {
    from {
      translate: 0 100%;
    }
    to {
      translate: 0 -100%;
    }
  }

  fieldset:has(:global(:focus-visible)) .rail > span {
    animation: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .rail > span {
      animation: none;
    }
  }
</style>
