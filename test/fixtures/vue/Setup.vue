<script setup lang="ts">
import Label from "./Label.vue";

const end = performance.now() + 150;
while (performance.now() < end);
</script>

<template>
  <Label />
</template>
