<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue';
import { useRouter } from 'vue-router';
import {
  PhCaretUpDown,
  PhClockCounterClockwise,
  PhDatabase,
  PhGearSix,
  PhImages,
  PhKey,
  PhMagnifyingGlass,
  PhMoon,
  PhPuzzlePiece,
  PhMonitorPlay,
  PhArrowsSplit,
  PhTrash,
  PhShapes,
  PhSidebarSimple,
  PhShieldCheck,
  PhSignOut,
  PhSquaresFour,
  PhSun,
  PhTreeStructure,
  PhUserCircle,
  PhUsers,
} from '@phosphor-icons/vue';
import BrandMark from './BrandMark.vue';
import PopMenu from './PopMenu.vue';
import CommandPalette from './CommandPalette.vue';
import { can, logout, session } from '../lib/session';
import { openPalette } from '../lib/palette';
import { initials, storage } from '../lib/ui';
import { TYPE_ICONS } from '../lib/icons';

const router = useRouter();
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

interface NavItem {
  to: string;
  label: string;
  icon: Component;
  exact?: boolean;
  perm?: string;
}

const groups = computed(() => {
  const all: { label: string; items: NavItem[] }[] = [
    {
      label: 'Inhalte',
      items: [
        { to: '/', label: 'Übersicht', icon: PhSquaresFour, exact: true },
        { to: '/pages', label: 'Seiten', icon: PhTreeStructure, perm: 'pages.view' },
        { to: '/visual', label: 'Visuell bearbeiten', icon: PhMonitorPlay, perm: 'pages.view' },
        { to: '/records', label: 'Datensätze', icon: PhDatabase, perm: 'pages.view' },
        { to: '/content-types', label: 'Inhaltstypen', icon: PhShapes, perm: 'pages.view' },
        { to: '/media', label: 'Medien', icon: PhImages, perm: 'media.view' },
        { to: '/redirects', label: 'Weiterleitungen', icon: PhArrowsSplit, perm: 'redirects.manage' },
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
        { to: '/users', label: 'Benutzer', icon: PhUsers, perm: 'users.manage' },
        { to: '/roles', label: 'Rollen', icon: PhShieldCheck, perm: 'roles.manage' },
        { to: '/api', label: 'API-Zugriff', icon: PhKey, perm: 'tokens.manage' },
        { to: '/extensions', label: 'Extensions', icon: PhPuzzlePiece, perm: 'extensions.manage' },
        { to: '/activity', label: 'Verlauf', icon: PhClockCounterClockwise, perm: 'audit.view' },
        { to: '/settings', label: 'Einstellungen', icon: PhGearSix, perm: 'settings.manage' },
      ],
    },
  ];
  return all.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || can(i.perm)) })).filter((g) => g.items.length);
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
const collapsed = ref(navStore.get());
const logoShape = ref<'default' | 'square' | 'wide'>('default');
watch(collapsed, (v) => navStore.set(v));
function onKey(e: KeyboardEvent) {
  // ⌘. / Strg+. klappt die Navigation ein/aus
  if ((e.metaKey || e.ctrlKey) && e.key === '.') {
    e.preventDefault();
    collapsed.value = !collapsed.value;
  }
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

async function signOut() {
  await logout();
  router.push('/login');
}
</script>

<template>
  <div class="flex h-full bg-frame p-2">
    <!-- Seitenleiste liegt direkt auf dem Rahmen -->
    <nav
      class="flex shrink-0 flex-col pt-3 pb-2 transition-[width] duration-200 ease-snap"
      :class="collapsed ? 'w-[68px] px-2' : 'w-[260px] px-3'"
      aria-label="Hauptnavigation"
    >
      <div class="mb-5 flex items-center" :class="collapsed ? 'flex-col gap-3' : 'gap-1'">
        <RouterLink to="/" class="flex min-w-0 flex-1 items-center gap-3 text-ink hover:no-underline" :class="collapsed ? 'justify-center' : 'px-2'" :title="collapsed || logoShape === 'wide' ? session.siteName || 'Übersicht' : undefined">
          <BrandMark :size="32" :compact="collapsed" @shape="logoShape = $event" />
          <!-- Eigenes Schriftzug-Logo steht für sich; eine eigene Bildmarke bekommt den Projektnamen daneben -->
          <span v-if="!collapsed && logoShape !== 'wide'" class="min-w-0">
            <template v-if="logoShape === 'default'">
              <span class="block text-[16px] leading-tight font-semibold tracking-[-0.025em]">Mediend</span>
              <span class="block truncate text-[13px] leading-tight text-ink-3">{{ session.siteName }}</span>
            </template>
            <span v-else class="block truncate text-[15.5px] leading-tight font-semibold tracking-[-0.02em]">{{ session.siteName }}</span>
          </span>
        </RouterLink>
        <button
          class="icon-btn shrink-0"
          :title="collapsed ? `Navigation ausklappen (${isMac ? '⌘' : 'Strg+'}.)` : `Navigation einklappen (${isMac ? '⌘' : 'Strg+'}.)`"
          :aria-label="collapsed ? 'Navigation ausklappen' : 'Navigation einklappen'"
          @click="collapsed = !collapsed"
        >
          <PhSidebarSimple :size="18" />
        </button>
      </div>

      <button
        v-if="collapsed"
        class="mx-auto mb-6 grid size-10 place-items-center rounded-sm border border-line-strong bg-surface text-ink-2 transition-colors hover:border-ink-3/60 hover:text-ink"
        :title="`Suchen (${isMac ? '⌘' : 'Strg+'}K)`"
        @click="openPalette()"
      >
        <PhMagnifyingGlass :size="17" />
      </button>
      <button
        v-else
        class="mb-6 flex h-10 items-center gap-3 rounded-sm border border-line-strong bg-surface px-3 text-[14.5px] text-ink-3 transition-colors hover:border-ink-3/60 hover:text-ink-2"
        @click="openPalette()"
      >
        <PhMagnifyingGlass :size="17" class="text-ink-2" />
        <span class="flex-1 text-left">Suchen …</span>
        <span class="font-mono text-[12px] tracking-wide text-ink-3">{{ isMac ? '⌘K' : 'Strg K' }}</span>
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
              class="mb-0.5 flex h-10 items-center gap-3 rounded-[10px] border text-[15px] no-underline transition-colors hover:no-underline"
              :title="collapsed ? item.label : undefined"
              :class="[
                // Aktiv: schlichte, flache Fläche (kein Rand, kein Schatten) – eingeklappt als Quadrat
                (item.exact ? isExactActive : isActive)
                  ? 'border-transparent bg-ink/[0.08] font-medium text-ink'
                  : 'border-transparent text-ink-2 hover:bg-ink/[0.05] hover:text-ink',
                collapsed ? 'mx-auto w-10 justify-center' : 'px-3',
              ]"
              @click="navigate"
            >
              <component
                :is="item.icon"
                :size="19"
                :weight="(item.exact ? isExactActive : isActive) ? 'fill' : 'regular'"
                :class="[(item.exact ? isExactActive : isActive) ? 'text-brand' : 'text-ink-3', 'ai' in item && item.ai && 'ai-icon']"
              />
              <template v-if="!collapsed">{{ item.label }}</template>
            </a>
          </RouterLink>
        </div>
      </div>

      <PopMenu align="left" :width="244">
        <template #trigger>
          <button
            class="flex items-center gap-3 rounded-[12px] py-2 text-left transition-colors hover:bg-ink/[0.05]"
            :class="collapsed ? 'w-[52px] justify-center' : 'w-[236px] px-2'"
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
        <div class="border-b border-line px-3 pt-2 pb-3">
          <p class="font-medium">{{ session.user?.name }}</p>
          <p class="truncate text-[13.5px] text-ink-3">{{ session.user?.email }}</p>
        </div>
        <div class="pt-1">
          <button class="menu-item" @click="router.push('/account')"><PhUserCircle :size="18" /> Mein Konto</button>
          <button class="menu-item" @click="toggleTheme">
            <PhSun v-if="isDark" :size="18" />
            <PhMoon v-else :size="18" />
            {{ isDark ? 'Helles Design' : 'Dunkles Design' }}
          </button>
          <div class="mx-1 my-[5px] h-px bg-line" />
          <button class="menu-item" @click="signOut"><PhSignOut :size="18" /> Abmelden</button>
        </div>
      </PopMenu>
    </nav>

    <!-- Arbeitsfläche -->
    <main class="min-w-0 flex-1 overflow-hidden rounded-[18px] bg-paper shadow-[0_0_0_1px_rgb(16_16_20/0.05),0_1px_4px_rgb(16_16_20/0.06)]">
      <RouterView />
    </main>

    <CommandPalette />
  </div>
</template>
