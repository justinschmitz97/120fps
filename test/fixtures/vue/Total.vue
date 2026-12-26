<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{ amount: number }>();

const total = computed(() => {
  const end = performance.now() + 150;
  while (performance.now() < end);
  return props.amount;
});
</script>

<template>
  <p>Total: {{ total }}</p>
</template>
