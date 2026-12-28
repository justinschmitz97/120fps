<script lang="ts">
  import { tick } from "svelte";
  import Dots from "../Dots.svelte";
  import { demos } from "./content";
  import SampleBody, { time } from "./SampleBody.svelte";

  const id = $props.id();

  let open = $state<number | null>(0);
  let running = $state<number | null>(null);
  let isInstant = $state(false);
  let sizes = $state<ResizeObserverSize[][]>([]);
  let list: HTMLElement;

  const tallest = $derived(Math.max(0, ...sizes.map((size) => size?.[0].blockSize ?? 0)));

  /** The first sample is slow on purpose, so it only starts when somebody comes near it and has stopped scrolling. */
  function startNearby(samples: HTMLElement) {
    let rest: ReturnType<typeof setTimeout>;
    const waitForRest = () => {
      clearTimeout(rest);
      rest = setTimeout(() => {
        running = open;
        stop();
      }, 150);
    };
    const nearby = new IntersectionObserver(
      ([{ isIntersecting }]) => {
        if (!isIntersecting) return;
        nearby.disconnect();
        addEventListener("scroll", waitForRest);
        waitForRest();
      },
      { rootMargin: "800px" },
    );
    const stop = () => {
      nearby.disconnect();
      removeEventListener("scroll", waitForRest);
      clearTimeout(rest);
    };
    nearby.observe(samples);
    return stop;
  }

  async function bringIntoView(top: number) {
    if (top >= 0) return;
    await tick();
    const isCalm = isInstant || matchMedia("(prefers-reduced-motion: reduce)").matches;
    scrollBy({ top: top - 16, behavior: isCalm ? "auto" : "smooth" });
  }

  async function toggle(index: number, event: MouseEvent & { currentTarget: HTMLElement }) {
    const button = event.currentTarget;
    const next = index === open ? null : index;
    // a click by keyboard has no detail
    isInstant = event.detail === 0;
    if (next !== null && open !== null)
      bringIntoView(button.getBoundingClientRect().top - (index > open ? tallest : 0));
    open = next;
    await tick();
    // starting a slow demo blocks the page, so it waits until everything stands still
    const moving = [list, ...list.children].flatMap((element) => element.getAnimations());
    await Promise.allSettled(moving.map(({ finished }) => finished));
    if (open === next) running = next;
  }
</script>

<div
  class={{ samples: true, expanded: open !== null, instant: isInstant }}
  style:--tallest="{tallest}px"
  style:--rows={demos.length}
  bind:this={list}
  {@attach startNearby}
>
  {#each demos as demo, i}
    <div class={{ sample: true, open: i === open }}>
      <h3>
        <button type="button" aria-expanded={i === open} aria-controls="{id}-{i}" onclick={(event) => toggle(i, event)}>
          <span class="title">{demo.title}</span>
          <span class="times">
            <span class="visually-hidden">, </span>
            <span>{@render time(demo.before.ms)}</span>
            <span class="visually-hidden">, now </span>
            <svg class="dots" viewBox="0 0 5 5" aria-hidden="true"><Dots glyph="arrow" /></svg>
            <span class="after">{@render time(demo.after.ms)}</span>
          </span>
        </button>
      </h3>
      <div id="{id}-{i}" class="panel" inert={i !== open} bind:borderBoxSize={sizes[i]}>
        <SampleBody {demo} live={i === running} />
      </div>
    </div>
  {/each}
</div>

<style>
  @property --unfolded {
    syntax: "<number>";
    inherits: false;
    initial-value: 0;
  }

  /* all samples are equally tall, so going from one to the other never moves the page below */
  .samples {
    --head: calc(var(--pitch) * 43);
    --travel: calc(54 * var(--frame));

    display: flex;
    flex-direction: column;
    height: calc(var(--rows) * var(--head) + var(--tallest) * var(--unfolded));
    border-bottom: 1px solid var(--key);
    transition: --unfolded var(--travel) var(--ease-out);
  }

  .expanded {
    --unfolded: 1;
  }

  .sample {
    flex: 0 0 var(--head);
    box-sizing: border-box;
    min-height: 0;
    overflow: clip;
    border-top: 1px solid var(--key);
    transition: flex-grow var(--travel) var(--ease-out);
  }

  /* far above 1, so that rows that are still moving share exactly the height there is */
  .open {
    flex-grow: 1000;
  }

  h3 {
    height: var(--head);
  }

  button {
    display: grid;
    align-content: center;
    gap: 1rem;
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: var(--dot-edge);
    font: inherit;
    text-align: start;
    cursor: pointer;
  }

  button:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }

  .title {
    font-size: clamp(1.5rem, 3vw, 2.5rem);
    line-height: 1.1;
    transition: color var(--fast) ease;
  }

  .open .title {
    color: var(--ink);
  }

  .times {
    display: grid;
    grid-template-columns: 5.5rem auto 5rem;
    align-items: center;
    justify-content: start;
    column-gap: 1.25rem;
    font-size: 1.75rem;
    line-height: 1;
    white-space: nowrap;
    transition: opacity var(--fast) ease;
  }

  .after {
    color: var(--pass);
  }

  svg {
    width: calc(var(--pitch) * 5);
  }

  .panel {
    opacity: 0;
    transition: opacity var(--exit) ease;
  }

  .open .panel {
    opacity: 1;
    transition: opacity var(--slow) ease var(--fast);
  }

  .instant,
  .instant * {
    transition-duration: 0s;
    transition-delay: 0s;
  }

  @media (hover: hover) {
    button:hover .title {
      color: var(--ink);
    }
  }

  @media (width >= 40rem) {
    .samples {
      --head: calc(var(--pitch) * 34);
    }

    button {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .times {
      justify-items: end;
    }

    /* the tabs show the same two times */
    .open .times {
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .samples,
    .sample {
      transition: none;
    }
  }
</style>
