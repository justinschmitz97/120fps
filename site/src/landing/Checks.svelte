<script lang="ts">
  import Dots from "../Dots.svelte";

  const CHECKS = ["Code compiles.", "Tests pass.", "Reviewers approve.", "Frames drop."];
</script>

<ul>
  {#each CHECKS as check}
    <li>
      <svg class="dots" viewBox="0 0 5 5" aria-hidden="true"><Dots glyph="tick" /></svg>
      {check}
    </li>
  {/each}
</ul>

<style>
  ul {
    display: grid;
    gap: 0.35em;
    font: 600 clamp(1.5rem, 3vw, 2.5rem) / 1 var(--font-text);
    letter-spacing: -0.04em;
  }

  li {
    display: flex;
    align-items: center;
    gap: 0.4em;
  }

  svg {
    flex: none;
    width: calc(var(--pitch) * 5);
    color: var(--dot-off);
    translate: 0 -10%;
  }

  li:not(:last-child) svg {
    color: var(--pass-strong);
  }

  @media (width >= 64rem) {
    svg {
      width: calc(var(--pitch) * 10);
    }
  }

  @media (width > 120rem) {
    ul {
      grid-template-columns: repeat(2, max-content);
      column-gap: 1.5em;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    li:not(:last-child) svg {
      animation: light var(--base) ease;
    }
  }

  /* every tick lights up the way its check happens: in one go, test by test, with one click */
  @media (prefers-reduced-motion: no-preference) {
    /* the slow gallery on this page blocks right after loading and would swallow the first tick */
    ul {
      --begin: calc(2 * var(--slow));
    }

    li :global(path) {
      animation: pop var(--base) calc(var(--begin) + var(--at) * var(--frame)) ease-out backwards;
    }

    li:nth-child(1) :global(path) {
      --at: calc(var(--i) * 4);
    }

    li:nth-child(2) {
      & :global(path:nth-child(1)) {
        --at: 56;
      }
      & :global(path:nth-child(2)) {
        --at: 68;
      }
      & :global(path:nth-child(3)) {
        --at: 73;
      }
      & :global(path:nth-child(4)) {
        --at: 96;
      }
      & :global(path:nth-child(5)) {
        --at: 103;
      }
    }

    li:nth-child(3) :global(path) {
      --at: 156;
      animation-duration: calc(2 * var(--slow));
    }

    /* the hand of a stopwatch that nobody stops: two rounds, then it runs down on the third dot */
    li:nth-child(4) {
      --round: calc(var(--begin) + 220 * var(--frame));

      & :global(path) {
        animation:
          pass calc(24 * var(--frame)) calc(var(--round) + var(--i) * 10 * var(--frame)),
          pass calc(24 * var(--frame)) calc(var(--round) + (50 + var(--i) * 10) * var(--frame)),
          pass calc(60 * var(--frame)) calc(var(--round) + (102 + var(--i) * 24) * var(--frame));
      }

      & :global(path:nth-child(n + 4)) {
        animation-name: pass, pass, none;
      }
    }
  }

  @keyframes light {
    from {
      color: var(--dot-off);
    }
  }

  @keyframes pop {
    from {
      color: var(--dot-off);
    }
    20% {
      color: var(--ink);
    }
  }

  @keyframes pass {
    30% {
      color: var(--ink);
    }
  }
</style>
