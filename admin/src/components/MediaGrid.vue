<script setup lang="ts">
import { PhCheck, PhFilePdf, PhVideoCamera } from '@phosphor-icons/vue';
import { MEDIA_DRAG } from '../lib/stores';
import type { Media } from '../lib/types';

defineProps<{ items: Media[]; selectedId?: number | null; compact?: boolean; /** Dateien lassen sich auf Ordner ziehen */ draggable?: boolean }>();
const emit = defineEmits<{ pick: [media: Media] }>();

function onDragStart(e: DragEvent, m: Media) {
  e.dataTransfer?.setData(MEDIA_DRAG, String(m.id));
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
}
</script>

<template>
  <ul class="grid gap-3" :class="compact ? 'grid-cols-[repeat(auto-fill,minmax(120px,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(168px,1fr))]'">
    <li v-for="m in items" :key="m.id">
      <button
        type="button"
        class="group flex w-full flex-col overflow-hidden rounded-md border bg-surface text-left transition hover:-translate-y-px hover:shadow-float"
        :class="selectedId === m.id ? 'border-brand ring-2 ring-brand' : 'border-line'"
        :draggable="draggable"
        @dragstart="onDragStart($event, m)"
        @click="emit('pick', m)"
      >
        <span
          class="relative grid aspect-[4/3] place-items-center overflow-hidden bg-sunk text-ink-3"
          :class="m.mime.startsWith('image/') && 'bg-[conic-gradient(var(--line)_25%,transparent_0_50%,var(--line)_0_75%,transparent_0)] bg-[length:16px_16px]'"
        >
          <img v-if="m.mime.startsWith('image/')" :src="m.url" :alt="m.alt" loading="lazy" class="size-full object-cover" />
          <PhFilePdf v-else-if="m.mime === 'application/pdf'" :size="36" weight="duotone" />
          <PhVideoCamera v-else :size="36" weight="duotone" />
          <span v-if="selectedId === m.id" class="absolute top-2 right-2 grid size-6 place-items-center rounded-full bg-brand text-on-brand">
            <PhCheck :size="14" weight="bold" />
          </span>
        </span>
        <span class="flex flex-col gap-0.5 px-2.5 py-2">
          <span class="truncate text-[13.5px] font-medium">{{ m.originalName }}</span>
          <span class="font-mono text-[11.5px] text-ink-3 uppercase">
            {{ m.mime.split('/')[1] }}<template v-if="m.width"> · {{ m.width }}×{{ m.height }}</template>
          </span>
        </span>
      </button>
    </li>
  </ul>
</template>
