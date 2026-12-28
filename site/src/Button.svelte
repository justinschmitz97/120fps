<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from "svelte/elements";
  import { on } from "svelte/events";
  import Dots from "./Dots.svelte";
  import type { Glyph } from "./patterns";

  type Icon = Exclude<Glyph, "core" | "dash">;
  type Content =
    { children: Snippet; icon?: Icon | Snippet } | { children?: never; icon: Icon | Snippet; "aria-label": string };
  type Progress =
    | { status?: never; busyLabel?: never; doneLabel?: never }
    | { status: "idle" | "busy" | "done"; busyLabel: string; doneLabel: string };
  type Props = Content &
    Progress &
    Omit<HTMLButtonAttributes, "children" | "class"> &
    Pick<HTMLAnchorAttributes, "href" | "target" | "rel"> & {
      variant?: "primary" | "secondary" | "ghost" | "danger";
      size?: "sm" | "md" | "lg";
    };

  let {
    children,
    icon,
    variant = "primary",
    size = "md",
    status = "idle",
    busyLabel,
    doneLabel,
    href,
    onclick,
    ...rest
  }: Props = $props();

  const announcement = $derived({ idle: "", busy: busyLabel, done: doneLabel }[status]);

  const id = $props.id();
  let lamp: SVGCircleElement;

  function followPointer(button: HTMLElement) {
    return on(button, "pointermove", (event) => {
      lamp.style.translate = `${event.offsetX}px ${event.offsetY}px`;
    });
  }

  function click(event: MouseEvent & { currentTarget: EventTarget & HTMLButtonElement }) {
    if (status === "busy") event.preventDefault();
    else onclick?.(event);
  }
</script>

<svelte:element
  this={href ? "a" : "button"}
  type={href ? undefined : "button"}
  {href}
  {...rest}
  class={["button", !children && "square"]}
  data-variant={variant}
  data-size={size}
  data-status={status}
  aria-disabled={status === "busy" || undefined}
  onclick={click}
  {@attach followPointer}
>
  <span class="core"></span>
  <span class="ring" aria-hidden="true">
    <svg>
      <radialGradient id="{id}-lamp">
        <stop offset="0.4" stop-color="var(--glow)" />
        <stop offset="1" stop-color="var(--glow)" stop-opacity="0" />
      </radialGradient>
      {#each ["unlit", "lit"] as size}
        <mask id="{id}-{size}" maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
          <rect class="outline dotted {size}" />
        </mask>
      {/each}
      <rect class="panel" width="100%" height="100%" mask="url(#{id}-unlit)" />
      <g mask="url(#{id}-lit)">
        <circle class="lamp" fill="url(#{id}-lamp)" bind:this={lamp} />
        <rect class="outline light tail" pathLength="100" />
        <rect class="outline light" pathLength="100" />
        <rect class="outline full" pathLength="100" />
      </g>
    </svg>
  </span>

  {#if children}
    <span class="stack">
      <span class={["part", status === "idle" && "shown"]}>{@render children()}</span>
      {#if busyLabel}
        <span class={["part shimmer", status === "busy" && "shown"]}>{busyLabel}</span>
        <span class={["part", status === "done" && "shown"]}>{doneLabel}</span>
      {/if}
    </span>
  {/if}
  {#if icon || busyLabel}
    <span class={["stack", icon === "arrow" && "arrow"]} aria-hidden="true">
      {#if typeof icon === "string"}
        <svg class={["part dots", status === "idle" && "shown"]} viewBox="0 0 5 5"><Dots glyph={icon} /></svg>
      {:else if icon}
        <span class={["part", status === "idle" && "shown"]}>{@render icon()}</span>
      {/if}
      {#if busyLabel}
        <svg class={["part dots drawn", status === "done" && "shown"]} viewBox="0 0 5 5"><Dots glyph="tick" /></svg>
      {/if}
    </span>
  {/if}
</svelte:element>

{#if busyLabel}
  <span class="visually-hidden" role="status">{announcement}</span>
{/if}

<style>
  .button {
    --surface: var(--key);
    --text: var(--ink);
    --text-dim: var(--ink-dim);
    --glow: var(--ink);
    --height: calc(var(--pitch) * 15);
    --wait: 0s;

    position: relative;
    isolation: isolate;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: calc(var(--pitch) * 3);
    box-sizing: border-box;
    min-height: var(--height);
    padding: 0 calc(var(--pitch) * 8);
    border: 0;
    border-radius: calc(var(--pitch) * 5);
    background: none;
    color: var(--text);
    font: 500 var(--text-md) / 1.4 var(--font-text);
    text-decoration: none;
    white-space: nowrap;
    user-select: none;
    touch-action: manipulation;
    cursor: pointer;
  }

  .button > * {
    pointer-events: none;
  }

  [data-variant="primary"] {
    --surface: var(--ink);
    --text: var(--ink-inverse);
    --text-dim: var(--ink-inverse-dim);
  }

  [data-variant="ghost"] {
    --surface: transparent;
  }

  [data-variant="danger"] {
    --surface: var(--fail-surface);
    --text: var(--fail);
    --text-dim: var(--fail);
    --glow: var(--fail-strong);
  }

  [data-size="sm"] {
    --height: calc(var(--pitch) * 11);
    font-size: var(--text-sm);
  }

  [data-size="lg"] {
    --height: calc(var(--pitch) * 19);
    font-size: var(--text-lg);
  }

  .square {
    flex: none;
    width: var(--height);
    padding: 0;
  }

  [data-status="busy"] {
    --wait: var(--slow);
    cursor: progress;
  }

  .button:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  /* solid, because a dotted line would look like the ring */
  .button:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: var(--pitch);
  }

  .core {
    position: absolute;
    inset: calc(var(--pitch) * 2);
    z-index: -1;
    border-radius: calc(var(--pitch) * 3);
    background: var(--surface);
    transition: scale var(--fast) var(--ease-out);
  }

  .button:active:not(:disabled, [aria-disabled]) .core {
    scale: 0.96;
  }

  .button:focus-visible .core {
    transition-duration: 0s;
  }

  .ring {
    position: absolute;
    inset: 0;
    z-index: -1;
    container-type: size;
  }

  .ring svg {
    display: block;
    width: 100%;
    height: 100%;
    fill: none;
  }

  .outline {
    --radius: calc(var(--pitch) * 4.5);

    x: calc(var(--pitch) / 2);
    y: calc(var(--pitch) / 2);
    width: calc(100% - var(--pitch));
    height: calc(100% - var(--pitch));
    rx: var(--radius);
  }

  .dotted {
    --gap: calc(var(--pitch) * 1.5);

    stroke: #fff;
    stroke-linecap: round;
    stroke-dasharray: 0 var(--gap);
  }

  /* stretches the gap so that a whole number of dots fits around the button */
  @supports (width: calc(1px * (1px / 1px))) {
    .dotted {
      --around: calc(2 * (100cqw + 100cqh - 2 * var(--pitch)) - (8 - 2 * pi) * var(--radius));

      stroke-dasharray: 0 calc(var(--around) / round(var(--around) / var(--gap), 1));
    }
  }

  .dotted.unlit {
    stroke-width: calc(var(--pitch) * 0.7);
  }

  .dotted.lit {
    stroke-width: var(--pitch);
  }

  .panel {
    fill: var(--dot-off);
  }

  [data-variant="ghost"] .panel {
    display: none;
  }

  .lamp {
    r: calc(var(--pitch) * 22);
    opacity: 0;
    transition: opacity var(--fast) ease;
  }

  .light,
  .full {
    stroke-width: calc(var(--pitch) * 1.5);
    opacity: 0;
  }

  .light {
    stroke: var(--glow);
    stroke-dasharray: 12 88;
    transition: opacity var(--base) ease var(--wait);
  }

  .tail {
    --start: 16;

    stroke-dasharray: 28 72;
  }

  .full {
    stroke: var(--pass-strong);
    stroke-dasharray: 100;
    stroke-dashoffset: 100;
  }

  [data-status="busy"] .light {
    opacity: 1;
    animation: orbit calc(12 * var(--fast)) linear infinite;
  }

  [data-status="busy"] .tail {
    opacity: 0.4;
  }

  [data-status="done"] .full {
    stroke-dashoffset: 0;
    opacity: 1;
    transition: stroke-dashoffset calc(2 * var(--slow)) var(--ease-out);
  }

  @keyframes orbit {
    from {
      stroke-dashoffset: var(--start, 0);
    }
    to {
      stroke-dashoffset: calc(var(--start, 0) - 100);
    }
  }

  .stack {
    display: grid;
    align-items: center;
    justify-items: start;
  }

  .dots {
    width: calc(var(--pitch) * 5);
  }

  .arrow {
    --tail: 0.65;
  }

  .part {
    --loop: paused;

    grid-area: 1 / 1;
    opacity: 0;
    visibility: hidden;
    translate: 0 calc(var(--pitch) * 2);
    transition:
      opacity var(--exit) ease var(--wait),
      visibility 0s calc(var(--wait) + var(--exit)),
      translate 0s calc(var(--wait) + var(--exit));
  }

  .shown {
    --loop: running;

    opacity: 1;
    visibility: visible;
    translate: 0 0;
    transition:
      opacity var(--base) ease var(--wait),
      visibility 0s var(--wait),
      translate var(--base) var(--ease-out) var(--wait);
  }

  .drawn {
    --lit: 0;
    --step: calc(var(--frame) * 4);
  }

  .drawn.shown {
    --lit: 1;
  }

  .shimmer {
    background: linear-gradient(100deg, var(--text-dim) 40%, var(--text) 50%, var(--text-dim) 60%) 0 0 / 300% 100%;
    background-clip: text;
    -webkit-text-fill-color: transparent;
    animation: shimmer calc(16 * var(--fast)) linear infinite;
    animation-play-state: var(--loop);
  }

  @keyframes shimmer {
    from {
      background-position: 100% 0;
    }
    to {
      background-position: 0 0;
    }
  }

  @media (hover: hover) {
    .button:hover:not(:disabled, [aria-disabled]) {
      .lamp {
        opacity: 1;
      }

      .arrow {
        --tail: 0;
        --step: calc(var(--frame) * 3);
      }
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .button:active:not(:disabled, [aria-disabled]) .core {
      scale: 1;
    }

    [data-status="busy"] .light {
      animation: none;
    }

    [data-status="done"] .full {
      transition: none;
    }

    .part {
      translate: 0 0;
    }

    .shimmer {
      background-position: 50% 0;
      animation: none;
    }
  }

  @media (forced-colors: active) {
    .button {
      border: 1px solid;
    }

    .shimmer {
      background: none;
      -webkit-text-fill-color: currentColor;
    }
  }
</style>
