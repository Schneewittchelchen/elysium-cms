<script setup lang="ts">
defineProps<{ label?: string; hint?: string; error?: string; required?: boolean; for?: string }>();
</script>

<template>
  <div class="flex min-w-0 flex-col gap-1.5">
    <div v-if="label || $slots.aside" class="flex items-baseline gap-1.5">
      <label v-if="label" :for="$props.for" class="text-[13.5px] font-semibold text-ink-2">
        {{ label }}<span v-if="required" class="ml-0.5 font-bold text-brand">*</span>
      </label>
      <span class="flex-1" />
      <slot name="aside" />
    </div>
    <slot />
    <p v-if="error" class="text-xs font-medium text-danger">{{ error }}</p>
    <p v-else-if="hint" class="text-xs text-ink-3">{{ hint }}</p>
  </div>
</template>
