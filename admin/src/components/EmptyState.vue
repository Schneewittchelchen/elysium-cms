<script setup lang="ts">
import type { Component } from 'vue';
defineProps<{ icon?: Component; title: string; text?: string }>();
</script>

<template>
  <div class="flex flex-col items-center gap-2.5 px-6 py-14 text-center text-ink-3">
    <span v-if="icon" class="mb-1.5 grid size-[54px] place-items-center rounded-[14px] bg-brand-soft text-brand">
      <component :is="icon" :size="26" weight="duotone" />
    </span>
    <h3 class="text-[16px] text-ink">{{ title }}</h3>
    <p v-if="text" class="max-w-[380px]">{{ text }}</p>
    <div v-if="$slots.default" class="mt-2"><slot /></div>
  </div>
</template>
