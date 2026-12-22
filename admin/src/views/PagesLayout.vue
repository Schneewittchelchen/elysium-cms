<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageTree from '../components/tree/PageTree.vue';
import NewPageModal from '../components/NewPageModal.vue';
import NameModal from '../components/NameModal.vue';
import { deliveryOrigin, errorMessage, http } from '../lib/api';
import { loadPages, pageStore } from '../lib/stores';
import { visualTreeHidden } from '../lib/visual';
import { compact } from '../lib/viewport';
import { confirmDialog, storage, toast } from '../lib/ui';
import type { TreeAction } from '../components/tree/treeContext';
import type { Page } from '../lib/types';

const route = useRoute();
const router = useRouter();
const selectedId = computed(() => (route.params.id ? Number(route.params.id) : null));
/** Dieselbe Seitenbaum-Ansicht dient dem Formular-Editor (/pages) und dem visuellen Editor (/visual) */
const base = computed(() => (route.meta.treeBase as string | undefined) ?? '/pages');

onMounted(() => loadPages().catch((e) => toast.error(errorMessage(e))));

// Breite des Seitenbaums per Ziehen am Trenner (Doppelklick = Standard); wird gemerkt
// Beim visuellen Bearbeiten zählt die Website: Dort ist der Baum von Haus aus schmaler (eigene gemerkte Breite)
const isVisual = base.value === '/visual';
const TREE_DEFAULT = isVisual ? 250 : 330;
const TREE_MIN = 240;
const TREE_MAX = 640;
const widthStore = storage<number>(isVisual ? 'tree-width-visual' : 'tree-width', TREE_DEFAULT);
const treeWidth = ref(Math.min(TREE_MAX, Math.max(TREE_MIN, widthStore.get())));
const resizing = ref(false);

function startResize(e: PointerEvent) {
  if (e.button !== 0) return;
  e.preventDefault();
  const handle = e.currentTarget as HTMLElement;
  handle.setPointerCapture(e.pointerId);
  const startX = e.clientX;
  const startWidth = treeWidth.value;
  resizing.value = true;
  // iframes (Vorschau) würden sonst die Mausbewegung schlucken
  document.documentElement.classList.add('is-resizing');
  const move = (ev: PointerEvent) => {
    const next = startWidth + ev.clientX - startX;
    treeWidth.value = Math.min(TREE_MAX, Math.max(TREE_MIN, next));
  };
  const stop = () => {
    resizing.value = false;
    document.documentElement.classList.remove('is-resizing');
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', stop);
    handle.removeEventListener('pointercancel', stop);
    widthStore.set(treeWidth.value);
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', stop);
  handle.addEventListener('pointercancel', stop);
}

function resizeByKey(e: KeyboardEvent) {
  const step = e.shiftKey ? 48 : 16;
  if (e.key === 'ArrowLeft') treeWidth.value = Math.max(TREE_MIN, treeWidth.value - step);
  else if (e.key === 'ArrowRight') treeWidth.value = Math.min(TREE_MAX, treeWidth.value + step);
  else return;
  e.preventDefault();
  widthStore.set(treeWidth.value);
}

function resetWidth() {
  treeWidth.value = TREE_DEFAULT;
  widthStore.set(TREE_DEFAULT);
}


const newPage = ref<{ open: boolean; parentId: number | null; index?: number }>({ open: false, parentId: null });

// „Neue Seite“ aus der Spotlight-Suche (?new=1)
watch(
  () => route.query.new,
  (flag) => {
    if (!flag) return;
    newPage.value = { open: true, parentId: null };
    router.replace({ query: {} });
  },
  { immediate: true },
);

function siblingIndex(page: Page) {
  return pageStore.pages
    .filter((p) => p.parentId === page.parentId)
    .sort((a, b) => a.sorting - b.sorting)
    .findIndex((p) => p.id === page.id);
}

/** Verschiebt lokal sofort (fühlt sich direkt an) und gleicht danach mit dem Server ab. */
function applyMoveLocally(payload: { id: number; parentId: number | null; index: number }) {
  const pages = pageStore.pages.map((p) => ({ ...p }));
  const moving = pages.find((p) => p.id === payload.id);
  if (!moving) return;
  const oldParent = moving.parentId;
  const siblings = pages.filter((p) => p.parentId === payload.parentId && p.id !== payload.id).sort((a, b) => a.sorting - b.sorting);
  siblings.splice(Math.min(payload.index, siblings.length), 0, moving);
  moving.parentId = payload.parentId;
  siblings.forEach((p, i) => (p.sorting = i));
  if (oldParent !== payload.parentId) {
    pages.filter((p) => p.parentId === oldParent).sort((a, b) => a.sorting - b.sorting).forEach((p, i) => (p.sorting = i));
  }
  pageStore.pages = pages;
}

async function onMove(payload: { id: number; parentId: number | null; index: number }) {
  const before = pageStore.pages;
  applyMoveLocally(payload);
  try {
    const page = await http.post<Page>(`/api/admin/pages/${payload.id}/move`, { parentId: payload.parentId, index: payload.index });
    await loadPages();
    toast.success(`Verschoben → ${page.path}`);
  } catch (err) {
    pageStore.pages = before;
    toast.error(errorMessage(err));
  }
}

/** Seite, deren Inhalt gerade als Vorlage gespeichert wird */
const templateFor = ref<Page | null>(null);
async function saveTemplate(name: string) {
  if (!templateFor.value) return;
  try {
    await http.post('/api/admin/templates', { name, pageId: templateFor.value.id });
    templateFor.value = null;
    toast.success('Als Vorlage gespeichert – wählbar beim Anlegen neuer Seiten');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function onAction(action: TreeAction, page: Page) {
  try {
    switch (action) {
      case 'add-child':
        newPage.value = { open: true, parentId: page.id };
        break;
      case 'add-after':
        newPage.value = { open: true, parentId: page.parentId, index: siblingIndex(page) + 1 };
        break;
      case 'duplicate': {
        const copy = await http.post<Page>(`/api/admin/pages/${page.id}/duplicate`);
        await loadPages();
        toast.success('Seite dupliziert');
        router.push(`${base.value}/${copy.id}`);
        break;
      }
      case 'template':
        templateFor.value = page;
        break;
      case 'publish':
      case 'unpublish':
        await http.patch(`/api/admin/pages/${page.id}`, { status: action === 'publish' ? 'published' : 'draft' });
        await loadPages();
        toast.success(action === 'publish' ? 'Veröffentlicht' : 'Zurückgezogen');
        break;
      case 'json':
        window.open(`${deliveryOrigin}/page${page.path === '/' ? '' : page.path}${page.status === 'draft' ? '?preview=1' : ''}`, '_blank', 'noopener');
        break;
      case 'delete': {
        const children = pageStore.pages.filter((p) => p.parentId === page.id).length;
        const ok = await confirmDialog({
          title: 'Seite löschen?',
          message: children
            ? `„${page.title}“ und alle Unterseiten samt Inhalten wandern in den Papierkorb. Dort lassen sie sich 30 Tage lang wiederherstellen.`
            : `„${page.title}“ wandert samt Inhalten in den Papierkorb. Dort lässt sie sich 30 Tage lang wiederherstellen.`,
          confirmLabel: 'In den Papierkorb',
          danger: true,
        });
        if (!ok) return;
        const res = await http.del<{ deleted: number }>(`/api/admin/pages/${page.id}`);
        await loadPages();
        toast.success(res.deleted > 1 ? `${res.deleted} Seiten in den Papierkorb gelegt` : 'Seite in den Papierkorb gelegt');
        if (selectedId.value && !pageStore.pages.some((p) => p.id === selectedId.value)) router.push(base.value);
        break;
      }
    }
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function onCreated(page: Page) {
  newPage.value.open = false;
  await loadPages();
  toast.success('Seite angelegt');
  router.push(`${base.value}/${page.id}`);
}
</script>

<template>
  <div class="flex h-full">
    <!-- Schmal: erst der Baum, dann die Seite – jeweils über die ganze Breite -->
    <aside v-show="compact ? !selectedId : !(isVisual && visualTreeHidden)" data-tour="page-tree" class="relative shrink-0 bg-surface-2/70 lg:border-r lg:border-line" :style="{ width: compact ? '100%' : `${treeWidth}px` }">
      <PageTree
        :pages="pageStore.pages"
        :selected-id="selectedId"
        :loading="pageStore.loading"
        :link-base="base"
        @move="onMove"
        @action="onAction"
        @create="newPage = { open: true, parentId: null }"
      />
      <!-- Trenner: ziehen ändert die Breite, Doppelklick setzt zurück -->
      <div
        v-if="!compact"
        role="separator"
        aria-orientation="vertical"
        aria-label="Breite des Seitenbaums"
        :aria-valuenow="treeWidth"
        :aria-valuemin="TREE_MIN"
        :aria-valuemax="TREE_MAX"
        tabindex="0"
        title="Ziehen zum Anpassen · Doppelklick: Standardbreite"
        class="group/resize absolute inset-y-0 -right-[5px] z-20 w-[9px] cursor-col-resize touch-none outline-none"
        @pointerdown="startResize"
        @dblclick="resetWidth"
        @keydown="resizeByKey"
      >
        <span
          class="absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 transition-colors duration-150 group-hover/resize:bg-brand/50 group-focus-visible/resize:bg-brand"
          :class="resizing && '!bg-brand'"
        />
      </div>
    </aside>
    <section v-show="!compact || selectedId" class="min-w-0 flex-1">
      <RouterView :key="String(route.params.id ?? 'index')" />
    </section>
    <NewPageModal
      :open="newPage.open"
      :parent-id="newPage.parentId"
      :index="newPage.index"
      @close="newPage.open = false"
      @created="onCreated"
    />
    <NameModal
      :open="!!templateFor"
      title="Seite als Vorlage speichern"
      subtitle="Gespeichert wird der Inhalt der Seite, wie er jetzt ist. Neue Seiten können damit starten."
      :initial="templateFor?.title"
      @close="templateFor = null"
      @submit="saveTemplate"
    />
  </div>
</template>
