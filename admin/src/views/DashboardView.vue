<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { PhArrowRight, PhArrowUpRight, PhCopy, PhMagnifyingGlass } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import { deliveryOrigin, errorMessage, http } from '../lib/api';
import { can, session } from '../lib/session';
import { openPalette } from '../lib/palette';
import { relativeTime, toast } from '../lib/ui';
import type { AuditEntry } from '../lib/types';

interface Dashboard {
  stats: { pages: number; published: number; drafts: number; elements: number; media: number; users: number; contentTypes: number };
  recentPages?: { id: number; title: string; status: string; kind: string; updatedAt: string; editor: string | null; path: string }[];
  activity?: AuditEntry[];
}

const data = ref<Dashboard | null>(null);
onMounted(async () => {
  try {
    data.value = await http.get<Dashboard>('/api/admin/dashboard');
  } catch (err) {
    toast.error(errorMessage(err));
  }
});

const today = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
const greeting = computed(() => {
  const h = new Date().getHours();
  const name = session.user?.name.split(' ')[0] ?? '';
  return `${h < 11 ? 'Guten Morgen' : h < 18 ? 'Hallo' : 'Guten Abend'}, ${name}.`;
});

const stats = computed(() =>
  data.value
    ? [
        { label: 'Seiten live', value: data.value.stats.published, of: data.value.stats.pages as number | undefined },
        { label: 'Entwürfe', value: data.value.stats.drafts, of: undefined },
        { label: 'Content-Elemente', value: data.value.stats.elements, of: undefined },
        { label: 'Dateien', value: data.value.stats.media, of: undefined },
      ]
    : [],
);

const example = computed(() => `${deliveryOrigin}/page/produkte`);
function copy(text: string) {
  navigator.clipboard.writeText(text).then(() => toast.success('Kopiert'));
}
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
</script>

<template>
  <ViewFrame>
    <!-- Begrüßung -->
    <header class="mb-10">
      <p class="text-[15px] text-ink-3 first-letter:uppercase">{{ today }}</p>
      <h1 class="mt-1 text-[44px] tracking-[-0.04em]">{{ greeting }}</h1>
    </header>

    <!-- Spotlight im Zentrum -->
    <button
      class="group mb-14 flex h-16 w-full max-w-[760px] items-center gap-4 rounded-[16px] border border-line bg-surface px-5 text-left shadow-float transition hover:border-line-strong"
      @click="openPalette()"
    >
      <PhMagnifyingGlass :size="22" class="text-ink-3" />
      <span class="flex-1 text-[17px] text-ink-3 group-hover:text-ink-2">Seite finden, anlegen oder irgendwohin springen …</span>
      <span class="flex gap-1"><kbd class="kbd text-[13px]">{{ isMac ? '⌘' : 'Strg' }}</kbd><kbd class="kbd text-[13px]">K</kbd></span>
    </button>

    <!-- Kennzahlen als große Ziffern, ohne Kacheln -->
    <section class="mb-16 grid grid-cols-2 gap-y-8 border-y border-line py-8 lg:grid-cols-4">
      <template v-if="data">
        <div v-for="(s, i) in stats" :key="s.label" class="px-1 lg:px-8" :class="i > 0 && 'lg:border-l lg:border-line'">
          <p class="text-[48px] leading-none font-semibold tracking-[-0.045em] tabular-nums">
            {{ s.value }}<span v-if="s.of !== undefined" class="text-[22px] font-medium tracking-normal text-ink-3"> / {{ s.of }}</span>
          </p>
          <p class="mt-2.5 text-[14.5px] text-ink-3">{{ s.label }}</p>
        </div>
      </template>
      <template v-else>
        <div v-for="i in 4" :key="i" class="px-8"><div class="h-[72px] animate-pulse rounded-md bg-sunk" /></div>
      </template>
    </section>

    <div class="grid items-start gap-14 lg:grid-cols-[minmax(0,1fr)_340px]">
      <!-- Zuletzt bearbeitet -->
      <section v-if="data?.recentPages">
        <div class="mb-4 flex items-baseline">
          <h2>Zuletzt bearbeitet</h2>
          <span class="flex-1" />
          <RouterLink to="/pages" class="inline-flex items-center gap-1 text-[14.5px] font-medium">Seitenbaum <PhArrowRight :size="14" /></RouterLink>
        </div>
        <ul v-if="data.recentPages.length" class="border-t border-line">
          <li v-for="p in data.recentPages" :key="p.id" class="border-b border-line">
            <RouterLink
              :to="`/pages/${p.id}`"
              class="group -mx-3 flex items-center gap-4 rounded-[12px] px-3 py-4 text-ink no-underline transition-colors hover:bg-sunk/70 hover:no-underline"
            >
              <span class="size-2.5 shrink-0 rounded-full" :class="p.status === 'published' ? 'bg-published' : 'border-2 border-draft'" />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-[16px] font-medium tracking-[-0.01em]">{{ p.title }}</span>
                <span class="block truncate font-mono text-[13px] text-ink-3">{{ p.path }}</span>
              </span>
              <span class="hidden shrink-0 text-right text-[13.5px] text-ink-3 sm:block">
                {{ relativeTime(p.updatedAt) }}<template v-if="p.editor"><br />{{ p.editor }}</template>
              </span>
              <PhArrowUpRight :size="16" class="shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100" />
            </RouterLink>
          </li>
        </ul>
        <p v-else class="border-t border-line py-10 text-center text-ink-3">Noch keine Seiten.</p>
      </section>

      <aside class="flex flex-col gap-12">
        <!-- Delivery -->
        <section>
          <h2 class="mb-1.5">Inhalte abrufen</h2>
          <p class="mb-4 text-[14.5px] leading-relaxed text-ink-3">Jede veröffentlichte Seite liegt unter ihrem Pfad als JSON bereit.</p>
          <div class="flex items-center gap-1 rounded-[12px] bg-sunk p-1.5 pl-3.5">
            <span class="font-mono text-[12.5px] font-semibold text-brand">GET</span>
            <code class="min-w-0 flex-1 truncate px-1.5 text-[13.5px]">{{ example }}</code>
            <button class="icon-btn" title="Kopieren" @click="copy(example)"><PhCopy :size="16" /></button>
            <a :href="example" target="_blank" rel="noopener" class="icon-btn" title="Öffnen"><PhArrowUpRight :size="16" /></a>
          </div>
          <RouterLink v-if="can('tokens.manage')" to="/api" class="mt-3 inline-flex items-center gap-1 text-[14px] font-medium">
            Tokens &amp; Endpunkte <PhArrowRight :size="13" />
          </RouterLink>
        </section>

        <!-- Aktivität -->
        <section v-if="data?.activity?.length">
          <div class="mb-4 flex items-baseline">
            <h2>Aktivität</h2>
            <span class="flex-1" />
            <RouterLink to="/activity" class="text-[14.5px] font-medium">Alle</RouterLink>
          </div>
          <ol class="relative flex flex-col gap-5 border-l border-line pl-5">
            <li v-for="a in data.activity.slice(0, 8)" :key="a.id" class="relative">
              <span class="absolute top-[7px] -left-[24px] size-[7px] rounded-full bg-line-strong ring-4 ring-paper" />
              <p class="text-[14.5px] leading-snug">{{ a.summary }}</p>
              <p class="mt-0.5 text-[13px] text-ink-3">{{ a.user ?? 'System' }} · {{ relativeTime(a.createdAt) }}</p>
            </li>
          </ol>
        </section>
      </aside>
    </div>
  </ViewFrame>
</template>
