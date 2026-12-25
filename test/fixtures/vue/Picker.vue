<script setup lang="ts">
function pick() {
  const end = performance.now() + 300;
  while (performance.now() < end);
}
</script>

<template>
  <div @click="pick">Pick</div>
</template>
