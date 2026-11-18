<script setup lang="ts">
defineProps<{ title: string; eyebrow?: string; description?: string }>();
</script>

<template>
  <header class="mb-12 flex flex-wrap items-end gap-6">
    <div class="min-w-0 flex-1">
      <p v-if="eyebrow" class="mb-2 text-[14px] font-medium text-brand">{{ eyebrow }}</p>
      <h1>{{ title }}</h1>
      <p v-if="description" class="mt-3 max-w-[680px] text-[16px] leading-relaxed text-ink-3">{{ description }}</p>
    </div>
    <div v-if="$slots.default" class="flex items-center gap-2.5"><slot /></div>
  </header>
</template>
