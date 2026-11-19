<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { PhMagnifyingGlass, PhPuzzlePiece } from '@phosphor-icons/vue';
import Modal from '../Modal.vue';
import { typeIcon } from '../../lib/icons';
import { elementTypes, groupTypes } from '../../lib/stores';
import type { ContentType } from '../../lib/types';

const props = defineProps<{ open: boolean; allowed?: string[]; title?: string }>();
const emit = defineEmits<{ close: []; pick: [type: ContentType] }>();

const q = ref('');
const group = ref<string>('');
watch(
  () => props.open,
  () => {
    q.value = '';
    group.value = '';
  },
);

const available = computed(() => elementTypes().filter((t) => !props.allowed?.length || props.allowed.includes(t.key)));
const groups = computed(() => groupTypes(available.value));
const list = computed(() => {
  const term = q.value.trim().toLowerCase();
  return available.value
    .filter((t) => !group.value || (t.group || 'Weitere') === group.value)
    .filter((t) => !term || t.name.toLowerCase().includes(term) || t.key.includes(term) || t.description.toLowerCase().includes(term));
});
/** Ohne Filter/Suche: nach Gruppen gegliedert */
const sections = computed(() => (group.value || q.value.trim() ? [{ name: '', types: list.value }] : groupTypes(list.value)));
</script>

<template>
  <Modal :open="open" :title="title ?? 'Element hinzufügen'" subtitle="Welche Art von Inhalt soll es sein?" :width="760" @close="emit('close')">
    <div v-if="groups.length > 1" class="mb-4 flex flex-wrap gap-1.5">
      <button
        v-for="g in [{ name: '', label: 'Alle', count: available.length }, ...groups.map((x) => ({ name: x.name, label: x.name, count: x.types.length }))]"
        :key="g.name"
        type="button"
        class="inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[13.5px] font-medium transition-colors"
        :class="group === g.name ? 'bg-ink text-surface' : 'bg-sunk text-ink-2 hover:text-ink'"
        @click="group = g.name"
      >
        {{ g.label }} <span class="text-[12px] opacity-60">{{ g.count }}</span>
      </button>
    </div>
    <label class="relative mb-5 block">
      <PhMagnifyingGlass :size="16" class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3" />
      <input v-model="q" class="input pl-10" placeholder="Inhaltstyp suchen …" autofocus />
    </label>
    <section v-for="s in sections" :key="s.name" class="mb-5 last:mb-0">
    <p v-if="s.name" class="mb-2 text-[12.5px] font-medium text-ink-3">{{ s.name }}</p>
    <!-- auto-rows-fr: alle Kacheln gleich hoch, gleichmäßige Abstände -->
    <ul class="grid auto-rows-fr gap-2.5 sm:grid-cols-2">
      <li v-for="t in s.types" :key="t.key" class="min-h-0">
        <button
          type="button"
          class="group flex h-full w-full items-start gap-3.5 rounded-[12px] border border-line p-4 text-left transition-colors hover:border-brand hover:bg-brand-softer"
          @click="emit('pick', t)"
        >
          <span class="grid size-10 shrink-0 place-items-center rounded-[10px] bg-brand-soft text-brand transition-colors group-hover:bg-brand group-hover:text-on-brand">
            <component :is="typeIcon(t.icon)" :size="20" weight="duotone" />
          </span>
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="flex items-center gap-2">
              <span class="truncate text-[15px] font-semibold">{{ t.name }}</span>
              <span v-if="t.readOnly" class="badge h-5 shrink-0 px-1.5 text-[11px]"><PhPuzzlePiece :size="11" /> {{ t.source }}</span>
            </span>
            <span class="mt-1 line-clamp-2 min-h-[2.8em] text-[13.5px] leading-[1.4] text-ink-3">{{ t.description || `${t.fields.length} Felder` }}</span>
          </span>
        </button>
      </li>
    </ul>
    </section>
    <p v-if="list.length === 0" class="py-10 text-center text-ink-3">Kein passender Inhaltstyp.</p>
  </Modal>
</template>
