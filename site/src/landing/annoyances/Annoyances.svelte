<script lang="ts">
  import { prefersReducedMotion } from "svelte/motion";
  import Button from "../../Button.svelte";
  import { pathOf } from "../../patterns";
  import Call, { call } from "./Call.svelte";
  import { fingerAt, isDuring, REST, type Spot } from "./finger";
  import Gallery, { gallery } from "./Gallery.svelte";
  import Photo, { photo } from "./Photo.svelte";
  import Search, { search } from "./Search.svelte";
  import Tickets, { tickets } from "./Tickets.svelte";

  /** until then the letters of the headline next to it flip over */
  const BEGIN_MS = 3000;
  const FADE_MS = 200;
  const RING_MS = 500;
  /** the moment in the first scene that says it all without motion */
  const STILL_MS = 2780;
  const SCENES = [
    { Scene: Search, script: search },
    { Scene: Photo, script: photo },
    { Scene: Tickets, script: tickets },
    { Scene: Gallery, script: gallery },
    { Scene: Call, script: call },
  ];
  const FINGERTIP = pathOf(["..###..", ".#####.", "#######", "#######", "#######", ".#####.", "..###.."]);

  const isCalm = prefersReducedMotion.current;
  let isPlaying = $state(!isCalm);
  let isInView = $state(false);
  let current = $state(0);
  let ms = $state(isCalm ? STILL_MS : -BEGIN_MS);
  let spots = $state.raw<Record<string, Spot> | null>(null);

  const script = $derived(SCENES[current].script);
  const shownMs = $derived(Math.max(0, ms));
  const finger = $derived(spots && fingerAt(script.moves, spots, shownMs));
  const isTouching = $derived(script.touches.some((touch) => isDuring(shownMs, touch)));
  const ring = $derived(
    (shownMs - (script.touches.findLast(({ from }) => from <= shownMs)?.from ?? -RING_MS)) / RING_MS,
  );

  $effect(() => {
    if (!isPlaying || !isInView) return;
    let last = performance.now();
    let request = requestAnimationFrame(function step(now) {
      ms += Math.min(Math.max(0, now - last), 100);
      last = now;
      if (ms >= script.lengthMs) {
        current = (current + 1) % SCENES.length;
        ms = 0;
      }
      request = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(request);
  });

  function measure(screen: HTMLElement) {
    const resizing = new ResizeObserver(() => {
      const em = parseFloat(getComputedStyle(screen).fontSize);
      const box = screen.getBoundingClientRect();
      spots = Object.fromEntries(
        [...screen.querySelectorAll<HTMLElement>("[data-spot]")].map((element) => {
          const { left, top, width, height } = element.getBoundingClientRect();
          return [
            element.dataset.spot,
            { x: (left + width / 2 - box.left) / em, y: (top + height / 2 - box.top) / em },
          ];
        }),
      );
    });
    const watching = new IntersectionObserver(([entry]) => (isInView = entry.isIntersecting));
    resizing.observe(screen);
    watching.observe(screen);
    return () => {
      resizing.disconnect();
      watching.disconnect();
    };
  }
</script>

<div class="annoyances">
  <p class="visually-hidden">
    Everyday annoyances play on a phone here: letters that appear long after they were typed, a photo that does not
    follow the finger, a plus button that ignores four taps and then counts them all, a list that shoots past the photo
    you look for, and a mute button that takes itself back.
  </p>
  <div class="phone" aria-hidden="true">
    <div class="screen" {@attach measure}>
      {#each SCENES as { Scene, script }, i}
        <div class={["scene", { seen: i === current && ms < script.lengthMs - FADE_MS }]}>
          <Scene
            ms={i === current ? shownMs : 0}
            fingerAt={(at) => (spots ? fingerAt(script.moves, spots, at) : { x: 0, y: 0 })}
          />
        </div>
      {/each}
      <span class="camera"></span>
      <span class="rest" data-spot={REST}></span>
      {#if finger}
        <div class="finger" style:translate="{finger.x}em {finger.y}em">
          {#if ring < 1}<span class="ring" style:scale={0.4 + ring * 0.6} style:opacity={1 - ring}></span>{/if}
          <svg class={["dots", { touching: isTouching }]} viewBox="0 0 7 7">
            <path class="edge" d={FINGERTIP} /><path d={FINGERTIP} />
          </svg>
        </div>
      {/if}
    </div>
  </div>
  <div class="control">
    <Button
      icon={isPlaying ? "pause" : "play"}
      variant="ghost"
      size="sm"
      aria-label={isPlaying ? "Pause the examples" : "Play the examples"}
      onclick={() => (isPlaying = !isPlaying)}
    />
  </div>
</div>

<style>
  .annoyances {
    position: relative;
    container-type: inline-size;
  }

  .phone {
    position: relative;
    box-sizing: border-box;
    width: 20em;
    height: 41em;
    margin-inline: auto;
    padding: 0.5em;
    border: 0.16em solid var(--dot-edge);
    border-radius: 3.3em;
    font-size: min(5cqw, 1.0625rem);
    line-height: 1.4;
  }

  /* smaller than the phone it is seen on: at most 90% of the space in width and of the visible height */
  @media (width < 30rem) {
    .phone {
      font-size: min(4.5cqw, 2.2svh, 0.95rem);
    }
  }

  /* the keys on its sides */
  .phone::before,
  .phone::after {
    content: "";
    position: absolute;
    top: 9em;
    right: 100%;
    width: 0.2em;
    height: 5.6em;
    margin-right: 0.16em;
    border-radius: 0.2em 0 0 0.2em;
    background: linear-gradient(var(--dot-edge) 2.5em, #0000 0 3.1em, var(--dot-edge) 0);
  }

  .phone::after {
    top: 10em;
    right: auto;
    left: 100%;
    height: 3.6em;
    margin: 0 0 0 0.16em;
    border-radius: 0 0.2em 0.2em 0;
    background: var(--dot-edge);
  }

  .screen {
    position: relative;
    display: grid;
    height: 100%;
    overflow: clip;
    border-radius: 2.65em;
    background: var(--panel);
  }

  .scene {
    grid-area: 1 / 1;
    box-sizing: border-box;
    min-width: 0;
    min-height: 0;
    padding-top: 3.4em;
    opacity: 0;
    transition: opacity var(--base) ease;
  }

  .seen {
    opacity: 1;
  }

  .camera {
    position: absolute;
    top: 0.8em;
    left: 50%;
    width: 5em;
    height: 1.5em;
    border-radius: 1em;
    background: var(--void);
    translate: -50% 0;
  }

  .rest {
    position: absolute;
    right: -2em;
    bottom: 4em;
  }

  .finger {
    position: absolute;
    top: 0;
    left: 0;
  }

  .finger svg {
    position: absolute;
    inset: -1em auto auto -1em;
    width: 2em;
    opacity: 0.75;
    scale: 1.15;
    transition:
      scale var(--fast) var(--ease-out),
      opacity var(--fast) ease;
  }

  .finger .touching {
    opacity: 1;
    scale: 0.85;
  }

  .edge {
    stroke: var(--void);
    stroke-width: 1.9;
  }

  .ring {
    position: absolute;
    inset: -2em auto auto -2em;
    box-sizing: border-box;
    width: 4em;
    height: 4em;
    border: 0.22em dotted var(--dot-edge);
    border-radius: 50%;
  }

  .control {
    display: grid;
    justify-content: center;
    margin-top: 0.75rem;
  }

  @container (width >= 28rem) {
    .control {
      position: absolute;
      bottom: 0;
      left: calc(50% + 11.25rem);
      margin: 0;
    }
  }
</style>
