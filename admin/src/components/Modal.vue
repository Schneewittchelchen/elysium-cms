<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue';
import { PhX } from '@phosphor-icons/vue';

const props = withDefaults(defineProps<{ open: boolean; title: string; width?: number; subtitle?: string }>(), { width: 520 });
const emit = defineEmits<{ close: [] }>();

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close');
}

watch(
  () => props.open,
  (open) => {
    if (open) window.addEventListener('keydown', onKey);
    else window.removeEventListener('keydown', onKey);
  },
  { immediate: true },
);
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-[100] grid animate-fade place-items-center bg-[rgb(10_22_16/0.42)] p-6 backdrop-blur-[2px] max-sm:p-3"
      @mousedown.self="emit('close')"
    >
      <div
        class="flex max-h-[calc(100dvh-24px)] sm:max-h-[calc(100dvh-48px)] w-full animate-rise flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-pop"
        :style="{ maxWidth: `${width}px` }"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
      >
        <header class="flex items-start gap-3 px-4 pt-[18px] sm:px-[22px] pb-3.5">
          <div class="min-w-0 flex-1">
            <h2 class="text-[18px] font-semibold tracking-[-0.02em]">{{ title }}</h2>
            <p v-if="subtitle" class="mt-0.5 text-[14px] text-ink-3">{{ subtitle }}</p>
          </div>
          <button class="icon-btn -mt-0.5 -mr-1.5" aria-label="Schließen" @click="emit('close')">
            <PhX :size="18" />
          </button>
        </header>
        <div class="overflow-y-auto px-4 pt-1 sm:px-[22px] pb-[22px]">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface-2 px-4 py-3.5 sm:px-[22px]">
          <slot name="footer" />
        </footer>
      </div>
    </div>
  </Teleport>
</template>
