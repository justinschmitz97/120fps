<script lang="ts">
  import Button from "./Button.svelte";

  let { text, label, size }: { text: string; label: string; size?: "sm" | "md" } = $props();

  let status = $state<"idle" | "done">("idle");

  async function copy() {
    await navigator.clipboard.writeText(text);
    status = "done";
    setTimeout(() => (status = "idle"), 2000);
  }
</script>

<Button
  icon="copy"
  variant="secondary"
  {size}
  aria-label={label}
  {status}
  busyLabel="Copying"
  doneLabel="Copied"
  onclick={copy}
/>
