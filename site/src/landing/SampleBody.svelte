<script module lang="ts">
  export { time };
</script>

<script lang="ts">
  import CodeBlock from "../CodeBlock.svelte";
  import type { Demo } from "./content";
  import Live from "./Live.svelte";

  let { demo, live }: { demo: Demo; live: boolean } = $props();

  const id = $props.id();
  const VERSIONS = [
    { value: "before", label: "Before" },
    { value: "after", label: "After" },
  ] as const;

  let version = $state<"before" | "after">("before");

  const component = $derived(demo[version].component);
</script>

<!-- whole numbers, because the decimal point of the dot font reads as a plus -->
{#snippet time(ms: number)}<span class="number">{Math.round(ms)}</span><small>ms</small>{/snippet}

<div class="content">
  <p class="cause">{demo.cause}</p>
  <div class="versions" data-version={version}>
    <fieldset>
      <legend class="visually-hidden">Version</legend>
      {#each VERSIONS as { value, label }}
        <label data-value={value}>
          <input type="radio" class="visually-hidden" name={id} {value} bind:group={version} />
          {label}
          <span>{@render time(demo[value].ms)}</span>
        </label>
      {/each}
    </fieldset>
    {#key component}<Live component={live ? component : null} task={demo.task} />{/key}
  </div>
  <div class="fix"><CodeBlock kind="diff" title={demo.place} code={demo.fix} /></div>
</div>

<style>
  .number {
    font: 800 1em / 1 var(--font-dot);
    font-variation-settings: "ROND" 100;
  }

  small {
    margin-left: 0.35em;
    font-size: var(--text-sm);
    font-weight: 500;
  }

  .content {
    display: grid;
    gap: 2rem;
    padding-block: 1rem 4rem;
  }

  .content > * {
    min-width: 0;
  }

  .cause {
    color: var(--ink-dim);
  }

  .fix {
    max-height: calc(var(--pitch) * 96);
    overflow: auto;
    border-radius: calc(var(--pitch) * 10);
    scrollbar-width: thin;
  }

  fieldset {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  label {
    display: grid;
    gap: 0.5rem;
    padding: calc(var(--pitch) * 6) calc(var(--pitch) * 8) calc(var(--pitch) * 4);
    border-radius: calc(var(--pitch) * 10) calc(var(--pitch) * 10) 0 0;
    color: var(--dot-edge);
    font-size: var(--text-md);
    font-weight: 500;
    line-height: 1.2;
    cursor: pointer;
    transition: color var(--fast) ease;
  }

  label > span {
    font-size: clamp(2.25rem, 4vw, 3.25rem);
    line-height: 1;
  }

  label:has(:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: 4px;
  }

  label:hover {
    color: var(--ink-dim);
  }

  label:has(:checked) {
    background: var(--panel);
    color: var(--ink);
  }

  [data-value="before"]:has(:checked) > span {
    color: var(--fail);
  }

  [data-value="after"]:has(:checked) > span {
    color: var(--pass);
  }

  /* the corner under the chosen tab is closed, so tab and panel are one shape */
  [data-version="before"] {
    --corner-start: 0;
  }

  [data-version="after"] {
    --corner-end: 0;
  }

  @media (width >= 64rem) {
    .content {
      grid-template: "cause versions" auto "fix versions" 1fr / minmax(0, 1fr) minmax(0, 1fr);
      gap: 2rem 4rem;
      align-items: start;
    }

    .cause {
      grid-area: cause;
    }

    .versions {
      grid-area: versions;
    }

    .fix {
      grid-area: fix;
      max-height: none;
    }
  }
</style>
