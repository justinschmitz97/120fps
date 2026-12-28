<script lang="ts">
  import CopyButton from "../CopyButton.svelte";

  let { command }: { command: string } = $props();
</script>

<div>
  <code>{command}</code>
  <CopyButton text={command} label="Copy command" />
</div>

<style>
  div {
    display: inline-flex;
    align-items: center;
    gap: calc(var(--pitch) * 6);
    box-sizing: border-box;
    max-width: 100%;
    padding: calc(var(--pitch) * 2) calc(var(--pitch) * 2) calc(var(--pitch) * 2) calc(var(--pitch) * 7);
    border-radius: calc(var(--pitch) * 7);
    background: var(--raised);
  }

  code {
    min-width: 0;
    font: 500 1rem / 1.4 var(--font-code);
    overflow-wrap: anywhere;
  }
</style>
