<script module lang="ts">
  import { defineMeta } from "@storybook/svelte-vite";
  import CodeBlock from "../src/CodeBlock.svelte";
  import { ciStep, search } from "../src/landing/content";

  const { Story } = defineMeta({ title: "CodeBlock", component: CodeBlock });
</script>

<Story name="Change" args={{ kind: "diff", title: search.place, code: search.fix }} />

<Story name="Snippet" args={{ title: "Steps for the pull request", code: ciStep }} />

<Story name="Console output" args={{ kind: "output", title: search.command, code: search.before.output }} />
