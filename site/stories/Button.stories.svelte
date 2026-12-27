<script module lang="ts">
  import { defineMeta } from "@storybook/svelte-vite";
  import Button from "../src/Button.svelte";

  const variants = ["primary", "secondary", "ghost", "danger"] as const;
  const sizes = ["lg", "md", "sm"] as const;
  const icons = ["arrow", "play", "copy", "cross", "tick"] as const;

  const { Story } = defineMeta({
    title: "Button",
    argTypes: {
      variant: { control: "inline-radio", options: variants },
      size: { control: "inline-radio", options: sizes },
      icon: { control: "inline-radio", options: icons },
      disabled: { control: "boolean" },
    },
  });
</script>

<script lang="ts">
  let status = $state<"idle" | "busy" | "done">("idle");

  function run() {
    status = "busy";
    setTimeout(() => (status = "done"), 2600);
    setTimeout(() => (status = "idle"), 5000);
  }
</script>

<Story name="Playground" args={{ variant: "primary", size: "md", icon: "arrow", disabled: false }}>
  {#snippet template(args)}
    <Button {...args}>Get started</Button>
  {/snippet}
</Story>

<Story name="Variants" asChild>
  <div class="grid">
    {#each sizes as size}
      {#each variants as variant}
        <Button {variant} {size}>{variant[0].toUpperCase() + variant.slice(1)}</Button>
      {/each}
    {/each}
  </div>
</Story>

<Story name="Run" asChild>
  <div class="row">
    {#each ["primary", "secondary"] as const as variant}
      <Button {variant} size="lg" icon="play" {status} busyLabel="Measuring" doneLabel="No slow parts" onclick={run}>
        Run benchmark
      </Button>
    {/each}
  </div>
</Story>

<Story name="Icon only" asChild>
  <div class="row">
    {#each icons as icon}
      <Button variant="secondary" {icon} aria-label={icon} />
    {/each}
  </div>
</Story>

<Story name="Link" asChild>
  <Button href="https://github.com/justinschmitz97/120fps" variant="secondary" icon="arrow">View on GitHub</Button>
</Story>

<Story name="Disabled" asChild>
  <div class="row">
    {#each variants as variant}
      <Button {variant} disabled>{variant[0].toUpperCase() + variant.slice(1)}</Button>
    {/each}
  </div>
</Story>

<style>
  .grid {
    display: grid;
    grid-template-columns: repeat(4, auto);
    align-items: center;
    justify-items: start;
    gap: 1.5rem;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
  }
</style>
