<script lang="ts">
  import Button from "../Button.svelte";
  import Checks from "./Checks.svelte";
  import Command from "./Command.svelte";
  import CommandList from "./CommandList.svelte";
  import { commands, github } from "./content";
  import Ending from "./Ending.svelte";
  import Follow from "./Follow.svelte";
  import Report from "./Report.svelte";
  import Samples from "./Samples.svelte";
  import "./landing.css";
</script>

{#snippet githubMark()}
  <svg class="mark" viewBox="0 0 16 16">
    <path
      d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
    />
  </svg>
{/snippet}

<div class="landing">
  <main>
    <div class="sections">
      <section class="hero">
        <Checks />
        <h1>We code slow interfaces faster than ever.</h1>
        <p class="lead">120fps finds out why a frontend component is slow, and which line of your code to change.</p>
        <div>
          <div class="actions">
            <Command command={commands[0].command} />
            <Button icon={githubMark} href={github} variant="secondary" size="lg" aria-label="120fps on GitHub" />
          </div>
          <p class="aside">Free, open source. Runs on your machine, no account.</p>
        </div>
      </section>

      <section>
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
    justify-items: start;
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

  h1,
  h2 {
    font-family: var(--font-text);
    font-weight: 600;
    letter-spacing: -0.04em;
  }

  /* the W has 0.04em of empty space on its left, which shows at this size */
  h1 {
    margin-left: -0.03em;
    font-size: clamp(2.5rem, 7vw, 7.5rem);
  }

  h2 {
    max-width: 18ch;
    font-size: clamp(2rem, 5vw, 4.5rem);
  }

  .lead {
    font-size: clamp(1.125rem, 1.6vw, 1.5rem);
    line-height: 1.45;
  }

  .actions {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .mark {
    display: block;
    width: calc(var(--pitch) * 7);
    fill: currentColor;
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
