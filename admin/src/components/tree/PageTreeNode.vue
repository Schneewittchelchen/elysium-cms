<script setup lang="ts">
import { computed, inject } from 'vue';
import {
  PhArrowBendDownRight,
  PhArrowSquareOut,
  PhCaretRight,
  PhCloudSlash,
  PhCopy,
  PhBookmarkSimple,
  PhDotsThree,
  PhEyeSlash,
  PhFileText,
  PhFolderSimple,
  PhGlobeHemisphereWest,
  PhHouseLine,
  PhLinkSimple,
  PhPlus,
  PhRocketLaunch,
  PhTrash,
} from '@phosphor-icons/vue';
import PopMenu from '../PopMenu.vue';
import { TREE_KEY, indentFor } from './treeContext';
import type { TreeNode } from '../../lib/stores';
import { can } from '../../lib/session';

const props = defineProps<{ node: TreeNode }>();
const tree = inject(TREE_KEY)!;

const page = computed(() => props.node.page);
const hasChildren = computed(() => props.node.children.length > 0);
const open = computed(() => tree.expanded.has(page.value.id));
const selected = computed(() => tree.selectedId.value === page.value.id);
const dragged = computed(() => tree.isDragged(page.value.id));
const isTarget = computed(() => tree.drag.id !== null && tree.drag.overId === page.value.id);
const flashing = computed(() => tree.flashId.value === page.value.id);

const icon = computed(() => {
  if (page.value.isHome) return PhHouseLine;
  if (page.value.kind === 'folder') return PhFolderSimple;
  if (page.value.kind === 'link') return PhLinkSimple;
  return PhFileText;
});

/**
 * Der Stand steckt in der Farbe des Symbols – ein Zeichen je Zeile statt Symbol plus Punkt:
 * grün = live, orange = live mit offenen Änderungen, grau = Entwurf (Ordner haben keinen Stand).
 */
const state = computed(() => {
  if (page.value.kind === 'folder') return { color: 'text-ink-3', label: 'Ordner' };
  if (page.value.status !== 'published') return { color: 'text-ink-3', label: 'Entwurf – noch nicht veröffentlicht' };
  if (page.value.contentChanged) return { color: 'text-draft', label: 'Live – mit Änderungen, die noch nicht veröffentlicht sind' };
  return { color: 'text-published', label: 'Veröffentlicht' };
});

const descendantCount = computed(() => {
  const count = (n: TreeNode): number => n.children.reduce((sum, c) => sum + 1 + count(c), 0);
  return count(props.node);
});
</script>

<template>
  <li role="treeitem" :aria-expanded="hasChildren ? open : undefined" :aria-selected="selected">
    <div
      :data-tree-id="page.id"
      class="relative flex h-9 touch-pan-y items-center select-none [-webkit-touch-callout:none] pointer-coarse:h-11"
      :style="{ paddingLeft: `${indentFor(node.depth)}px` }"
      @pointerdown="tree.startDrag($event, page)"
    >
      <!-- Die Pille beginnt erst nach der Einrückung – Linien bleiben frei -->
      <div
        class="group relative flex h-full min-w-0 flex-1 items-center rounded-[10px] pr-1.5 pl-0.5 transition-[background-color,box-shadow,opacity] duration-150"
        :class="[
          selected ? 'bg-ink/[0.07]' : 'hover:bg-ink/[0.045]',
          'has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-brand/45',
          dragged && 'opacity-35',
          isTarget && tree.drag.zone === 'inside' && 'bg-brand-softer shadow-[inset_0_0_0_2px_var(--brand)]',
          flashing && 'animate-flash',
        ]"
      >
        <button
          class="relative z-10 grid size-[22px] shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:bg-ink/[0.07] hover:text-ink"
          :class="!hasChildren && 'invisible'"
          :aria-label="open ? 'Zuklappen' : 'Aufklappen'"
          tabindex="-1"
          data-no-drag
          @click="tree.toggle(page.id)"
        >
          <PhCaretRight :size="11" weight="bold" class="transition-transform duration-200 ease-snap" :class="open && 'rotate-90'" />
        </button>

        <RouterLink
          :to="tree.linkTo(page.id)"
          class="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-[8px] pl-1 text-[14.5px] text-ink no-underline outline-none hover:no-underline"
          :class="page.status === 'draft' && page.kind !== 'folder' && !selected && 'text-ink-2'"
          :title="page.path"
          draggable="false"
          @keydown="tree.keyMove($event, page)"
        >
          <span class="inline-flex shrink-0" :title="state.label">
            <component :is="icon" :size="17" :weight="selected ? 'fill' : 'regular'" class="transition-colors" :class="state.color" />
          </span>
          <span class="truncate" :class="selected && 'font-medium'">{{ page.title }}</span>
          <span v-if="page.hiddenInNav && page.kind !== 'folder'" class="inline-flex shrink-0" title="In der Navigation versteckt">
            <PhEyeSlash :size="13" class="text-ink-3" />
          </span>
          <span v-if="page.environments?.length" class="inline-flex shrink-0" :title="`Nur in: ${page.environments.join(', ')}`">
            <PhGlobeHemisphereWest :size="13" class="text-ink-3" />
          </span>
          <span
            v-if="hasChildren && !open"
            class="shrink-0 rounded-full bg-ink/[0.06] px-1.5 text-[11.5px] leading-[18px] font-medium text-ink-3 tabular-nums"
            :title="`${descendantCount} Unterseiten`"
          >{{ descendantCount }}</span>
        </RouterLink>

        <!-- Aktionen belegen nur beim Hovern/Fokus Platz – sonst bekommt der Titel die volle Breite -->
        <span class="hidden shrink-0 items-center group-focus-within:flex group-hover:flex pointer-coarse:flex" data-no-drag>
          <button
            v-if="can('pages.create')"
            class="icon-btn icon-btn-sm pointer-coarse:hidden"
            aria-label="Unterseite anlegen"
            title="Unterseite anlegen"
            @click="tree.action('add-child', page)"
          >
            <PhPlus :size="14" />
          </button>
          <PopMenu :width="240">
            <template #trigger>
              <button class="icon-btn icon-btn-sm pointer-coarse:size-9" aria-label="Weitere Aktionen"><PhDotsThree :size="17" weight="bold" /></button>
            </template>
            <template v-if="can('pages.create')">
              <button class="menu-item" @click="tree.action('add-child', page)"><PhArrowBendDownRight :size="17" /> Unterseite anlegen</button>
              <button class="menu-item" @click="tree.action('add-after', page)"><PhPlus :size="17" /> Seite danach anlegen</button>
              <button class="menu-item" @click="tree.action('duplicate', page)"><PhCopy :size="17" /> Duplizieren</button>
              <button v-if="page.kind === 'page' && can('pages.edit')" class="menu-item" title="Neue Seiten können mit diesem Inhalt starten" @click="tree.action('template', page)"><PhBookmarkSimple :size="17" /> Als Vorlage speichern</button>
              <div class="mx-1 my-[5px] h-px bg-line" />
            </template>
            <template v-if="can('pages.publish') && page.kind !== 'folder'">
              <button v-if="page.status === 'draft'" class="menu-item" @click="tree.action('publish', page)">
                <PhRocketLaunch :size="17" /> Veröffentlichen
              </button>
              <button v-else class="menu-item" @click="tree.action('unpublish', page)"><PhCloudSlash :size="17" /> Zurückziehen</button>
            </template>
            <button v-if="page.kind !== 'folder'" class="menu-item" @click="tree.action('json', page)">
              <PhArrowSquareOut :size="17" /> JSON ansehen
            </button>
            <template v-if="can('pages.delete')">
              <div class="mx-1 my-[5px] h-px bg-line" />
              <button class="menu-item menu-item-danger" @click="tree.action('delete', page)"><PhTrash :size="17" /> Löschen</button>
            </template>
          </PopMenu>
        </span>


      </div>
    </div>

    <!-- Eine durchgehende Hilfslinie je Unterseiten-Gruppe – endet mit Abstand vor Eltern- und Folgezeile -->
    <ul v-if="hasChildren && open" role="group" class="relative mt-1 flex animate-drop-in flex-col gap-1">
      <span class="pointer-events-none absolute top-1 bottom-1 w-px bg-line" :style="{ left: `${indentFor(node.depth) + 11}px` }" aria-hidden="true" />
      <PageTreeNode v-for="child in node.children" :key="child.page.id" :node="child" />
    </ul>
  </li>
</template>
