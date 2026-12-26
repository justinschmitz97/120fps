<script setup lang="ts">
const text = String(performance.now() > 0);
</script>

<template>
  <p>{{ text }}</p>
</template>
