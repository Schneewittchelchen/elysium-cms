<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { PhArrowRight, PhCheck, PhDotsSixVertical, PhSlidersHorizontal, PhSquaresFour, PhX } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import EmptyState from '../components/EmptyState.vue';
import AddWidgets from '../components/dashboard/AddWidgets.vue';
import DashboardNotices from '../components/dashboard/DashboardNotices.vue';
import WidgetBody from '../components/dashboard/WidgetBody.vue';
import { errorMessage, http } from '../lib/api';
import { can, session } from '../lib/session';
import { toast } from '../lib/ui';
import { SIZE_NAME, settle, firstFit, type Dashboard, type ExtensionView, type Item, type WidgetInfo } from '../lib/dashboard';
import { useDashboardDrag } from '../lib/dashboard-drag';

/**
 * Übersicht aus Widgets – aufgebaut wie die Widgets auf dem Handy: ein Raster mit sechs Spalten und festen Reihen,
 * drei Formate (klein 2×1, mittel 4×1, groß 4×2), und jedes Format zeigt anders viel. Unter „Anpassen“ zieht man
 * ein Widget an seinen Platz, ändert an der Ecke unten rechts seine Größe oder entfernt es. Lücken nach oben
 * schließen sich von selbst. Die Zusammenstellung gilt je Benutzer; Extensions können eigene Widgets beisteuern.
 */
const dash = ref<Dashboard | null>(null);
const items = ref<Item[]>([]);
const editing = ref(false);
const busy = ref(false);

async function load() {
  try {
    const res = await http.get<Dashboard>('/api/admin/dashboard');
    dash.value = res;
    // Widgets ohne gespeicherten Platz (ältere Auswahl) bekommen den nächsten freien
    const placed: Item[] = [];
    for (const w of res.layout) placed.push(w.x === null || w.y === null ? firstFit(placed, w.key, w.size) : { key: w.key, size: w.size, x: w.x, y: w.y });
    items.value = settle(placed);
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
onMounted(load);

const info = (key: string) => dash.value?.available.find((w) => w.key === key);
const addable = computed(() => (dash.value?.available ?? []).filter((w) => !items.value.some((item) => item.key === w.key)));
const extension = (key: string) => (key.startsWith('ext:') ? (dash.value?.data[key] as ExtensionView | undefined) : undefined);

// Unterhalb der Desktop-Breite stehen die Widgets einfach untereinander
const wide = ref(true);
const media = window.matchMedia('(min-width: 1024px)');
const onMedia = () => (wide.value = media.matches);
onMounted(() => {
  onMedia();
  media.addEventListener('change', onMedia);
});
onBeforeUnmount(() => media.removeEventListener('change', onMedia));

// ---------------------------------------------------------------- Anpassen: speichern, hinzufügen, entfernen

/** Anordnung speichern (null = zurück zur Standard-Zusammenstellung). Neu geladen wird nur, wenn Daten fehlen. */
async function save(next: Item[] | null, reload = false) {
  if (next) items.value = next;
  busy.value = true;
  try {
    await http.put('/api/admin/dashboard/layout', { widgets: next });
    if (reload || !next) await load();
    else if (dash.value) dash.value.custom = true;
  } catch (err) {
    toast.error(errorMessage(err));
    await load();
  } finally {
    busy.value = false;
  }
}
function remove(key: string) {
  const gone = items.value.find((item) => item.key === key);
  const next = settle(items.value.filter((item) => item.key !== key));
  if (gone) ripple(next, gone);
  return save(next);
}
/** Neue Widgets kommen an den ersten freien Platz – die vorhandene Anordnung bleibt, wie sie ist */
const add = (w: WidgetInfo) => save([...items.value, firstFit(items.value, w.key, w.size)], true);

const { grid, shown, drag, wave, ripple, start, place, gridHeight } = useDashboardDrag({ items, editing, wide, info, save });

const today = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
const greeting = computed(() => {
  const h = new Date().getHours();
  const name = session.user?.name.split(' ')[0] ?? '';
  return `${h < 11 ? 'Guten Morgen' : h < 18 ? 'Hallo' : 'Guten Abend'}, ${name}.`;
});

/** Wohin der Link oben rechts im Widget führt */
const more = (key: string): { label: string; to: string } | null => {
  if (key === 'recent' || key === 'changes' || key === 'scheduled' || key === 'seo') return { label: 'Seitenbaum', to: '/pages' };
  if (key === 'activity') return { label: 'Alle', to: '/activity' };
  if (key === 'media' || key === 'alt') return { label: 'Medien', to: '/media' };
  if (key === 'records') return { label: 'Datensätze', to: '/records' };
  if (key === 'visits' || key === 'visitPages') return { label: 'Statistiken', to: '/visits' };
  if (key === 'trash') return { label: 'Papierkorb', to: '/trash' };
  if (key === 'backups') return { label: 'Einstellungen', to: '/settings' };
  if (key === 'webhooks' || (key === 'delivery' && can('tokens.manage'))) return { label: 'API-Zugriff', to: '/api' };
  if (key === 'team') return { label: 'Benutzer', to: '/users' };
  return extension(key)?.link ?? null;
};
</script>

<template>
  <ViewFrame>
    <header class="mb-8 flex flex-wrap items-end gap-4">
      <div class="min-w-[min(100%,300px)] flex-1">
        <p class="text-[14.5px] text-ink-3 first-letter:uppercase">{{ today }}</p>
        <h1 class="mt-1">{{ greeting }}</h1>
      </div>
      <button v-if="dash && !editing" class="btn" @click="editing = true"><PhSlidersHorizontal :size="16" /> Übersicht anpassen</button>
      <button v-else-if="dash" class="btn btn-primary" @click="editing = false"><PhCheck :size="16" weight="bold" /> Fertig</button>
    </header>

    <DashboardNotices :editing="editing" />

    <Transition name="panel">
    <p v-if="dash && editing" class="mb-5 rounded-sm bg-sunk px-4 py-3 text-[14.5px] text-ink-2">
      <template v-if="wide">Zieh ein Widget an seinen Platz – die anderen rücken nach. An der Ecke unten rechts änderst du seine Größe, mit × entfernst du es. Weitere Widgets findest du unten.</template>
      <template v-else>Auf schmalen Bildschirmen stehen die Widgets untereinander. Anordnen und Größe ändern geht an einem breiteren Fenster – hinzufügen und entfernen auch hier.</template>
    </p>
    </Transition>

    <!-- Lädt -->
    <div v-if="!dash" class="grid gap-5 grid-cols-1 lg:grid-cols-3">
      <div class="h-44 animate-pulse rounded-md bg-sunk lg:col-span-2" />
      <div class="h-44 animate-pulse rounded-md bg-sunk" />
      <div class="h-44 animate-pulse rounded-md bg-sunk lg:col-span-3" />
    </div>

    <EmptyState v-else-if="!items.length && !editing" :icon="PhSquaresFour" title="Deine Übersicht ist leer" text="Stell dir zusammen, was du hier sehen möchtest.">
      <button class="btn btn-primary" @click="editing = true"><PhSlidersHorizontal :size="15" /> Übersicht anpassen</button>
    </EmptyState>

    <!-- TransitionGroup: Widgets gleiten an ihren neuen Platz, neue blenden ein, entfernte aus -->
    <div v-else ref="grid">
      <TransitionGroup tag="div" name="widget" class="dash-grid" :class="[wide && 'is-wide', editing && 'select-none', drag?.mode === 'move' && 'is-moving']" :style="gridHeight">
      <section
        v-for="item in shown"
        :key="item.key"
        class="widget card relative flex min-w-0 flex-col overflow-hidden"
        :class="[drag?.key === item.key && 'is-held z-10', editing && 'is-editing']"
        :style="[place(item), { '--delay': `${wave[item.key] ?? 0}ms` }]"
      >
        <header
          class="flex h-12 shrink-0 items-center gap-2 px-5"
          :class="editing && wide && 'cursor-grab touch-none pl-3 active:cursor-grabbing'"
          @pointerdown="start($event, item.key, 'move')"
        >
          <PhDotsSixVertical v-if="editing && wide" :size="17" class="shrink-0 text-ink-3" />
          <h2 class="min-w-0 flex-1 truncate text-[16.5px] font-semibold tracking-[-0.01em]">{{ info(item.key)?.title }}</h2>
          <button v-if="editing" class="icon-btn icon-btn-sm icon-btn-danger" title="Von der Übersicht entfernen" @click="remove(item.key)"><PhX :size="15" /></button>
          <RouterLink v-else-if="more(item.key)" :to="more(item.key)!.to" class="inline-flex shrink-0 items-center gap-1 text-[14px] font-medium">
            {{ more(item.key)!.label }} <PhArrowRight :size="13" />
          </RouterLink>
        </header>

        <div class="min-h-0 flex-1 overflow-hidden" :class="[editing && 'pointer-events-none', !wide && 'pb-4']">
          <WidgetBody :widget="item.key" :size="item.size" :data="dash.data" :wide="wide" />
        </div>

        <!-- Größe ändern: an der Ecke ziehen (nur wenn das Widget mehrere Formate kennt) -->
        <span
          v-if="editing && wide && (info(item.key)?.sizes.length ?? 0) > 1"
          class="resize-handle"
          :title="`Größe ändern (jetzt: ${SIZE_NAME[item.size]}) – an der Ecke ziehen`"
          @pointerdown.stop="start($event, item.key, 'resize')"
        />
      </section>
      </TransitionGroup>
    </div>

    <!-- Anpassen: weitere Widgets -->
    <Transition name="panel">
      <AddWidgets v-if="dash && editing" class="mt-10" :widgets="addable" :custom="dash.custom" :busy="busy" @add="add" @reset="save(null)" />
    </Transition>
  </ViewFrame>
</template>

<style scoped>
/* Schmal: Widgets untereinander, so hoch wie ihr Inhalt */
.dash-grid {
  display: grid;
  gap: 20px;
}
/*
 * Breit: Jedes Widget sitzt mit festen Maßen auf seinem Platz (siehe place()). Platz und Größe sind gewöhnliche
 * Maße, deshalb gleiten und wachsen die Widgets ruhig, statt zu springen – auch die, die nur ausweichen.
 */
.dash-grid.is-wide {
  position: relative;
  display: block;
  transition: height 0.4s cubic-bezier(0.25, 0.8, 0.3, 1);
}
/* Platz und Maße laufen mit dem Versatz der Welle (--delay, siehe ripple()), der Rest sofort */
.is-wide .widget {
  position: absolute;
  transition:
    left 0.4s cubic-bezier(0.25, 0.8, 0.3, 1) var(--delay, 0ms),
    top 0.4s cubic-bezier(0.25, 0.8, 0.3, 1) var(--delay, 0ms),
    width 0.4s cubic-bezier(0.25, 0.8, 0.3, 1) var(--delay, 0ms),
    height 0.4s cubic-bezier(0.25, 0.8, 0.3, 1) var(--delay, 0ms),
    box-shadow 0.25s ease,
    border-color 0.25s ease,
    opacity 0.3s ease,
    scale 0.35s cubic-bezier(0.25, 0.8, 0.3, 1);
}
/* Beim Verschieben folgt das gehaltene Widget dem Zeiger sofort und zügig */
.is-wide.is-moving .widget.is-held {
  transition-duration: 0.2s;
  transition-delay: 0s;
}

/* Neue Widgets wachsen sanft herein, entfernte blenden aus */
.widget-enter-from,
.widget-leave-to {
  opacity: 0;
  scale: 0.94;
}
.widget-leave-active {
  pointer-events: none;
}

/* Beim Anpassen: Widgets sind greifbar – ein feiner Rahmen beim Überfahren, das gehaltene hebt sich ab */
.widget.is-editing:hover {
  border-color: var(--line-strong);
}
.widget.is-held {
  border-color: var(--brand);
  box-shadow: 0 0 0 1px var(--brand);
}

/* Hinweis und Auswahl „Widget hinzufügen“ */
.panel-enter-active,
.panel-leave-active {
  transition:
    opacity 0.4s ease,
    transform 0.4s cubic-bezier(0.3, 0.1, 0.2, 1);
}
.panel-enter-from,
.panel-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}

@media (prefers-reduced-motion: reduce) {
  .dash-grid.is-wide,
  .is-wide .widget,
  .panel-enter-active,
  .panel-leave-active {
    transition: none;
  }
}

/* Griff zum Ändern der Größe: eine kräftige runde Ecke unten rechts, wie bei Widgets auf dem Handy */
.resize-handle {
  position: absolute;
  right: 5px;
  bottom: 5px;
  width: 22px;
  height: 22px;
  border-right: 3px solid var(--line-strong);
  border-bottom: 3px solid var(--line-strong);
  border-bottom-right-radius: 11px;
  cursor: nwse-resize;
  touch-action: none;
  transition: border-color 0.2s;
}
.resize-handle:hover {
  border-color: var(--brand);
}
</style>
