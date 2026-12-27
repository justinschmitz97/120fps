<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import type { Snippet } from "svelte";

  let { children }: { children: Snippet } = $props();
</script>

<a href={resolve("/")}>{page.url.pathname} {@render children()}</a>
