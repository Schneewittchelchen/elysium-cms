<script setup lang="ts">
import { computed, onBeforeUnmount, provide, reactive, ref, toRef, watch } from 'vue';
import { PhFileText, PhFolderSimple, PhHouseLine, PhLinkSimple, PhMagnifyingGlass, PhPlus, PhX } from '@phosphor-icons/vue';
import PageTreeNode from './PageTreeNode.vue';
import TreeMenu from './TreeMenu.vue';
import { TREE_KEY, indentFor, type DragState, type DropZone, type TreeAction } from './treeContext';
import { buildTree } from '../../lib/stores';
import { can } from '../../lib/session';
import { storage } from '../../lib/ui';
import type { Page } from '../../lib/types';

export interface MovePayload {
  id: number;
  parentId: number | null;
  index: number;
}

const props = withDefaults(defineProps<{ pages: Page[]; selectedId: number | null; loading?: boolean; linkBase?: string }>(), { linkBase: '/pages' });
const emit = defineEmits<{
  move: [payload: MovePayload];
  action: [action: TreeAction, page: Page];
  create: [];
}>();

const tree = computed(() => buildTree(props.pages));
const byId = computed(() => new Map(props.pages.map((p) => [p.id, p])));

// ---------------------------------------------------------------- Auf-/Zuklappen

const expandedStore = storage<number[]>('tree-expanded', []);
const expanded = reactive(new Set<number>(expandedStore.get()));
const persist = () => expandedStore.set([...expanded]);

function toggle(id: number, open?: boolean) {
  const next = open ?? !expanded.has(id);
  if (next) expanded.add(id);
  else expanded.delete(id);
  persist();
}

watch(
  () => [props.pages, props.selectedId] as const,
  () => {
    if (expandedStore.get().length === 0) for (const p of props.pages) if (p.parentId === null) expanded.add(p.id);
    let cursor = props.selectedId != null ? byId.value.get(props.selectedId) : undefined;
    while (cursor?.parentId != null) {
      expanded.add(cursor.parentId);
      cursor = byId.value.get(cursor.parentId);
    }
  },
  { immediate: true },
);

// ---------------------------------------------------------------- Hilfen

function siblingsOf(parentId: number | null, exclude?: number) {
  return props.pages.filter((p) => p.parentId === parentId && p.id !== exclude).sort((a, b) => a.sorting - b.sorting || a.id - b.id);
}

function depthOf(id: number): number {
  let d = 0;
  let cursor = byId.value.get(id);
  while (cursor?.parentId != null) {
    d++;
    cursor = byId.value.get(cursor.parentId);
  }
  return d;
}

/** Liegt `id` im Teilbaum von `ancestorId` (inkl. sich selbst)? */
function isWithin(ancestorId: number, id: number): boolean {
  let cursor = byId.value.get(id);
  while (cursor) {
    if (cursor.id === ancestorId) return true;
    cursor = cursor.parentId != null ? byId.value.get(cursor.parentId) : undefined;
  }
  return false;
}

const hasChildren = (id: number) => props.pages.some((p) => p.parentId === id);

// ---------------------------------------------------------------- Drag & Drop (Pointer statt HTML5-DnD)

const container = ref<HTMLElement | null>(null);
const drag = reactive<DragState>({ id: null, x: 0, y: 0, overId: null, zone: null, depth: 0 });
const flashId = ref<number | null>(null);
const indicatorTop = ref(0);

let pending: { page: Page; x: number; y: number; pointerId: number; touch: boolean } | null = null;
/** Mit dem Finger: kurz halten, dann ziehen – sonst ließe sich der Baum nicht scrollen */
let holdTimer: ReturnType<typeof setTimeout> | undefined;
let expandTimer: ReturnType<typeof setTimeout> | null = null;
let scrollFrame = 0;
let scrollSpeed = 0;

const dragged = computed(() => (drag.id !== null ? byId.value.get(drag.id) : undefined));
const draggedCount = computed(() => (drag.id === null ? 0 : props.pages.filter((p) => p.id !== drag.id && isWithin(drag.id!, p.id)).length));

function startDrag(e: PointerEvent, page: Page) {
  if (e.button !== 0 || !can('pages.edit')) return;
  if ((e.target as HTMLElement).closest('[data-no-drag]')) return;
  pending = { page, x: e.clientX, y: e.clientY, pointerId: e.pointerId, touch: e.pointerType === 'touch' };
  if (pending.touch) {
    holdTimer = setTimeout(beginDrag, 400);
    window.addEventListener('touchmove', holdScroll, { passive: false });
    window.addEventListener('contextmenu', swallowClick, { capture: true });
  }
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', cancelDrag);
}

function beginDrag() {
  if (!pending) return;
  drag.id = pending.page.id;
  drag.x = pending.x;
  drag.y = pending.y;
  document.body.style.userSelect = 'none';
  document.body.style.cursor = 'grabbing';
  window.addEventListener('keydown', onKeyDuringDrag);
}

/** Während des Ziehens scrollt der Finger nicht */
function holdScroll(e: TouchEvent) {
  if (drag.id !== null && e.cancelable) e.preventDefault();
}

function onPointerMove(e: PointerEvent) {
  if (!pending) return;
  if (drag.id === null) {
    if (Math.hypot(e.clientX - pending.x, e.clientY - pending.y) < (pending.touch ? 10 : 5)) return;
    // Finger bewegt, bevor lange genug gehalten: Das ist Scrollen
    if (pending.touch) return cancelDrag();
    beginDrag();
  }
  drag.x = e.clientX;
  drag.y = e.clientY;
  hitTest();
  autoScroll(e.clientY);
}

function hitTest() {
  const el = (document.elementFromPoint(drag.x, drag.y) as HTMLElement | null)?.closest<HTMLElement>('[data-tree-id]');
  const box = container.value?.getBoundingClientRect();
  clearExpandTimer();

  if (!el || !box) {
    // Unterhalb des letzten Eintrags: ans Ende der obersten Ebene
    if (box && drag.y > box.top && drag.y < box.bottom && drag.x > box.left && drag.x < box.right) {
      const roots = siblingsOf(null, drag.id!);
      const last = roots[roots.length - 1];
      const lastEl = last && container.value?.querySelector<HTMLElement>(`[data-tree-id="${last.id}"]`);
      if (last && lastEl && drag.y > lastEl.getBoundingClientRect().bottom) {
        setTarget(last.id, 'after', 0, lastEl);
        return;
      }
    }
    drag.overId = drag.zone = null;
    return;
  }

  const id = Number(el.dataset.treeId);
  if (drag.id === null || isWithin(drag.id, id)) {
    drag.overId = drag.zone = null;
    return;
  }

  const rect = el.getBoundingClientRect();
  const rel = (drag.y - rect.top) / rect.height;
  let zone: DropZone = rel < 0.3 ? 'before' : rel > 0.7 ? 'after' : 'inside';
  let depth = depthOf(id);
  // „Hinter“ eine aufgeklappte Seite mit Kindern = erste Unterseite
  if (zone === 'after' && expanded.has(id) && hasChildren(id)) depth += 1;
  if (zone === 'inside') depth += 1;
  setTarget(id, zone, depth, el);

  if (zone === 'inside' && hasChildren(id) && !expanded.has(id)) {
    expandTimer = setTimeout(() => toggle(id, true), 550);
  }
}

function setTarget(id: number, zone: DropZone, depth: number, el: HTMLElement) {
  drag.overId = id;
  drag.zone = zone;
  drag.depth = depth;
  const rect = el.getBoundingClientRect();
  const box = container.value!.getBoundingClientRect();
  const y = zone === 'before' ? rect.top : rect.bottom;
  indicatorTop.value = y - box.top + container.value!.scrollTop;
}

function autoScroll(y: number) {
  const box = container.value?.getBoundingClientRect();
  if (!box) return;
  const edge = 48;
  scrollSpeed = y < box.top + edge ? -Math.ceil((box.top + edge - y) / 4) : y > box.bottom - edge ? Math.ceil((y - (box.bottom - edge)) / 4) : 0;
  if (scrollSpeed && !scrollFrame) {
    const step = () => {
      if (!scrollSpeed || drag.id === null) {
        scrollFrame = 0;
        return;
      }
      container.value!.scrollTop += scrollSpeed;
      hitTest();
      scrollFrame = requestAnimationFrame(step);
    };
    scrollFrame = requestAnimationFrame(step);
  }
}

function onPointerUp() {
  const wasDragging = drag.id !== null;
  if (wasDragging) {
    const target = drag.overId !== null && drag.zone ? byId.value.get(drag.overId) : undefined;
    if (target) commitDrop(drag.id!, target, drag.zone!);
    // Der nachfolgende Klick würde sonst den Link der gezogenen Seite öffnen
    window.addEventListener('click', swallowClick, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallowClick, { capture: true }), 50);
  }
  cancelDrag();
}

function swallowClick(e: Event) {
  e.preventDefault();
  e.stopPropagation();
}

function onKeyDuringDrag(e: KeyboardEvent) {
  if (e.key === 'Escape') cancelDrag();
}

function clearExpandTimer() {
  if (expandTimer) clearTimeout(expandTimer);
  expandTimer = null;
}

function cancelDrag() {
  clearTimeout(holdTimer);
  window.removeEventListener('touchmove', holdScroll);
  window.removeEventListener('contextmenu', swallowClick, { capture: true });
  pending = null;
  drag.id = drag.overId = drag.zone = null;
  scrollSpeed = 0;
  clearExpandTimer();
  document.body.style.userSelect = '';
  document.body.style.cursor = '';
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', cancelDrag);
  window.removeEventListener('keydown', onKeyDuringDrag);
}

onBeforeUnmount(cancelDrag);

function commitDrop(id: number, target: Page, zone: DropZone) {
  if (id === target.id) return;
  let payload: MovePayload;
  if (zone === 'inside') {
    payload = { id, parentId: target.id, index: siblingsOf(target.id, id).length };
    toggle(target.id, true);
  } else if (zone === 'after' && expanded.has(target.id) && hasChildren(target.id)) {
    payload = { id, parentId: target.id, index: 0 };
  } else {
    const siblings = siblingsOf(target.parentId, id);
    payload = { id, parentId: target.parentId, index: siblings.findIndex((s) => s.id === target.id) + (zone === 'after' ? 1 : 0) };
  }
  emit('move', payload);
  flash(id);
}

function flash(id: number) {
  flashId.value = null;
  requestAnimationFrame(() => {
    flashId.value = id;
    setTimeout(() => flashId.value === id && (flashId.value = null), 1400);
  });
}

// ---------------------------------------------------------------- Tastatur: Alt + Pfeile

function keyMove(e: KeyboardEvent, page: Page) {
  if (!e.altKey || !can('pages.edit') || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();
  const siblings = siblingsOf(page.parentId);
  const i = siblings.findIndex((s) => s.id === page.id);
  let payload: MovePayload | null = null;
  if (e.key === 'ArrowUp' && i > 0) payload = { id: page.id, parentId: page.parentId, index: i - 1 };
  if (e.key === 'ArrowDown' && i < siblings.length - 1) payload = { id: page.id, parentId: page.parentId, index: i + 1 };
  if (e.key === 'ArrowRight' && i > 0) {
    const newParent = siblings[i - 1]!;
    payload = { id: page.id, parentId: newParent.id, index: siblingsOf(newParent.id).length };
    toggle(newParent.id, true);
  }
  if (e.key === 'ArrowLeft' && page.parentId !== null) {
    const parent = byId.value.get(page.parentId)!;
    const parentSiblings = siblingsOf(parent.parentId);
    payload = { id: page.id, parentId: parent.parentId, index: parentSiblings.findIndex((s) => s.id === parent.id) + 1 };
  }
  if (payload) {
    emit('move', payload);
    flash(page.id);
    // Fokus nach dem Neuzeichnen wiederherstellen
    setTimeout(() => container.value?.querySelector<HTMLElement>(`[data-tree-id="${page.id}"] a`)?.focus(), 60);
  }
}

provide(TREE_KEY, {
  expanded,
  toggle,
  selectedId: toRef(props, 'selectedId'),
  flashId,
  drag,
  startDrag,
  keyMove,
  isDragged: (id: number) => drag.id !== null && isWithin(drag.id, id),
  linkTo: (id: number) => `${props.linkBase}/${id}`,
  action: (action, page) => emit('action', action, page),
});

// ---------------------------------------------------------------- Suche

const query = ref('');
const results = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return [];
  return props.pages.filter((p) => p.title.toLowerCase().includes(q) || p.path.toLowerCase().includes(q)).slice(0, 50);
});

const ghostIcon = computed(() => {
  const p = dragged.value;
  if (!p) return PhFileText;
  return p.isHome ? PhHouseLine : p.kind === 'folder' ? PhFolderSimple : p.kind === 'link' ? PhLinkSimple : PhFileText;
});
</script>

<template>
  <div class="flex h-full flex-col">
    <header data-tree-head class="flex items-center gap-2 px-5 pt-5 pb-4 lg:pt-7">
      <h2 class="text-[22px] font-semibold tracking-[-0.03em]">Seiten</h2>
      <span class="mt-1 text-[13px] text-ink-3 tabular-nums">{{ pages.length }}</span>
      <span class="flex-1" />
      <slot name="header-actions" />
      <!-- Punkte-Menü für den ganzen Baum: alle veröffentlichen, alle Seiten übersetzen -->
      <TreeMenu />
      <button v-if="can('pages.create')" data-tour="page-new" class="btn btn-primary btn-sm" @click="emit('create')">
        <PhPlus :size="14" weight="bold" /> Neu
      </button>
    </header>

    <div class="px-4 pb-3">
      <label class="relative block">
        <PhMagnifyingGlass :size="16" class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3" />
        <input v-model="query" class="input min-h-10 bg-surface pl-10 text-[14.5px]" placeholder="Seite oder Pfad suchen …" />
        <button v-if="query" class="icon-btn icon-btn-sm absolute top-1/2 right-1.5 -translate-y-1/2" aria-label="Suche leeren" @click="query = ''">
          <PhX :size="13" />
        </button>
      </label>
    </div>

    <div ref="container" class="relative min-h-0 flex-1 overflow-y-auto px-3 pb-10">
      <!-- Suchergebnisse -->
      <ul v-if="query" class="flex flex-col gap-0.5">
        <li v-for="p in results" :key="p.id">
          <RouterLink
            :to="`${linkBase}/${p.id}`"
            class="flex flex-col rounded-[10px] px-3 py-2 text-ink no-underline hover:bg-ink/[0.045] hover:no-underline"
            :class="selectedId === p.id && 'bg-ink/[0.07]'"
          >
            <span class="text-[14.5px] font-medium">{{ p.title }}</span>
            <span class="truncate font-mono text-[12px] text-ink-3">{{ p.path }}</span>
          </RouterLink>
        </li>
        <li v-if="results.length === 0" class="px-3 py-8 text-center text-[14px] text-ink-3">Keine Treffer</li>
      </ul>

      <template v-else>
        <div v-if="pages.length && !pages.some((p) => p.isHome)" class="mx-1 mb-3 rounded-[12px] bg-draft-soft px-3.5 py-3 text-[13.5px] leading-snug text-ink-2">
          <p class="font-medium text-ink">Noch keine Startseite</p>
          <p class="mt-0.5">Öffne eine Seite und gib unter Eigenschaften als Slug <code class="rounded-xs bg-surface px-1">/</code> ein.</p>
        </div>

        <div v-if="loading && pages.length === 0" class="flex flex-col gap-2 px-2 pt-2">
          <span v-for="i in 6" :key="i" class="h-7 animate-pulse rounded-[10px] bg-sunk" :style="{ marginLeft: `${(i % 3) * 22}px` }" />
        </div>
        <ul v-else role="tree" aria-label="Seitenbaum" class="flex flex-col gap-1">
          <PageTreeNode v-for="node in tree" :key="node.page.id" :node="node" />
        </ul>

        <!-- Einfügelinie -->
        <div
          v-if="drag.id !== null && drag.overId !== null && drag.zone !== 'inside'"
          class="pointer-events-none absolute right-4 z-20 h-[2px] -translate-y-1/2 rounded-full bg-brand transition-[top,left] duration-75"
          :style="{ top: `${indicatorTop}px`, left: `${12 + indentFor(drag.depth) + 4}px` }"
        >
          <span class="absolute top-1/2 -left-[5px] size-[9px] -translate-y-1/2 rounded-full border-2 border-brand bg-surface" />
        </div>
      </template>
    </div>

    <footer data-tour="page-legend" class="flex items-center gap-3.5 border-t border-line px-5 py-3.5 text-[12.5px] whitespace-nowrap text-ink-3">
      <span class="flex items-center gap-1.5"><PhFileText :size="15" class="text-published" /> Live</span>
      <span class="flex items-center gap-1.5" title="Live, aber mit Änderungen, die noch nicht veröffentlicht sind"><PhFileText :size="15" class="text-draft" /> Geändert</span>
      <span class="flex items-center gap-1.5"><PhFileText :size="15" class="text-ink-3" /> Entwurf</span>
    </footer>

    <!-- Schwebende Vorschau beim Ziehen -->
    <Teleport to="body">
      <div
        v-if="dragged"
        class="pointer-events-none fixed z-[300] flex items-center gap-2.5 rounded-full border border-line bg-surface py-2 pr-4 pl-3 text-[14.5px] font-medium text-ink shadow-pop"
        :style="{ left: `${drag.x + 14}px`, top: `${drag.y + 10}px`, transform: 'rotate(-1.5deg)' }"
      >
        <component :is="ghostIcon" :size="17" class="text-brand" weight="fill" />
        {{ dragged.title }}
        <span v-if="draggedCount" class="rounded-full bg-sunk px-2 text-[12px] text-ink-3">+{{ draggedCount }}</span>
        <span
          v-if="drag.overId === null"
          class="ml-1 text-[12.5px] font-normal text-ink-3"
        >hier nicht möglich</span>
      </div>
    </Teleport>
  </div>
</template>
