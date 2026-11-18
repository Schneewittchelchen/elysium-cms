<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue';

const props = withDefaults(defineProps<{ align?: 'left' | 'right'; width?: number }>(), { align: 'right', width: 220 });
const open = ref(false);
const pos = ref({ top: 0, left: 0 });
const trigger = ref<HTMLElement | null>(null);
const menu = ref<HTMLElement | null>(null);

async function toggle() {
  if (open.value) return close();
  const rect = trigger.value!.getBoundingClientRect();
  const left = props.align === 'right' ? rect.right - props.width : rect.left;
  pos.value = { top: rect.bottom + 4, left: Math.max(8, Math.min(left, window.innerWidth - props.width - 8)) };
  open.value = true;
  await nextTick();
  const h = menu.value?.offsetHeight ?? 0;
  if (pos.value.top + h > window.innerHeight - 8) pos.value.top = Math.max(8, rect.top - h - 4);
  setTimeout(() => {
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
  });
}

function close() {
  open.value = false;
  window.removeEventListener('mousedown', onOutside);
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('scroll', close, true);
}

function onOutside(e: MouseEvent) {
  if (!menu.value?.contains(e.target as Node) && !trigger.value?.contains(e.target as Node)) close();
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') close();
}

onBeforeUnmount(close);
defineExpose({ close });
</script>

<template>
  <span ref="trigger" class="inline-flex" @click.stop.prevent="toggle">
    <slot name="trigger" :open="open" />
  </span>
  <Teleport to="body">
    <div
      v-if="open"
      ref="menu"
      role="menu"
      class="fixed z-[120] animate-rise rounded-md border border-line bg-surface p-[5px] shadow-float"
      :style="{ top: `${pos.top}px`, left: `${pos.left}px`, width: `${width}px` }"
      @click="close"
    >
      <slot :close="close" />
    </div>
  </Teleport>
</template>
