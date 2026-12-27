<script module lang="ts">
  import { defineMeta } from "@storybook/svelte-vite";
  import OneKeystroke from "../src/landing/OneKeystroke.svelte";

  const { Story } = defineMeta({
    title: "Landing page",
    parameters: { layout: "fullscreen" },
    globals: { backgrounds: { value: "void" } },
  });
</script>

<Story name="One keystroke" asChild><OneKeystroke /></Story>
