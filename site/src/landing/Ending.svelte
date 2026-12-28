<script lang="ts">
  import { pathOf } from "../patterns";
  import Command from "./Command.svelte";
  import { github } from "./content";

  const SIGN = [
    "..#...###...###...##.............",
    ".##..#...#.#...#.#..#............",
    "..#......#.#...#.#....####...####",
    "..#.....#..#...#.###..#...#.#....",
    "..#....#...#...#.#....#...#..###.",
    "..#...#....#...#.#....#...#.....#",
    ".###.#####..###..#....####..####.",
    "......................#..........",
    "......................#..........",
  ];
  const size = { width: SIGN[0].length, height: SIGN.length };
  const word = pathOf(SIGN);
  const board = pathOf(SIGN.map((row) => "#".repeat(row.length)));

  function followPointer(event: PointerEvent & { currentTarget: HTMLElement }) {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--x", `${event.clientX - left}px`);
    event.currentTarget.style.setProperty("--y", `${event.clientY - top}px`);
  }
</script>

{#snippet dots(shape: string, name: string)}
  <svg class="dots {name}" viewBox="0 0 {size.width} {size.height}"><path d={shape} /></svg>
{/snippet}

<footer>
  <div class="ask">
    <h2>Now time yours.</h2>
    <Command command="npx 120fps src/ui" />
  </div>
  <div class="sign" aria-hidden="true" onpointermove={followPointer}>
    {@render dots(board, "board")}
    {@render dots(word, "word")}
    <div class="lamp">{@render dots(board, "")}</div>
    <div class="lamp bright">{@render dots(word, "")}</div>
  </div>
  <div class="links">
    <a href={github}>Source</a>
    <a href="{github}/blob/main/CHANGELOG.md">Changelog</a>
    <a href="{github}/issues">Report a problem</a>
    <p>MIT license</p>
  </div>
</footer>

<style>
  footer {
    display: grid;
    padding-block: 2rem 3rem;
    gap: clamp(2.5rem, 5vw, 5rem);
  }

  :global([data-fresh]) footer {
    content-visibility: auto;
    contain-intrinsic-height: auto 600px;
    margin-inline: calc(var(--gutter) * -1);
    padding-inline: var(--gutter);
  }

  .ask {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    justify-content: space-between;
    gap: 2rem;
  }

  h2 {
    margin: 0;
    font: 600 clamp(2rem, 5vw, 4.5rem) / 1 var(--font-text);
    letter-spacing: -0.04em;
  }

  .sign {
    --x: -100vw;
    --y: 0px;

    position: relative;
  }

  .sign svg {
    display: block;
    width: 100%;
  }

  .word,
  .lamp {
    position: absolute;
    inset: 0;
  }

  .board {
    color: oklch(0.2 0 0);
  }

  .word {
    color: var(--ink);
  }

  /* the dots stand still, only the light under the pointer moves */
  .lamp {
    color: var(--dot-off);
    opacity: 0;
    mask: radial-gradient(circle clamp(5rem, 14vw, 13rem) at var(--x) var(--y), #000, #0000);
    transition: opacity var(--slow) ease;
  }

  .bright {
    color: var(--pass-strong);
  }

  @media (hover: hover) {
    .sign:hover .lamp {
      opacity: 1;
    }
  }

  /* the sign switches on from left to right while the end of the page comes into view */
  @media (prefers-reduced-motion: no-preference) {
    @supports (animation-timeline: view()) {
      .word {
        mask: linear-gradient(90deg, #000 40%, #0000 60%) 0 0 / 250% 100%;
        animation: switch-on linear both;
        animation-timeline: view();
        animation-range: entry 30% entry 100%;
      }
    }
  }

  @keyframes switch-on {
    from {
      mask-position: 100% 0;
    }
    to {
      mask-position: 0 0;
    }
  }

  .links {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 2rem;
    color: var(--ink-dim);
    font-size: var(--text-md);
  }

  a {
    padding-block: 0.25rem;
    color: inherit;
    text-decoration: none;
    transition: color var(--fast) ease;
  }

  a:hover {
    color: var(--ink);
    text-decoration: underline;
    text-underline-offset: 0.25em;
  }

  p {
    margin: 0;
    padding-block: 0.25rem;
  }

  @media (width >= 40rem) {
    p {
      margin-left: auto;
    }
  }
</style>
