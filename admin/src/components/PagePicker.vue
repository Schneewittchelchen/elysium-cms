<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { PhCaretRight, PhCheck, PhFileText, PhFolderSimple, PhHouseLine, PhLinkSimple, PhMagnifyingGlass, PhTreeStructure } from '@phosphor-icons/vue';
import Modal from './Modal.vue';
import EmptyState from './EmptyState.vue';
import { buildTree, loadPages, pageStore, type TreeNode } from '../lib/stores';
import type { Page } from '../lib/types';

/**
 * Seite aus dem Seitenbaum wählen – aufklappbar wie der Baum links, mit Suche. Ersetzt überall die langen
 * Dropdowns mit allen Seitennamen.
 */
const props = withDefaults(
  defineProps<{
    open: boolean;
    selectedId?: number | null;
    title?: string;
    /** Ordner sind wählbar (z. B. als Ziel für einen Import) – für Links nicht */
    allowFolders?: boolean;
    /** Zusätzliche Wahl „oberste Ebene“ mit diesem Text */
    rootLabel?: string;
  }>(),
  { selectedId: null, title: 'Seite wählen', allowFolders: false, rootLabel: '' },
);
const emit = defineEmits<{ close: []; select: [id: number | null] }>();

const q = ref('');
const search = ref<HTMLInputElement | null>(null);
const expanded = reactive(new Set<number>());

const tree = computed(() => buildTree(pageStore.pages));
const selectable = (p: Page) => props.allowFolders || p.kind !== 'folder';
const iconOf = (p: Page) => (p.isHome ? PhHouseLine : p.kind === 'folder' ? PhFolderSimple : p.kind === 'link' ? PhLinkSimple : PhFileText);
/** Wie im Seitenbaum: Die Farbe des Symbols zeigt den Stand (grün = live, orange = Änderungen offen, grau = Entwurf) */
const colorOf = (p: Page) => (p.kind === 'folder' || p.status !== 'published' ? 'text-ink-3' : p.contentChanged ? 'text-draft' : 'text-published');

/** Sichtbare Zeilen: der aufgeklappte Baum – oder bei einer Suche alle Treffer als flache Liste */
const rows = computed(() => {
  const out: { node: TreeNode; depth: number }[] = [];
  const needle = q.value.trim().toLowerCase();
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      if (needle) {
        if (n.page.title.toLowerCase().includes(needle) || n.page.path.toLowerCase().includes(needle)) out.push({ node: n, depth: 0 });
        walk(n.children);
      } else {
        out.push({ node: n, depth: n.depth });
        if (expanded.has(n.page.id)) walk(n.children);
      }
    }
  };
  walk(tree.value);
  return out;
});

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    q.value = '';
    if (!pageStore.loaded) await loadPages().catch(() => undefined);
    // Oberste Ebene offen, dazu der Weg zur gewählten Seite
    expanded.clear();
    for (const n of tree.value) expanded.add(n.page.id);
    let cursor = pageStore.pages.find((p) => p.id === props.selectedId);
    while (cursor?.parentId != null) {
      expanded.add(cursor.parentId);
      const parentId: number = cursor.parentId;
      cursor = pageStore.pages.find((p) => p.id === parentId);
    }
    await nextTick();
    search.value?.focus();
    document.getElementById('page-picker-selected')?.scrollIntoView({ block: 'center' });
  },
);

function toggle(id: number) {
  if (expanded.has(id)) expanded.delete(id);
  else expanded.add(id);
}
function pick(n: TreeNode) {
  if (selectable(n.page)) emit('select', n.page.id);
  else if (!q.value) toggle(n.page.id);
}
/** Enter wählt den einzigen bzw. ersten wählbaren Treffer der Suche */
function pickFirst() {
  const first = q.value.trim() ? rows.value.find((r) => selectable(r.node.page)) : null;
  if (first) emit('select', first.node.page.id);
}
</script>

<template>
  <Modal :open="open" :title="title" :width="560" @close="emit('close')">
    <label class="relative mb-3 block">
      <PhMagnifyingGlass :size="15" class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
      <input ref="search" v-model="q" class="input pl-9" placeholder="Titel oder Pfad suchen …" autocomplete="off" data-1p-ignore @keydown.enter.prevent="pickFirst" />
    </label>

    <div class="-mx-2 h-[min(52vh,460px)] overflow-y-auto px-2">
      <button
        v-if="rootLabel && !q"
        type="button"
        class="mb-1 flex h-9 w-full items-center gap-2 rounded-sm px-2 text-left text-[14.5px] transition-colors"
        :class="selectedId === null ? 'bg-brand-softer font-medium text-brand' : 'hover:bg-sunk'"
        @click="emit('select', null)"
      >
        <PhTreeStructure :size="16" class="ml-[22px] shrink-0" :class="selectedId === null ? '' : 'text-ink-3'" />
        <span class="truncate">{{ rootLabel }}</span>
        <PhCheck v-if="selectedId === null" :size="15" weight="bold" class="ml-auto shrink-0" />
      </button>

      <ul v-if="rows.length" role="tree">
        <li v-for="{ node, depth } in rows" :key="node.page.id" role="treeitem" :aria-selected="node.page.id === selectedId">
          <div
            :id="node.page.id === selectedId ? 'page-picker-selected' : undefined"
            class="flex h-9 items-center rounded-sm pr-2 transition-colors"
            :class="node.page.id === selectedId ? 'bg-brand-softer text-brand' : 'hover:bg-sunk'"
            :style="{ paddingLeft: `${4 + depth * 20}px` }"
          >
            <button
              v-if="node.children.length && !q"
              type="button"
              class="grid size-[22px] shrink-0 place-items-center rounded-xs text-ink-3 hover:bg-line hover:text-ink"
              :aria-label="expanded.has(node.page.id) ? 'Zuklappen' : 'Aufklappen'"
              @click="toggle(node.page.id)"
            >
              <PhCaretRight :size="12" weight="bold" class="transition-transform" :class="expanded.has(node.page.id) && 'rotate-90'" />
            </button>
            <span v-else class="size-[22px] shrink-0" />
            <button
              type="button"
              class="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
              :class="!selectable(node.page) && 'text-ink-3'"
              :title="selectable(node.page) ? undefined : 'Ordner haben keine eigene Adresse – wähle eine Seite darin'"
              @click="pick(node)"
            >
              <component :is="iconOf(node.page)" :size="16" class="shrink-0" :class="colorOf(node.page)" />
              <span class="truncate text-[14.5px]" :class="node.page.id === selectedId && 'font-medium'">{{ node.page.title }}</span>
              <span class="min-w-[72px] truncate font-mono text-[12px] text-ink-3 max-sm:hidden">{{ node.page.path }}</span>
              <span v-if="node.page.kind !== 'folder' && node.page.status !== 'published'" class="ml-auto shrink-0 text-[12px] text-ink-3">Entwurf</span>
              <span v-else-if="node.page.contentChanged" class="ml-auto shrink-0 text-[12px] text-ink-3">Änderungen offen</span>
            </button>
          </div>
        </li>
      </ul>
      <EmptyState v-else :icon="PhMagnifyingGlass" :title="q ? 'Keine Seite gefunden' : 'Noch keine Seiten'" :text="q ? 'Versuch es mit einem anderen Begriff.' : 'Lege zuerst eine Seite im Seitenbaum an.'" />
    </div>
  </Modal>
</template>
