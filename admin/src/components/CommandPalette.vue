<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue';
import { useRouter } from 'vue-router';
import {
  PhArrowCircleUp,
  PhArrowElbowDownLeft,
  PhClockCounterClockwise,
  PhDatabase,
  PhEnvelopeSimple,
  PhFileText,
  PhFolderSimple,
  PhBookOpen,
  PhSealCheck,
  PhCalendarCheck,
  PhChartBar,
  PhBookmarks,
  PhChatCircleDots,
  PhScales,
  PhGearSix,
  PhHouseLine,
  PhImages,
  PhKey,
  PhLinkSimple,
  PhMagnifyingGlass,
  PhPlus,
  PhPuzzlePiece,
  PhMonitorPlay,
  PhArrowsSplit,
  PhShapes,
  PhShieldCheck,
  PhSparkle,
  PhSquaresFour,
  PhTreeStructure,
  PhUserCircle,
  PhUsers,
} from '@phosphor-icons/vue';
import { palette } from '../lib/palette';
import { http } from '../lib/api';
import { loadPages, pageStore } from '../lib/stores';
import { can } from '../lib/session';

interface Item {
  id: string;
  group: string;
  label: string;
  hint?: string;
  /** Textausschnitt um die Fundstelle (Suche im Inhalt) */
  snippet?: string;
  icon: Component;
  run: () => void;
}

const router = useRouter();
const input = ref<HTMLInputElement | null>(null);
const active = ref(0);

const go = (to: string) => () => router.push(to);

const staticItems = computed<Item[]>(() =>
  [
    { id: 'new-page', group: 'Aktionen', label: 'Neue Seite anlegen', icon: PhPlus, run: go('/pages?new=1'), perm: 'pages.create' },
    { id: 'new-type', group: 'Aktionen', label: 'Neuen Inhaltstyp anlegen', icon: PhPlus, run: go('/content-types/new'), perm: 'contentTypes.manage' },
    { id: 'upload', group: 'Aktionen', label: 'Dateien hochladen', icon: PhImages, run: go('/media'), perm: 'media.manage' },
    { id: 'nav-home', group: 'Bereiche', label: 'Übersicht', icon: PhSquaresFour, run: go('/') },
    { id: 'nav-visits', group: 'Bereiche', label: 'Statistiken – wie oft die Website aufgerufen wird', icon: PhChartBar, run: go('/visits'), perm: 'stats.view' },
    { id: 'nav-pages', group: 'Bereiche', label: 'Seiten', icon: PhTreeStructure, run: go('/pages'), perm: 'pages.view' },
    { id: 'nav-visual', group: 'Bereiche', label: 'Visuell bearbeiten', icon: PhMonitorPlay, run: go('/visual'), perm: 'pages.view' },
    { id: 'nav-types', group: 'Bereiche', label: 'Inhaltstypen', icon: PhShapes, run: go('/content-types'), perm: 'contentTypes.manage' },
    { id: 'nav-media', group: 'Bereiche', label: 'Medien', icon: PhImages, run: go('/media'), perm: 'media.view' },
    { id: 'nav-redirects', group: 'Bereiche', label: 'Weiterleitungen', icon: PhArrowsSplit, run: go('/redirects'), perm: 'redirects.manage' },
    { id: 'nav-users', group: 'Bereiche', label: 'Benutzer', icon: PhUsers, run: go('/users'), perm: 'users.manage' },
    { id: 'nav-roles', group: 'Bereiche', label: 'Rollen', icon: PhShieldCheck, run: go('/roles'), perm: 'roles.manage' },
    { id: 'nav-ai', group: 'Bereiche', label: 'KI-Einstellungen', icon: PhSparkle, run: go('/ki'), perm: 'extensions.manage' },
    { id: 'nav-api', group: 'Bereiche', label: 'API-Zugriff', icon: PhKey, run: go('/api'), perm: 'tokens.manage' },
    { id: 'nav-ext', group: 'Bereiche', label: 'Extensions', icon: PhPuzzlePiece, run: go('/extensions'), perm: 'extensions.manage' },
    { id: 'nav-log', group: 'Bereiche', label: 'Verlauf', icon: PhClockCounterClockwise, run: go('/activity'), perm: 'audit.view' },
    { id: 'nav-settings', group: 'Bereiche', label: 'Einstellungen', icon: PhGearSix, run: go('/settings'), perm: 'settings.manage' },
    { id: 'nav-mail', group: 'Bereiche', label: 'E-Mail – Versand für „Passwort vergessen“, Einladungen und Formulare', icon: PhEnvelopeSimple, run: go('/settings/mail'), perm: 'settings.manage' },
    { id: 'nav-update', group: 'Bereiche', label: 'Update – Elysium CMS aktualisieren', icon: PhArrowCircleUp, run: go('/settings/update'), perm: 'settings.manage' },
    { id: 'nav-library', group: 'Bereiche', label: 'Vorlagen und globale Blöcke', icon: PhBookmarks, run: go('/library'), perm: 'pages.view' },
    { id: 'nav-releases', group: 'Bereiche', label: 'Veröffentlichungen – mehrere Seiten gemeinsam online stellen', icon: PhCalendarCheck, run: go('/releases'), perm: 'pages.view' },
    { id: 'nav-qm', group: 'Bereiche', label: 'Qualitätssicherung – Inhalte vor dem Veröffentlichen prüfen', icon: PhSealCheck, run: go('/qm'), perm: 'pages.view' },
    { id: 'nav-docs', group: 'Bereiche', label: 'Dokumentation', icon: PhBookOpen, run: go('/docs') },
    { id: 'nav-assistant', group: 'Bereiche', label: 'Hilfs-Assistent', icon: PhChatCircleDots, run: go('/assistant') },
    { id: 'nav-license', group: 'Bereiche', label: 'Lizenz', icon: PhScales, run: go('/license') },
    { id: 'nav-account', group: 'Bereiche', label: 'Mein Konto', icon: PhUserCircle, run: go('/account') },
  ].filter((i) => !i.perm || can(i.perm)),
);

const pageItems = computed<Item[]>(() =>
  can('pages.view')
    ? pageStore.pages.map((p) => ({
        id: `page-${p.id}`,
        group: 'Seiten',
        label: p.title,
        hint: p.path,
        icon: p.isHome ? PhHouseLine : p.kind === 'folder' ? PhFolderSimple : p.kind === 'link' ? PhLinkSimple : PhFileText,
        run: go(`/pages/${p.id}`),
      }))
    : [],
);

// Suche im Inhalt: Texte der Seiten, Datensätze, Dateien (vom Server, leicht verzögert)
interface Hit {
  kind: 'page' | 'record' | 'media';
  id: number;
  title: string;
  info: string;
  snippet: string;
  to: string;
}
const hits = ref<Hit[]>([]);
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searchRun = 0;
watch(
  () => palette.query,
  (query) => {
    clearTimeout(searchTimer);
    const q = query.trim();
    const run = ++searchRun;
    if (q.length < 2) return void (hits.value = []);
    searchTimer = setTimeout(async () => {
      const res = await http.get<{ hits: Hit[] }>(`/api/admin/search?q=${encodeURIComponent(q)}`).catch(() => ({ hits: [] as Hit[] }));
      if (run === searchRun) hits.value = res.hits;
    }, 160);
  },
);
const HIT_GROUP = { page: 'Im Inhalt gefunden', record: 'Datensätze', media: 'Dateien' } as const;
const HIT_ICON = { page: PhFileText, record: PhDatabase, media: PhImages } as const;

const results = computed(() => {
  const q = palette.query.trim().toLowerCase();
  if (!q) return [...staticItems.value.slice(0, 3), ...pageItems.value.slice(0, 6), ...staticItems.value.slice(3)];
  return [...localResults.value, ...contentResults.value];
});

/** Treffer aus dem Inhalt – ohne Seiten, die schon über ihren Titel gefunden wurden */
const contentResults = computed<Item[]>(() => {
  const known = new Set(localResults.value.map((i) => i.id));
  return hits.value
    .filter((h) => h.kind !== 'page' || !known.has(`page-${h.id}`))
    .sort((a, b) => Object.keys(HIT_GROUP).indexOf(a.kind) - Object.keys(HIT_GROUP).indexOf(b.kind))
    .map((h) => ({ id: `hit-${h.kind}-${h.id}`, group: HIT_GROUP[h.kind], label: h.title, hint: h.info, snippet: h.snippet, icon: HIT_ICON[h.kind], run: go(h.to) }));
});

const localResults = computed(() => {
  const q = palette.query.trim().toLowerCase();
  const score = (i: Item) => {
    const label = i.label.toLowerCase();
    if (label.startsWith(q)) return 3;
    if (label.includes(q)) return 2;
    if (i.hint?.toLowerCase().includes(q)) return 1;
    return 0;
  };
  return [...pageItems.value, ...staticItems.value]
    .map((i) => ({ i, s: score(i) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 30)
    .map((x) => x.i);
});

const grouped = computed(() => {
  const out: { group: string; items: { item: Item; index: number }[] }[] = [];
  results.value.forEach((item, index) => {
    let g = out.find((x) => x.group === item.group);
    if (!g) out.push((g = { group: item.group, items: [] }));
    g.items.push({ item, index });
  });
  return out;
});

watch(
  () => palette.query,
  () => (active.value = 0),
);

watch(
  () => palette.open,
  async (open) => {
    if (!open) return;
    active.value = 0;
    if (!pageStore.loaded && can('pages.view')) loadPages().catch(() => null);
    await nextTick();
    input.value?.focus();
  },
);

function close() {
  palette.open = false;
}

function run(item: Item | undefined) {
  if (!item) return;
  close();
  item.run();
}

function onKey(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    palette.open = !palette.open;
    palette.query = '';
    return;
  }
  if (!palette.open) return;
  if (e.key === 'Escape') close();
  else if (e.key === 'ArrowDown') {
    e.preventDefault();
    active.value = Math.min(active.value + 1, results.value.length - 1);
    scrollActive();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    active.value = Math.max(active.value - 1, 0);
    scrollActive();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    run(results.value[active.value]);
  }
}

function scrollActive() {
  nextTick(() => document.querySelector(`[data-palette-index="${active.value}"]`)?.scrollIntoView({ block: 'nearest' }));
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <Teleport to="body">
    <div
      v-if="palette.open"
      class="fixed inset-0 z-[150] flex animate-fade justify-center bg-[rgb(16_16_20/0.28)] px-4 pt-[14vh] backdrop-blur-[6px]"
      @mousedown.self="close"
    >
      <div class="flex h-fit max-h-[62vh] w-full max-w-[640px] animate-rise flex-col overflow-hidden rounded-[18px] border border-line bg-surface shadow-pop">
        <label class="flex items-center gap-3 border-b border-line px-5">
          <PhMagnifyingGlass :size="20" class="shrink-0 text-ink-3" />
          <input
            ref="input"
            v-model="palette.query"
            class="h-16 w-full bg-transparent text-[18px] tracking-[-0.01em] outline-none placeholder:text-ink-3 focus-visible:ring-0"
            placeholder="Seite, Text oder Aktion suchen …"
            aria-label="Suche"
          />
          <kbd class="kbd shrink-0">esc</kbd>
        </label>

        <div class="overflow-y-auto p-2">
          <div v-for="g in grouped" :key="g.group" class="mb-1">
            <p class="px-3 pt-2.5 pb-1.5 text-[12.5px] font-medium text-ink-3">{{ g.group }}</p>
            <button
              v-for="{ item, index } in g.items"
              :key="item.id"
              :data-palette-index="index"
              class="flex h-11 w-full items-center gap-3 rounded-[10px] px-3 text-left transition-colors"
              :class="index === active ? 'bg-brand text-on-brand' : 'text-ink hover:bg-sunk'"
              @mousemove="active = index"
              @click="run(item)"
            >
              <component :is="item.icon" :size="18" :class="index === active ? '' : 'text-ink-3'" />
              <span class="shrink-0 truncate text-[15px] font-medium" :class="item.snippet ? 'max-w-[45%]' : 'max-w-full shrink'">{{ item.label }}</span>
              <span v-if="item.hint" class="shrink-0 truncate font-mono text-[12.5px]" :class="index === active ? 'opacity-75' : 'text-ink-3'">{{ item.hint }}</span>
              <span v-if="item.snippet" class="min-w-0 flex-1 truncate text-[13px]" :class="index === active ? 'opacity-80' : 'text-ink-3'">{{ item.snippet }}</span>
              <span v-else class="flex-1" />
              <PhArrowElbowDownLeft v-if="index === active" :size="15" />
            </button>
          </div>
          <p v-if="results.length === 0" class="px-3 py-10 text-center text-ink-3">Nichts gefunden für „{{ palette.query }}“</p>
        </div>

        <footer class="flex items-center gap-4 border-t border-line bg-surface-2 px-5 py-2.5 text-[12.5px] text-ink-3">
          <span><kbd class="kbd">↑</kbd> <kbd class="kbd">↓</kbd> wählen</span>
          <span><kbd class="kbd">↵</kbd> öffnen</span>
          <span class="flex-1" />
          <span><kbd class="kbd">⌘</kbd> <kbd class="kbd">K</kbd> überall</span>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
