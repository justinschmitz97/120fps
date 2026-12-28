<script lang="ts">
  const CLOCKWISE = [0, 1, 2, 7, null, 3, 6, 5, 4];
</script>

<span class="loader" aria-hidden="true">
  {#each CLOCKWISE as turn}
    <i class={{ orbiting: turn !== null }} style:--turn={turn}></i>
  {/each}
</span>

<style>
  .loader {
    display: grid;
    grid-template-columns: repeat(3, var(--pitch));
    gap: var(--pitch);
  }

  i {
    height: var(--pitch);
    border-radius: 50%;
    background: currentColor;
    opacity: 0.25;
  }

  .orbiting {
    animation: decay calc(8 * var(--fast)) linear calc((var(--turn) - 8) * var(--fast)) infinite;
    animation-play-state: var(--loop, running);
  }

  @keyframes decay {
    from {
      opacity: 1;
    }
    to {
      opacity: 0.25;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .orbiting {
      animation: none;
    }

    i:nth-child(-n + 3) {
      opacity: 1;
    }
  }

  @media (forced-colors: active) {
    i {
      background: CanvasText;
    }
  }
</style>
