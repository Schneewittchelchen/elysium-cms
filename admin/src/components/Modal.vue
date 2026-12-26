<script lang="ts">
/** Offene Dialoge, der oberste zuletzt – eine Rückfrage liegt so immer über dem Dialog, aus dem sie kommt */
const openModals: symbol[] = [];
</script>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { PhX } from '@phosphor-icons/vue';

const props = withDefaults(defineProps<{ open: boolean; title: string; width?: number; subtitle?: string }>(), { width: 520 });
const emit = defineEmits<{ close: [] }>();

const id = Symbol('modal');
const layer = ref(100);

function onKey(e: KeyboardEvent) {
  // Nur der oberste Dialog schließt sich
  if (e.key === 'Escape' && openModals.at(-1) === id) emit('close');
}
function leave() {
  window.removeEventListener('keydown', onKey);
  const at = openModals.indexOf(id);
  if (at !== -1) openModals.splice(at, 1);
}

watch(
  () => props.open,
  (open) => {
    leave();
    if (!open) return;
    // Unter den Aufklappmenüs (120) bleiben
    layer.value = Math.min(100 + openModals.length, 119);
    openModals.push(id);
    window.addEventListener('keydown', onKey);
  },
  { immediate: true },
);
onBeforeUnmount(leave);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-[100] grid animate-fade place-items-center bg-[rgb(10_22_16/0.42)] p-6 backdrop-blur-[2px] max-sm:p-3"
      :style="{ zIndex: layer }"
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
