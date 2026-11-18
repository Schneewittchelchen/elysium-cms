<script setup lang="ts">
withDefaults(defineProps<{ size?: number; wordmark?: boolean }>(), { size: 28, wordmark: false });
</script>

<template>
  <span class="inline-flex items-center gap-2">
    <svg :width="size" :height="size" viewBox="0 0 32 32" aria-hidden="true" class="shrink-0">
      <rect width="32" height="32" rx="9" fill="var(--brand)" />
      <path
        d="M9 21.5v-7.2a2.3 2.3 0 0 1 4.6 0v7.2M13.6 14.3a2.3 2.3 0 0 1 4.6 0v7.2M18.2 14.3a2.3 2.3 0 0 1 4.6 0v7.2"
        fill="none"
        stroke="var(--on-brand)"
        stroke-width="2.1"
        stroke-linecap="round"
      />
    </svg>
    <span v-if="wordmark" class="text-[18px] leading-none font-semibold tracking-[-0.03em] text-ink">Mediend</span>
  </span>
</template>
