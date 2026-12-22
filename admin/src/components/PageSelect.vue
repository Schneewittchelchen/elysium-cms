<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { PhCaretUpDown, PhFileText, PhFolderSimple, PhHouseLine, PhLinkSimple, PhTreeStructure, PhX } from '@phosphor-icons/vue';
import PagePicker from './PagePicker.vue';
import { loadPages, pageStore } from '../lib/stores';

/** Feld „Seite“: zeigt die gewählte Seite und öffnet zur Auswahl den Seitenbaum (statt eines langen Dropdowns). */
const props = withDefaults(
  defineProps<{
    modelValue: number | null;
    placeholder?: string;
    title?: string;
    allowFolders?: boolean;
    /** Zusätzliche Wahl „oberste Ebene“ (Wert null) mit diesem Text */
    rootLabel?: string;
    /** Auswahl lässt sich wieder leeren */
    clearable?: boolean;
    invalid?: boolean;
    disabled?: boolean;
  }>(),
  { placeholder: 'Seite wählen …', title: 'Seite wählen', allowFolders: false, rootLabel: '', clearable: false },
);
const emit = defineEmits<{ 'update:modelValue': [id: number | null] }>();

const open = ref(false);
onMounted(() => {
  if (!pageStore.loaded) void loadPages().catch(() => undefined);
});

const page = computed(() => (props.modelValue === null ? null : (pageStore.pages.find((p) => p.id === props.modelValue) ?? null)));
const icon = computed(() => {
  const p = page.value;
  if (!p) return PhTreeStructure;
  return p.isHome ? PhHouseLine : p.kind === 'folder' ? PhFolderSimple : p.kind === 'link' ? PhLinkSimple : PhFileText;
});

function select(id: number | null) {
  emit('update:modelValue', id);
  open.value = false;
}
</script>

<template>
  <div class="relative min-w-0">
    <button
      type="button"
      class="input flex w-full items-center gap-2 pr-8 text-left"
      :class="[invalid && 'border-danger', clearable && modelValue !== null && 'pr-[60px]']"
      :disabled="disabled"
      @click="open = true"
    >
      <template v-if="page">
        <component :is="icon" :size="16" class="shrink-0 text-ink-3" />
        <span class="truncate">{{ page.title }}</span>
        <span class="truncate font-mono text-[12.5px] text-ink-3 max-sm:hidden">{{ page.path }}</span>
      </template>
      <template v-else-if="modelValue === null && rootLabel">
        <PhTreeStructure :size="16" class="shrink-0 text-ink-3" />
        <span class="truncate">{{ rootLabel }}</span>
      </template>
      <span v-else-if="modelValue !== null" class="truncate text-ink-3">Seite #{{ modelValue }} (gibt es nicht mehr)</span>
      <span v-else class="truncate text-ink-3">{{ placeholder }}</span>
    </button>
    <button
      v-if="clearable && modelValue !== null && !disabled"
      type="button"
      class="icon-btn icon-btn-sm absolute top-1/2 right-7 -translate-y-1/2"
      title="Auswahl entfernen"
      @click="emit('update:modelValue', null)"
    >
      <PhX :size="14" />
    </button>
    <PhCaretUpDown :size="14" class="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-ink-3" />
    <PagePicker :open="open" :selected-id="modelValue" :title="title" :allow-folders="allowFolders" :root-label="rootLabel" @close="open = false" @select="select" />
  </div>
</template>
