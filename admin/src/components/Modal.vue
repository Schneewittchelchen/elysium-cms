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
      class="fixed inset-0 z-[100] grid animate-fade place-items-center bg-[rgb(10_22_16/0.42)] p-6 backdrop-blur-[2px]"
      @mousedown.self="emit('close')"
    >
      <div
        class="flex max-h-[calc(100vh-48px)] w-full animate-rise flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-pop"
        :style="{ maxWidth: `${width}px` }"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
      >
        <header class="flex items-start gap-3 px-[22px] pt-[18px] pb-3.5">
          <div class="min-w-0 flex-1">
            <h2 class="text-[18px] font-semibold tracking-[-0.02em]">{{ title }}</h2>
            <p v-if="subtitle" class="mt-0.5 text-[14px] text-ink-3">{{ subtitle }}</p>
          </div>
          <button class="icon-btn -mt-0.5 -mr-1.5" aria-label="Schließen" @click="emit('close')">
            <PhX :size="18" />
          </button>
        </header>
        <div class="overflow-y-auto px-[22px] pt-1 pb-[22px]">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="flex items-center justify-end gap-2 border-t border-line bg-surface-2 px-[22px] py-3.5">
          <slot name="footer" />
        </footer>
      </div>
    </div>
  </Teleport>
</template>
