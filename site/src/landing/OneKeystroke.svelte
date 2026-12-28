<script lang="ts">
  import Annoyances from "./annoyances/Annoyances.svelte";
  import Checks from "./Checks.svelte";
  import Command from "./Command.svelte";
  import CommandList from "./CommandList.svelte";
  import { commands, github } from "./content";
  import Ending from "./Ending.svelte";
  import Follow from "./Follow.svelte";
  import Headline from "./Headline.svelte";
  import Report from "./Report.svelte";
  import Samples from "./Samples.svelte";
  import "./landing.css";
</script>

<div class="landing">
  <main>
    <div class="sections">
      <section class="hero">
        <Checks />
        <Headline />
        <p class="lead">120fps finds out why a frontend component is slow, and which line of your code to change.</p>
        <div>
          <Command command={commands[0].command} />
          <p class="aside">Free, <a href={github}>open source</a>. Runs on your machine, no account.</p>
        </div>
        <div class="annoyances"><Annoyances /></div>
      </section>

      <section class="strip">
        <h2>Your code has 8.3&nbsp;ms.</h2>
        <p class="lead">
          Many screens show 120 pictures a second. Code that takes longer misses the next one. Move across the dots.
        </p>
        <Follow />
      </section>

      <section>
        <h2>You have probably shipped one of these:</h2>
        <div class="samples">
          <p>on a mid-range phone</p>
          <Samples />
        </div>
      </section>

      <section>
        <h2>What one command gives you.</h2>
        <Report />
      </section>

      <section>
        <h2>Start with the component that annoys you.</h2>
        <CommandList />
      </section>
    </div>
  </main>

  <Ending />
</div>

<style>
  .landing {
    --gap: clamp(7rem, 16vw, 14rem);

    padding-inline: var(--gutter);
  }

  .hero {
    --headline: clamp(2.5rem, 7vw, 7.5rem);

    justify-items: start;
    grid-template-columns: minmax(0, 1fr);
  }

  .annoyances {
    justify-self: stretch;
    margin-top: 2rem;
  }

  @media (width >= 56rem) {
    .hero {
      grid-template: repeat(3, auto) 1fr / calc(7.6 * var(--headline)) minmax(0, 1fr);
      column-gap: clamp(2rem, 4vw, 4rem);
    }

    .annoyances {
      grid-area: 1 / 2 / span 4;
      align-self: center;
      margin: 0;
    }
  }

  .sections {
    display: grid;
    gap: var(--gap);
    min-width: 0;
    padding-block: clamp(2.5rem, 4vw, 4rem) var(--gap);
  }

  section {
    display: grid;
    gap: 2rem;
    min-width: 0;
  }

  /* laid out only when somebody comes near; as wide as the page, so the focus rings at the edges are not cut off */
  :global([data-fresh]) .hero ~ section {
    content-visibility: auto;
    contain-intrinsic-height: auto 1200px;
    margin-inline: calc(var(--gutter) * -1);
    padding-inline: var(--gutter);
  }

  /* covers half the gap above and below, so nothing around it moves */
  .strip {
    margin: calc(var(--gap) / -2) calc(var(--gutter) * -1);
    padding: calc(var(--gap) / 2) var(--gutter);
    background: oklch(0.18 0 0);
  }

  h2 {
    max-width: 18ch;
    font-family: var(--font-text);
    font-size: clamp(2rem, 5vw, 4.5rem);
    font-weight: 600;
    letter-spacing: -0.04em;
  }

  .lead {
    font-size: clamp(1.125rem, 1.6vw, 1.5rem);
    line-height: 1.45;
  }

  .aside {
    margin-top: 0.75rem;
    color: var(--ink-dim);
    font-size: var(--text-md);
  }

  .samples {
    min-width: 0;
    margin-top: 1rem;
  }

  .samples > p {
    width: fit-content;
    margin: 0 0 0.75rem auto;
    color: var(--ink-dim);
    font-size: var(--text-sm);
  }
</style>
