<script lang="ts">
  import CodeBlock from "../CodeBlock.svelte";
  import CopyLine from "../CopyLine.svelte";
  import Dots from "../Dots.svelte";
  import { automatic, commands } from "./content";
</script>

<div class="list">
  {#each commands as { title, command }}
    <div class="row">
      <h3>{title}</h3>
      <div class="command"><CopyLine text={command} /></div>
    </div>
  {/each}
  {#each automatic as { title, text, where, file, code }}
    <details>
      <summary class="row">
        <h3>{title}</h3>
        <span class="file">
          {where}
          <svg class="dots" viewBox="0 0 5 5" aria-hidden="true"><Dots glyph="play" /></svg>
        </span>
      </summary>
      <div class="content">
        <p>{text}</p>
        <CodeBlock title={file} {code} />
      </div>
    </details>
  {/each}
</div>

<style>
  .list {
    min-width: 0;
    margin-top: 1rem;
    border-bottom: 1px solid var(--key);
  }

  .row {
    display: grid;
    gap: 0.5rem 3rem;
    align-items: center;
    padding-block: 1.375rem;
    border-top: 1px solid var(--key);
  }

  summary {
    list-style: none;
    cursor: pointer;
  }

  summary::-webkit-details-marker {
    display: none;
  }

  summary:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 4px;
  }

  .command {
    min-width: 0;
    font-size: 1rem;
  }

  .file {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--ink-dim);
    font-size: 1rem;
  }

  svg {
    flex: none;
    width: calc(var(--pitch) * 5);
    color: var(--dot-edge);
    transition: rotate var(--fast) var(--ease-out);
  }

  summary:hover svg {
    color: var(--ink);
  }

  [open] svg {
    rotate: 90deg;
  }

  .content {
    display: grid;
    gap: 1.5rem 3rem;
    align-items: start;
    padding-block: 0.5rem 2.5rem;
  }

  p {
    color: var(--ink-dim);
  }

  @media (prefers-reduced-motion: reduce) {
    svg {
      transition: none;
    }
  }

  @media (width >= 64rem) {
    .row,
    .content {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
</style>
