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
</style>
