<script setup lang="ts">
const end = performance.now() + 150;
while (performance.now() < end);
</script>

<template>
  <p>ready</p>
</template>
