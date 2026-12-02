<script setup lang="ts">
withDefaults(defineProps<{ width?: 'narrow' | 'normal' | 'wide' }>(), { width: 'normal' });
</script>

<template>
  <div class="relative h-full overflow-y-auto [scrollbar-gutter:stable]">
    <div
      class="mx-auto px-8 pt-12 pb-20 lg:px-14"
      :class="{ 'max-w-[860px]': width === 'narrow', 'max-w-[1240px]': width === 'normal', 'max-w-[1520px]': width === 'wide' }"
    >
      <slot />
    </div>
  </div>
</template>
