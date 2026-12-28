<script module lang="ts">
  import { defineMeta } from "@storybook/svelte-vite";
  import RadioRuler from "../src/RadioRuler.svelte";

  const { Story } = defineMeta({ title: "RadioRuler", component: RadioRuler });
</script>

<Story
  name="Package manager"
  args={{
    legend: "Install with",
    value: "npm",
    options: ["npm", "pnpm", "yarn", "bun"].map((name) => ({ value: name, label: name })),
  }}
/>

<Story
  name="One disabled"
  args={{
    legend: "Slow down the processor",
    value: "4",
    options: [
      { value: "1", label: "1×" },
      { value: "4", label: "4×" },
      { value: "6", label: "6×", disabled: true },
    ],
  }}
/>
