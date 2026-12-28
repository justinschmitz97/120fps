<script module lang="ts">
  import { defineMeta } from "@storybook/svelte-vite";
  import Checkbox from "../src/Checkbox.svelte";

  const { Story } = defineMeta({
    title: "Checkbox",
    argTypes: {
      description: { control: "text" },
      error: { control: "text" },
      checked: { control: "boolean" },
      indeterminate: { control: "boolean" },
      disabled: { control: "boolean" },
    },
  });

  const timings = ["Mount", "Update", "Interaction"];
</script>

<script lang="ts">
  let picked = $state(["Mount"]);
  const everything = $derived(picked.length === timings.length);
</script>

<Story name="Playground" args={{ description: "Exits with code 1 when a component is too slow.", checked: true }}>
  {#snippet template(args)}
    <Checkbox {...args}>Fail the build</Checkbox>
  {/snippet}
</Story>

<Story name="States" asChild>
  <div class="grid">
    <Checkbox>Off</Checkbox>
    <Checkbox disabled>Off, disabled</Checkbox>
    <Checkbox checked>On</Checkbox>
    <Checkbox checked disabled>On, disabled</Checkbox>
    <Checkbox indeterminate>Mixed</Checkbox>
    <Checkbox indeterminate disabled>Mixed, disabled</Checkbox>
    <Checkbox error="Accept the license to go on.">I accept the license</Checkbox>
  </div>
</Story>

<Story name="Select all" asChild>
  <fieldset>
    <legend>What to measure</legend>
    <Checkbox
      bind:checked={() => everything, (on) => (picked = on ? [...timings] : [])}
      indeterminate={picked.length > 0 && !everything}
    >
      Everything
    </Checkbox>
    <div class="nested">
      {#each timings as timing}
        <Checkbox
          bind:checked={
            () => picked.includes(timing),
            (on) => (picked = on ? [...picked, timing] : picked.filter((other) => other !== timing))
          }
        >
          {timing}
        </Checkbox>
      {/each}
    </div>
  </fieldset>
</Story>

<Story name="Large" asChild>
  <div style:--pitch="12px" style:font-size="2rem">
    <Checkbox checked>One dot per frame</Checkbox>
  </div>
</Story>

<style>
  .grid {
    display: grid;
    grid-template-columns: auto auto;
    gap: 1.25rem 3rem;
  }

  fieldset {
    margin: 0;
    padding: 0;
    border: 0;
  }

  legend {
    margin-bottom: 0.75rem;
    padding: 0;
    color: var(--ink-dim);
    font-size: var(--text-sm);
  }

  .nested {
    display: grid;
    gap: 0.75rem;
    margin-top: 0.75rem;
    padding-inline-start: calc(var(--pitch) * 11);
  }
</style>
