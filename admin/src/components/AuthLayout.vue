<script setup lang="ts">
import BrandMark from './BrandMark.vue';
withDefaults(defineProps<{ width?: number }>(), { width: 400 });
</script>

<template>
  <div class="relative flex min-h-full flex-col items-center bg-paper px-6 py-14">
    <!-- dezenter Lichtschein oben, kein Muster -->
    <div
      class="pointer-events-none absolute inset-x-0 top-0 h-[360px] bg-[radial-gradient(60%_100%_at_50%_0%,var(--brand-softer),transparent)]"
      aria-hidden="true"
    />
    <div class="relative flex w-full flex-1 flex-col items-center justify-center" :style="{ maxWidth: `${width}px` }">
      <BrandMark :size="44" class="mb-6" />
      <slot />
    </div>
    <p class="relative mt-10 text-[13px] text-ink-3">Elysium CMS · Headless CMS</p>
  </div>
</template>
