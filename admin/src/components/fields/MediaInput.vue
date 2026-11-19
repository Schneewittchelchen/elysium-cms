<script setup lang="ts">
import { ref, watch } from 'vue';
import { PhFilePdf, PhImage, PhVideoCamera, PhX, PhArrowsClockwise } from '@phosphor-icons/vue';
import MediaPicker from '../MediaPicker.vue';
import { getMedia } from '../../lib/stores';
import { formatBytes } from '../../lib/ui';
import type { Media } from '../../lib/types';

const props = defineProps<{ modelValue: unknown; invalid?: boolean; /** Vorschau nicht beschneiden (z. B. Logos) */ contain?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: number | null] }>();

const media = ref<Media | null>(null);
const picker = ref(false);

watch(
  () => props.modelValue,
  async (id) => {
    media.value = typeof id === 'number' ? await getMedia(id) : null;
  },
  { immediate: true },
);

function select(m: Media) {
  media.value = m;
  emit('update:modelValue', m.id);
  picker.value = false;
}
</script>

<template>
  <div>
    <div
      v-if="media"
      class="flex max-w-[520px] items-center gap-3 rounded-sm border border-line bg-surface-2 p-2"
    >
      <span class="grid size-16 shrink-0 place-items-center overflow-hidden rounded-xs bg-sunk text-ink-3">
        <img v-if="media.mime.startsWith('image/')" :src="media.url" :alt="media.alt" class="size-full" :class="contain ? 'object-contain p-1' : 'object-cover'" />
        <PhFilePdf v-else-if="media.mime === 'application/pdf'" :size="26" />
        <PhVideoCamera v-else :size="26" />
      </span>
      <div class="min-w-0 flex-1">
        <p class="truncate text-[14.5px] font-medium">{{ media.originalName }}</p>
        <p class="font-mono text-[12px] text-ink-3">
          {{ media.width ? `${media.width}×${media.height} · ` : '' }}{{ formatBytes(media.size) }}
        </p>
        <p v-if="!media.alt && media.mime.startsWith('image/')" class="text-[12.5px] text-draft">Kein Alt-Text hinterlegt</p>
      </div>
      <button type="button" class="icon-btn" title="Andere Datei wählen" @click="picker = true"><PhArrowsClockwise :size="16" /></button>
      <button type="button" class="icon-btn icon-btn-danger" title="Entfernen" @click="emit('update:modelValue', null)"><PhX :size="16" /></button>
    </div>
    <button
      v-else
      type="button"
      class="flex h-[72px] w-full max-w-[520px] items-center justify-center gap-2 rounded-sm border border-dashed text-[14px] font-medium transition-colors"
      :class="invalid ? 'border-danger text-danger' : 'border-line-strong text-ink-2 hover:border-brand hover:bg-brand-softer hover:text-brand'"
      @click="picker = true"
    >
      <PhImage :size="18" /> Datei auswählen oder hochladen
    </button>
    <MediaPicker :open="picker" @close="picker = false" @select="select" />
  </div>
</template>
