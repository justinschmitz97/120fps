<script module lang="ts">
  import { defineMeta } from "@storybook/svelte-vite";
  import RadioGroup from "../src/RadioGroup.svelte";

  const { Story } = defineMeta({ title: "RadioGroup", component: RadioGroup });
</script>

<Story
  name="Plain"
  args={{
    legend: "Framework",
    value: "svelte",
    options: [
      { value: "react", label: "React" },
      { value: "preact", label: "Preact" },
      { value: "vue", label: "Vue" },
      { value: "svelte", label: "Svelte" },
    ],
  }}
/>

<Story
  name="With descriptions"
  args={{
    legend: "What to compare with",
    value: "commit",
    options: [
      { value: "commit", label: "Last commit", description: "Shows what your open changes did." },
      { value: "main", label: "Main branch", description: "Shows what this branch did." },
      { value: "budget", label: "Fixed budget", description: "Same limits for every component." },
    ],
  }}
/>

<Story
  name="Nothing selected, one disabled"
  args={{
    legend: "Browser",
    options: [
      { value: "chromium", label: "Chromium" },
      { value: "firefox", label: "Firefox", disabled: true },
      { value: "webkit", label: "WebKit" },
    ],
  }}
/>
