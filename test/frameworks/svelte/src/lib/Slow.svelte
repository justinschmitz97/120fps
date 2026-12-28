<script lang="ts">
  import { total } from "#lib/total.ts";

  let { prices }: { prices: number[] } = $props();
  const sum = $derived(total(prices));
</script>

<p>{sum}</p>
