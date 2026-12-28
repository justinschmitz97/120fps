<script lang="ts">
  import Dots from "./Dots.svelte";

  let { text }: { text: string } = $props();

  let isCopied = $state(false);

  async function copy() {
    await navigator.clipboard.writeText(text);
    isCopied = true;
    setTimeout(() => (isCopied = false), 2000);
  }
</script>

<button type="button" onclick={copy}>
  <span class="visually-hidden">Copy</span>
  <code>{text}</code>
  <svg class="dots" viewBox="0 0 5 5" aria-hidden="true"><Dots glyph={isCopied ? "tick" : "copy"} /></svg>
</button>
<span class="visually-hidden" role="status">{isCopied ? "Copied" : ""}</span>

<style>
  button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1em;
    width: 100%;
    min-width: 0;
    padding: 0;
    border: 0;
    background: none;
    color: var(--ink);
    font: inherit;
    text-align: start;
    cursor: pointer;
  }

  button:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 6px;
  }

  code {
    min-width: 0;
    font-family: var(--font-code);
    font-variant-ligatures: none;
    overflow-wrap: anywhere;
  }

  svg {
    flex: none;
    width: calc(var(--pitch) * 5);
    color: var(--dot-edge);
    transition: color var(--fast) ease;
  }

  button:hover svg {
    color: var(--ink);
  }
</style>
