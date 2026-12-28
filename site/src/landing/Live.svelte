<script lang="ts">
  import type { ComponentType } from "react";
  import Island from "./Island.svelte";
  import { FRAMES_ALLOWED, framesIn, recordLag } from "./lag";

  let { component, task }: { component: ComponentType | null; task: string } = $props();

  let lag = $state(0);
</script>

<div class="live" {@attach recordLag((ms) => (lag = ms))}>
  <span class="task">{task}</span>
  <!-- the gallery measures its covers when it mounts, and in a closed row they have no size -->
  <div class="slot">
    {#if component}<Island {component} />{/if}
  </div>
  <div class="device">
    <span class="frames" style:--frames={framesIn(lag)} style:--allowed={FRAMES_ALLOWED} aria-hidden="true"></span>
    <p>
      <span>Your device</span>
      {#if lag}<span>{Math.round(lag)} ms</span>{/if}
    </p>
  </div>
</div>

<style>
  .live {
    --corner: calc(var(--pitch) * 10);

    display: grid;
    gap: calc(var(--pitch) * 5);
    min-width: 0;
    padding: calc(var(--pitch) * 8);
    border-radius: var(--corner-start, var(--corner)) var(--corner-end, var(--corner)) var(--corner) var(--corner);
    background: var(--panel);
  }

  .task {
    font-weight: 500;
    line-height: 1.2;
  }

  /* as tall as every demo, so a demo that starts later moves nothing */
  .slot {
    min-height: calc(var(--pitch) * 110);
  }

  .slot > :global(*) {
    animation: appear var(--base) ease;
  }

  .device {
    display: grid;
    gap: calc(var(--pitch) * 3);
  }

  p {
    display: flex;
    justify-content: space-between;
    max-width: none;
    color: var(--ink-dim);
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
  }

  /* one dot is one frame of 120 per second, red from 100 ms on */
  .frames {
    --cell: calc(var(--pitch) * 2);

    height: var(--cell);
    background: linear-gradient(
      90deg,
      var(--ink) calc(min(var(--frames), var(--allowed)) * var(--cell)),
      var(--fail-strong) 0 calc(var(--frames) * var(--cell)),
      var(--dot-off) 0
    );
    mask: var(--dot-mask) 0 0 / var(--cell) var(--cell);
  }

  @keyframes appear {
    from {
      opacity: 0;
    }
  }
</style>
