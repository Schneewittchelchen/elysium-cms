<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  PhCaretUpDown,
  PhClockCounterClockwise,
  PhDatabase,
  PhBookOpen,
  PhSealCheck,
  PhCalendarCheck,
  PhChartBar,
  PhChatCircleDots,
  PhScales,
  PhGearSix,
  PhImages,
  PhList,
  PhMagnifyingGlass,
  PhMoon,
  PhPuzzlePiece,
  PhMonitorPlay,
  PhArrowsSplit,
  PhTrash,
  PhShapes,
  PhSidebarSimple,
  PhSignOut,
  PhSquaresFour,
  PhSun,
  PhTreeStructure,
  PhUserCircle,
  PhUsers,
  PhX,
} from '@phosphor-icons/vue';
import BrandMark from './BrandMark.vue';
import PopMenu from './PopMenu.vue';
import CommandPalette from './CommandPalette.vue';
import TourHost from './TourHost.vue';
import TourOffer from './TourOffer.vue';
import { can, logout, session } from '../lib/session';
import { SECTIONS, type SectionTab } from '../lib/sections';
import { openPalette } from '../lib/palette';
import { confirmDialog, initials, storage } from '../lib/ui';
import { allowLeave, hasUnsaved } from '../lib/unsaved';
import { TYPE_ICONS } from '../lib/icons';
import { useUpdateBadge } from '../lib/update';
import { compact, navOpen } from '../lib/viewport';

const router = useRouter();
const route = useRoute();
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

interface NavItem {
  to: string;
  label: string;
  icon: Component;
  exact?: boolean;
  perm?: string;
  /** Funktion mit KI: das Symbol bekommt deren Farbe */
  ai?: boolean;
  /** Bereich aus mehreren Ansichten: Der Eintrag führt zur ersten, die man sehen darf, und gilt für alle */
  tabs?: SectionTab[];
  /** Punkt in der Primärfarbe: Hier gibt es Neues (der Text erklärt, was) */
  dot?: string | null;
  /** Woran Führungen den Eintrag finden: seine Adresse, auch wenn er zu einem anderen Reiter des Bereichs führt */
  tour?: string;
}

/** Ist dieser Menüpunkt gerade offen? Zählt auch, was darunter liegt – etwa ein Kapitel der Dokumentation. */
const on = (item: NavItem, isActive: boolean, isExactActive: boolean) => {
  if (item.exact && !item.tabs) return isExactActive;
  if (item.tabs) return item.tabs.some((t) => route.path === t.to.split('?')[0] || (t.to !== '/' && route.path.startsWith(`${t.to.split('?')[0]}/`)));
  return isActive || route.path.startsWith(`${item.to}/`);
};

/** Neue Version von Elysium CMS: Punkt an „Einstellungen“ */
const update = useUpdateBadge();

const groups = computed(() => {
  const all: { label: string; items: NavItem[] }[] = [
    {
      label: 'Inhalte',
      items: [
        { to: '/', label: 'Übersicht', icon: PhSquaresFour, exact: true },
        { to: '/pages', label: 'Seiten', icon: PhTreeStructure, perm: 'pages.view' },
        { to: '/visual', label: 'Visuell bearbeiten', icon: PhMonitorPlay, perm: 'pages.view' },
        { to: '/content-types', label: 'Bausteine', icon: PhShapes, tabs: SECTIONS.kit },
        { to: '/records', label: 'Datensätze', icon: PhDatabase, perm: 'pages.view' },
        { to: '/media', label: 'Medien', icon: PhImages, perm: 'media.view' },
        { to: '/redirects', label: 'Weiterleitungen', icon: PhArrowsSplit, perm: 'redirects.manage' },
        { to: '/releases', label: 'Veröffentlichungen', icon: PhCalendarCheck, perm: 'pages.view' },
        { to: '/qm', label: 'Qualitätssicherung', icon: PhSealCheck, perm: 'pages.view' },
        { to: '/visits', label: 'Statistiken', icon: PhChartBar, perm: 'stats.view' },
        { to: '/trash', label: 'Papierkorb', icon: PhTrash, perm: 'pages.view' },
      ],
    },
    // Eigene Bereiche eingeschalteter Extensions (der Server liefert nur, was der Benutzer sehen darf)
    {
      label: 'Erweiterungen',
      items: session.modules.map((m) => ({ to: `/ext/${m.extension}/${m.key}`, label: m.label, icon: TYPE_ICONS[m.icon] ?? PhPuzzlePiece, ai: !!m.ai })),
    },
    {
      label: 'Verwaltung',
      items: [
        { to: '/settings', label: 'Einstellungen', icon: PhGearSix, tabs: SECTIONS.settings, dot: update.available.value ? `Version ${update.version.value} ist da` : null },
        { to: '/users', label: 'Benutzer', icon: PhUsers, tabs: SECTIONS.users },
        { to: '/activity', label: 'Verlauf', icon: PhClockCounterClockwise, perm: 'audit.view' },
      ],
    },
    // Für alle sichtbar: nachlesen, wie etwas geht – und unter welcher Lizenz Elysium CMS steht
    {
      label: 'Infos',
      items: [
        { to: '/assistant', label: 'Hilfs-Assistent', icon: PhChatCircleDots, ai: true },
        { to: '/docs', label: 'Dokumentation', icon: PhBookOpen },
        { to: '/license', label: 'Lizenz', icon: PhScales },
      ],
    },
  ];
  // Bereiche: zur ersten Ansicht führen, die man sehen darf – ohne eine einzige entfällt der Eintrag
  const resolve = (i: NavItem): NavItem | null => {
    if (!i.tabs) return !i.perm || can(i.perm) ? { ...i, tour: i.to } : null;
    const first = i.tabs.find((t) => !t.perm || can(t.perm));
    return first ? { ...i, to: first.to, tour: i.to } : null;
  };
  return all.map((g) => ({ ...g, items: g.items.flatMap((i) => resolve(i) ?? []) })).filter((g) => g.items.length);
});

const themeStore = storage<'light' | 'dark' | null>('theme', null);
const theme = ref(themeStore.get());
const isDark = computed(
  () => theme.value === 'dark' || (theme.value === null && window.matchMedia('(prefers-color-scheme: dark)').matches),
);
function toggleTheme() {
  theme.value = isDark.value ? 'light' : 'dark';
  themeStore.set(theme.value);
  document.documentElement.dataset.theme = theme.value;
}

// Hauptnavigation einklappen (nur Icons) – mehr Platz z. B. für die Vorschau; wird gemerkt
const navStore = storage<boolean>('nav-collapsed', false);
const pinned = ref(navStore.get());
// Schmal liegt sie als Leiste über der Ansicht – dort immer mit Beschriftung
const collapsed = computed(() => pinned.value && !compact.value);
const logoShape = ref<'default' | 'square' | 'wide'>('default');
watch(pinned, (v) => navStore.set(v));

const navButton = ref<HTMLButtonElement | null>(null);
const navToggle = ref<HTMLButtonElement | null>(null);
function toggleNav() {
  if (compact.value) navOpen.value = !navOpen.value;
  else pinned.value = !pinned.value;
}
watch(() => route.fullPath, () => (navOpen.value = false));
// Der Fokus geht mit: in die Leiste und beim Schließen zurück zum Menüknopf
watch(navOpen, async (open) => {
  await nextTick();
  // Unsichtbares nimmt keinen Fokus an: erst wenn die Leiste zu sehen ist
  if (open) await new Promise((r) => setTimeout(r, 60));
  if (compact.value) (open ? navToggle : navButton).value?.focus({ preventScroll: true });
});
function search() {
  navOpen.value = false;
  openPalette();
}
function onKey(e: KeyboardEvent) {
  // ⌘. / Strg+. klappt die Navigation ein/aus
  if ((e.metaKey || e.ctrlKey) && e.key === '.') {
    e.preventDefault();
    toggleNav();
  } else if (e.key === 'Escape' && navOpen.value) navOpen.value = false;
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

async function signOut() {
  // Ungespeichertes vorher bestätigen lassen – danach lädt die Anmeldeseite ganz neu (siehe logout)
  if (hasUnsaved()) {
    const ok = await confirmDialog({ title: 'Ungespeicherte Änderungen', message: 'Beim Abmelden gehen deine ungespeicherten Änderungen verloren. Trotzdem abmelden?', confirmLabel: 'Abmelden', danger: true });
    if (!ok) return;
  }
  allowLeave();
  await logout();
}
</script>

<template>
  <div class="flex h-dvh bg-frame max-lg:flex-col lg:p-2">
    <!-- Schmal: Kopfzeile mit Menüknopf, die Navigation liegt als Leiste darüber -->
    <header class="flex h-14 shrink-0 items-center gap-1 px-2 lg:hidden" :inert="navOpen">
      <button ref="navButton" class="icon-btn size-10" title="Navigation ausklappen" aria-label="Navigation ausklappen" :aria-expanded="navOpen" @click="navOpen = true"><PhList :size="21" /></button>
      <RouterLink to="/" class="flex min-w-0 flex-1 items-center gap-2.5 text-ink hover:no-underline">
        <BrandMark :size="26" compact />
        <span class="truncate text-[15.5px] font-semibold tracking-[-0.02em]">{{ session.siteName || 'Elysium CMS' }}</span>
      </RouterLink>
      <button class="icon-btn size-10" title="Suchen" aria-label="Suchen" @click="openPalette()"><PhMagnifyingGlass :size="19" /></button>
    </header>
    <div v-if="compact && navOpen" class="fixed inset-0 z-[89] animate-fade bg-[rgb(10_22_16/0.42)]" @click="navOpen = false" />

    <!-- Seitenleiste liegt direkt auf dem Rahmen. Rechts 8px mehr Innenabstand als links: Links kommt der Rahmen
         (p-2) dazu – so ist der Abstand zum Fensterrand genau so groß wie der zur Arbeitsfläche. Oben wie unten gleich. -->
    <nav
      class="flex shrink-0 flex-col pt-3 pb-3 duration-200 ease-snap"
      :class="[
        compact
          ? ['fixed inset-y-0 left-0 z-[90] w-[300px] max-w-[calc(100vw-48px)] bg-frame px-3 transition-[translate,visibility]', navOpen ? 'shadow-pop' : 'invisible -translate-x-full']
          : ['transition-[width]', collapsed ? 'w-[68px] pr-4 pl-2' : 'w-[268px] pr-5 pl-3'],
      ]"
      :inert="compact && !navOpen"
      aria-label="Hauptnavigation"
    >
      <div class="mb-5 flex items-center" :class="collapsed ? 'flex-col gap-3' : 'gap-1'">
        <RouterLink to="/" class="flex min-w-0 flex-1 items-center gap-3 text-ink hover:no-underline" :class="collapsed ? 'justify-center' : 'px-2'" :title="collapsed || logoShape === 'wide' ? session.siteName || 'Übersicht' : undefined">
          <BrandMark :size="32" :compact="collapsed" @shape="logoShape = $event" />
          <!-- Eigenes Schriftzug-Logo steht für sich; eine eigene Bildmarke bekommt den Projektnamen daneben -->
          <span v-if="!collapsed && logoShape !== 'wide'" class="min-w-0">
            <template v-if="logoShape === 'default'">
              <span class="block text-[16px] leading-tight font-semibold tracking-[-0.025em]">Elysium CMS</span>
              <span class="block truncate text-[13px] leading-tight text-ink-3">{{ session.siteName }}</span>
            </template>
            <span v-else class="block truncate text-[15.5px] leading-tight font-semibold tracking-[-0.02em]">{{ session.siteName }}</span>
          </span>
        </RouterLink>
        <button
          ref="navToggle"
          class="icon-btn shrink-0"
          :title="compact ? 'Schließen' : collapsed ? `Navigation ausklappen (${isMac ? '⌘' : 'Strg+'}.)` : `Navigation einklappen (${isMac ? '⌘' : 'Strg+'}.)`"
          :aria-label="collapsed ? 'Navigation ausklappen' : 'Navigation einklappen'"
          @click="toggleNav"
        >
          <PhX v-if="compact" :size="18" />
          <PhSidebarSimple v-else :size="18" />
        </button>
      </div>

      <button
        v-if="collapsed"
        data-tour="nav-search"
        class="mx-auto mb-6 grid size-10 place-items-center rounded-sm border border-line-strong bg-surface text-ink-2 transition-colors hover:border-ink-3/60 hover:text-ink"
        :title="`Suchen (${isMac ? '⌘' : 'Strg+'}K)`"
        @click="openPalette()"
      >
        <PhMagnifyingGlass :size="17" />
      </button>
      <button
        v-else
        data-tour="nav-search"
        class="mb-6 flex h-10 items-center gap-3 rounded-sm border border-line-strong bg-surface px-3 text-[14.5px] text-ink-3 transition-colors hover:border-ink-3/60 hover:text-ink-2"
        @click="search"
      >
        <PhMagnifyingGlass :size="17" class="text-ink-2" />
        <span class="flex-1 text-left">Suchen …</span>
        <span class="font-mono text-[12px] tracking-wide text-ink-3 max-lg:hidden">{{ isMac ? '⌘K' : 'Strg K' }}</span>
      </button>

      <div class="-mx-1 flex-1 overflow-y-auto px-1">
        <div v-for="group in groups" :key="group.label" class="mb-6">
          <p v-if="!collapsed" class="mb-1.5 px-3 text-[12.5px] font-medium text-ink-3">{{ group.label }}</p>
          <div v-else class="mx-3 mb-2 h-px bg-line" />
          <RouterLink
            v-for="item in group.items"
            :key="item.to"
            v-slot="{ href, navigate, isActive, isExactActive }"
            :to="item.to"
            custom
          >
            <a
              :href="href"
              class="relative mb-1.5 flex h-10 items-center gap-3 rounded-[10px] border text-[15px] no-underline transition-colors hover:no-underline"
              :title="collapsed ? (item.dot ? `${item.label} · ${item.dot}` : item.label) : undefined"
              :data-tour="`nav:${item.tour}`"
              :class="[
                // Aktiv: dieselbe Bubble wie das geöffnete Profil und seine Menüs – Fläche, Rand, leichter Schatten
                on(item, isActive, isExactActive)
                  ? 'border-line bg-surface font-medium text-ink shadow-card'
                  : 'border-transparent text-ink-2 hover:bg-ink/[0.05] hover:text-ink',
                collapsed ? 'mx-auto w-10 justify-center' : 'px-3',
              ]"
              @click="(navigate($event), (navOpen = false))"
            >
              <component
                :is="item.icon"
                :size="19"
                :weight="on(item, isActive, isExactActive) ? 'fill' : 'regular'"
                :class="[on(item, isActive, isExactActive) ? 'text-brand' : 'text-ink-3', 'ai' in item && item.ai && 'ai-icon']"
              />
              <template v-if="!collapsed">{{ item.label }}</template>
              <!-- Ausgeklappt hinter dem Namen, eingeklappt auf dem Symbol -->
              <span
                v-if="item.dot"
                class="size-2 shrink-0 rounded-full bg-brand"
                :class="collapsed && 'absolute top-[7px] right-[7px]'"
                role="img"
                :title="collapsed ? undefined : item.dot"
                :aria-label="item.dot"
              />
            </a>
          </RouterLink>
        </div>
      </div>

      <!-- Ausgeklappt: so breit wie die Leiste und direkt über dem Profil. Eingeklappt: rechts daneben. -->
      <PopMenu align="left" :width="244" :placement="collapsed ? 'right' : 'top'" :match-width="!collapsed" :offset="collapsed ? 16 : 12">
        <!-- Geöffnet sieht das Profil aus wie das Menü darüber: gleiche Fläche, Rand, Rundung und Schatten -->
        <template #trigger="{ open: menuOpen }">
          <button
            data-tour="nav-profile"
            class="flex items-center gap-3 rounded-md border py-2 text-left transition-[background-color,border-color,box-shadow]"
            :class="[
              collapsed ? 'w-[52px] justify-center' : 'w-full px-2',
              menuOpen ? 'border-line bg-surface shadow-float' : 'border-transparent hover:bg-ink/[0.05]',
            ]"
            :title="collapsed ? session.user?.name : undefined"
          >
            <span class="grid size-9 shrink-0 place-items-center rounded-full bg-ink text-[13px] font-semibold text-surface">
              {{ initials(session.user?.name ?? '?') }}
            </span>
            <span v-if="!collapsed" class="min-w-0 flex-1">
              <span class="block truncate text-[14.5px] leading-tight font-medium">{{ session.user?.name }}</span>
              <span class="block truncate text-[12.5px] leading-tight text-ink-3">{{ session.user?.roles.map((r) => r.name).join(', ') }}</span>
            </span>
            <PhCaretUpDown v-if="!collapsed" :size="15" class="shrink-0 text-ink-3" />
          </button>
        </template>
        <!-- Einträge im selben Raster wie die Navigation darüber: Symbol und Text stehen auf derselben Linie.
             Der Name steht schon im Auslöser – hier nur, was dort fehlt (die Anmelde-Adresse). -->
        <p class="truncate px-[15px] pt-1.5 pb-2 text-[13.5px] text-ink-3" :title="session.user?.email">{{ session.user?.email }}</p>
        <button class="profile-item" @click="router.push('/account')"><PhUserCircle :size="19" /> Mein Konto</button>
        <button class="profile-item" @click="toggleTheme">
          <PhSun v-if="isDark" :size="19" />
          <PhMoon v-else :size="19" />
          {{ isDark ? 'Helles Design' : 'Dunkles Design' }}
        </button>
        <div class="mx-[7px] my-[5px] h-px bg-line" />
        <button class="profile-item" @click="signOut"><PhSignOut :size="19" /> Abmelden</button>
      </PopMenu>
    </nav>

    <!-- Arbeitsfläche -->
    <!-- tabindex: Nach einer Führung kehrt der Fokus hierher zurück, wenn es seine alte Stelle nicht mehr gibt -->
    <main tabindex="-1" :inert="compact && navOpen" class="min-h-0 min-w-0 flex-1 overflow-hidden lg:rounded-[18px] bg-paper shadow-[0_0_0_1px_var(--line)] focus:outline-none">
      <!-- ownInstance: von einem Inhaltstyp zum nächsten den Editor neu aufbauen, statt den alten Stand weiterzuzeigen -->
      <RouterView :key="route.meta.ownInstance ? route.path : 'view'" />
    </main>

    <CommandPalette />
    <TourOffer />
    <TourHost />
  </div>
</template>

<style scoped>
/* Wie die Einträge der Navigation: gleiche Höhe, Schrift, Farbe und Symbolposition */
/* Genau so breit wie die Trennlinie (mx-[7px]) – auch die Hover-Fläche ragt nicht darüber hinaus */
.profile-item {
  display: flex;
  height: 40px;
  width: calc(100% - 14px);
  margin: 0 7px;
  align-items: center;
  gap: 12px;
  border-radius: 8px;
  padding: 0 8px;
  text-align: left;
  font-size: 15px;
  color: var(--ink-2);
  transition:
    background-color 0.15s,
    color 0.15s;
}
.profile-item + .profile-item {
  margin-top: 6px;
}
.profile-item:hover,
.profile-item:focus-visible {
  background: color-mix(in srgb, var(--ink) 5%, transparent);
  color: var(--ink);
  outline: none;
}
.profile-item :deep(svg) {
  flex: none;
  color: var(--ink-3);
}
</style>
