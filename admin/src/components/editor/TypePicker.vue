<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { PhBookmarkSimple, PhLinkSimple, PhMagnifyingGlass, PhPuzzlePiece } from '@phosphor-icons/vue';
import Modal from '../Modal.vue';
import { typeIcon } from '../../lib/icons';
import { elementTypes, groupTypes, typeByKey } from '../../lib/stores';
import { library as lib, loadLibrary } from '../../lib/library';
import type { ContentType, GlobalBlock, Template } from '../../lib/types';

const props = defineProps<{
  open: boolean;
  allowed?: string[];
  title?: string;
  /** Auf Seiten: neben neuen Elementen auch Vorlagen und globale Blöcke anbieten */
  library?: boolean;
}>();
const emit = defineEmits<{ close: []; pick: [type: ContentType]; template: [template: Template]; block: [block: GlobalBlock] }>();

const q = ref('');
const group = ref<string>('');
const mode = ref<'types' | 'templates' | 'blocks'>('types');
watch(
  () => props.open,
  (open) => {
    q.value = '';
    group.value = '';
    mode.value = 'types';
    if (open && props.library) loadLibrary(true).catch(() => null);
  },
);

const term = computed(() => q.value.trim().toLowerCase());
const available = computed(() => elementTypes().filter((t) => !props.allowed?.length || props.allowed.includes(t.key)));
const groups = computed(() => groupTypes(available.value));
const list = computed(() =>
  available.value
    .filter((t) => !group.value || (t.group || 'Weitere') === group.value)
    .filter((t) => !term.value || t.name.toLowerCase().includes(term.value) || t.key.includes(term.value) || t.description.toLowerCase().includes(term.value)),
);
/** Ohne Filter/Suche: nach Gruppen gegliedert */
const sections = computed(() => (group.value || term.value ? [{ name: '', types: list.value }] : groupTypes(list.value)));

const typeNames = (keys: string[]) => keys.map((k) => typeByKey(k)?.name ?? k).join(' · ');
const templates = computed(() => lib.templates.filter((t) => !term.value || t.name.toLowerCase().includes(term.value)));
const blocks = computed(() => lib.blocks.filter((b) => !term.value || b.name.toLowerCase().includes(term.value)));
/** Die Reiter erscheinen erst, wenn es etwas zum Wiederverwenden gibt */
const hasLibrary = computed(() => !!props.library && (lib.templates.length > 0 || lib.blocks.length > 0));
</script>

<template>
  <Modal :open="open" :title="title ?? 'Element hinzufügen'" :subtitle="mode === 'types' ? 'Welche Art von Inhalt soll es sein?' : mode === 'templates' ? 'Fügt eigenständige Kopien ein.' : 'Wird an einer Stelle gepflegt und erscheint überall, wo er steht.'" :width="760" @close="emit('close')">
    <div v-if="hasLibrary" class="seg mb-4">
      <button type="button" class="seg-item" :aria-pressed="mode === 'types'" @click="mode = 'types'">Neues Element</button>
      <button type="button" class="seg-item" :aria-pressed="mode === 'templates'" @click="mode = 'templates'">Vorlagen <span class="text-ink-3">{{ lib.templates.length }}</span></button>
      <button type="button" class="seg-item" :aria-pressed="mode === 'blocks'" @click="mode = 'blocks'">Globale Blöcke <span class="text-ink-3">{{ lib.blocks.length }}</span></button>
    </div>
    <div v-if="mode === 'types' && groups.length > 1" class="mb-4 flex flex-wrap gap-1.5">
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
      <input v-model="q" class="input pl-10" :placeholder="mode === 'types' ? 'Inhaltstyp suchen …' : mode === 'templates' ? 'Vorlage suchen …' : 'Block suchen …'" autofocus />
    </label>

    <template v-if="mode === 'types'">
      <section v-for="s in sections" :key="s.name" class="mb-5 last:mb-0">
        <p v-if="s.name" class="mb-2 text-[12.5px] font-medium text-ink-3">{{ s.name }}</p>
        <!-- auto-rows-fr: alle Kacheln gleich hoch, gleichmäßige Abstände -->
        <ul class="grid auto-rows-fr gap-2.5 grid-cols-1 sm:grid-cols-2">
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
    </template>

    <!-- Vorlagen und Blöcke: je eine Zeile – Name, was drin ist -->
    <ul v-else class="flex flex-col gap-2">
      <li v-for="item in mode === 'templates' ? templates : blocks" :key="item.id">
        <button
          type="button"
          class="group flex w-full items-center gap-3.5 rounded-[12px] border border-line px-4 py-3 text-left transition-colors hover:border-brand hover:bg-brand-softer"
          @click="'kind' in item ? emit('template', item) : emit('block', item)"
        >
          <span class="grid size-10 shrink-0 place-items-center rounded-[10px] bg-brand-soft text-brand transition-colors group-hover:bg-brand group-hover:text-on-brand">
            <component :is="'kind' in item ? PhBookmarkSimple : PhLinkSimple" :size="20" weight="duotone" />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[15px] font-semibold">{{ item.name }}</span>
            <span class="block truncate text-[13.5px] text-ink-3">{{ 'kind' in item ? typeNames(item.types) : (typeByKey(item.type)?.name ?? item.type) }}</span>
          </span>
          <span v-if="'kind' in item" class="badge shrink-0">{{ item.kind === 'page' ? 'Ganze Seite' : item.types.length === 1 ? 'Element' : `${item.types.length} Elemente` }}</span>
          <span v-else class="badge shrink-0">{{ item.usage === 0 ? 'noch nirgends' : item.usage === 1 ? 'auf 1 Seite' : `auf ${item.usage} Seiten` }}</span>
        </button>
      </li>
      <li v-if="(mode === 'templates' ? templates : blocks).length === 0" class="py-10 text-center text-ink-3">
        {{ term ? 'Nichts gefunden.' : mode === 'templates' ? 'Noch keine Vorlagen – speichere ein Element über sein Menü (···) als Vorlage.' : 'Noch keine globalen Blöcke – mache über das Menü (···) eines Elements einen daraus.' }}
      </li>
    </ul>
  </Modal>
</template>
