<script setup lang="ts">
const model = defineModel<boolean>({ default: false });
defineProps<{ label?: string; description?: string; disabled?: boolean }>();
</script>

<template>
  <!-- relative: Die unsichtbare Checkbox (sr-only, absolut) bleibt so im Schalter – sonst ragt sie aus dem Scrollbereich und macht die ganze Seite höher -->
  <label class="relative inline-flex cursor-pointer items-start gap-2.5 select-none" :class="disabled && 'pointer-events-none opacity-50'">
    <input v-model="model" type="checkbox" class="peer sr-only" :disabled="disabled" />
    <span
      class="relative mt-px h-5 w-[34px] shrink-0 rounded-full bg-line-strong transition-colors duration-200 peer-checked:bg-brand peer-focus-visible:ring-3 peer-focus-visible:ring-brand/30 after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-white after:shadow-[0_1px_2px_rgb(0_0_0/0.25)] after:transition-transform after:duration-200 after:ease-snap peer-checked:after:translate-x-3.5"
    />
    <span v-if="label || description || $slots.default" class="flex flex-col text-[14.5px] leading-snug">
      <span class="font-medium"><slot>{{ label }}</slot></span>
      <span v-if="description" class="text-[13.5px] text-ink-3">{{ description }}</span>
    </span>
  </label>
</template>
