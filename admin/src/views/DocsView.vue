<script setup lang="ts">
import { computed, nextTick, ref, watch, type Component } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  PhArrowLeft,
  PhArrowRight,
  PhBracketsCurly,
  PhCaretDown,
  PhCursorClick,
  PhDatabase,
  PhHardDrives,
  PhImages,
  PhMagnifyingGlass,
  PhPencilSimpleLine,
  PhPlugs,
  PhPuzzlePiece,
  PhRobot,
  PhRocketLaunch,
  PhShapes,
  PhShieldCheck,
  PhTrendUp,
  PhUsers,
} from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import DocBlocks from '../components/docs/DocBlocks.vue';
import DocFigure from '../components/docs/DocFigure.vue';
import { deliveryOrigin } from '../lib/api';
import { buildDocs, type DocChapter } from '../lib/docs';

/**
 * Dokumentation im Backend – zum Überfliegen gebaut: links immer alle Kapitel (ein Klick wechselt), darüber die Suche;
 * je Kapitel ein „Kurz gesagt“, je Abschnitt ein Satz, ein Schaubild oder eine Tabelle. Einzelheiten stehen eingeklappt.
 */
const route = useRoute();
const router = useRouter();
const chapters = buildDocs(deliveryOrigin);
const ICONS: Record<DocChapter['icon'], Component> = {
  rocket: PhRocketLaunch,
  pencil: PhPencilSimpleLine,
  image: PhImages,
  database: PhDatabase,
  search: PhTrendUp,
  plug: PhPlugs,
  cursor: PhCursorClick,
  shapes: PhShapes,
  code: PhBracketsCurly,
  robot: PhRobot,
  puzzle: PhPuzzlePiece,
  users: PhUsers,
  server: PhHardDrives,
  shield: PhShieldCheck,
};
const GROUPS = [
  { audience: 'Redaktion', title: 'Inhalte pflegen', text: 'Für alle, die Seiten bauen und Texte ändern.' },
  { audience: 'Entwicklung', title: 'Entwickeln', text: 'Für alle, die ein Frontend anbinden oder Elysium CMS erweitern.' },
  { audience: 'Betrieb', title: 'Betreiben', text: 'Für alle, die die Installation verwalten.' },
] as const;

/** Ohne Angabe in der Adresse: das erste Kapitel */
const current = computed(() => chapters.find((c) => c.id === route.params.chapter) ?? chapters[0]!);
const index = computed(() => chapters.indexOf(current.value));

// ---------------------------------------------------------------- Suche über alle Abschnitte
const q = ref('');
const hits = computed(() => {
  const term = q.value.trim().toLowerCase();
  if (term.length < 2) return [];
  return chapters
    .flatMap((c) => c.sections.map((s, i) => ({ chapter: c, section: s, i })))
    .filter(({ chapter, section }) => `${chapter.title} ${section.title} ${section.lead ?? ''} ${JSON.stringify(section.blocks)} ${JSON.stringify(section.more ?? '')}`.toLowerCase().includes(term))
    .slice(0, 12);
});

function open(chapter: DocChapter, section?: number) {
  q.value = '';
  router.push({ path: `/docs/${chapter.id}`, query: section === undefined ? {} : { s: String(section) } });
}
function jump(i: number) {
  document.getElementById(`doc-section-${i}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
// Aus der Suche direkt zum Abschnitt; sonst beginnt jedes Kapitel oben
watch(
  () => [route.params.chapter, route.query.s],
  () =>
    nextTick(() => {
      if (typeof route.query.s === 'string') jump(Number(route.query.s));
      // Neues Kapitel beginnt oben (der Bereich, der scrollt, ist der Rahmen der Ansicht)
      else document.getElementById('doc-top')?.closest('.overflow-y-auto')?.scrollTo({ top: 0 });
    }),
  { immediate: true },
);
</script>

<template>
  <ViewFrame>
    <span id="doc-top" />
    <PageHeader title="Dokumentation" description="Kurz erklärt, zum Nachschlagen." />

    <div class="flex flex-col gap-8 lg:flex-row lg:items-start">
      <!-- Immer da: Suche und alle Kapitel – ein Klick wechselt -->
      <nav class="shrink-0 lg:sticky lg:top-6 lg:w-[232px]" aria-label="Kapitel">
        <div class="relative">
          <PhMagnifyingGlass :size="16" class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
          <input v-model="q" class="input pl-9" type="search" placeholder="Suchen …" aria-label="Dokumentation durchsuchen" />
        </div>
        <div v-for="g in GROUPS" :key="g.audience" class="mt-5">
          <p class="px-3 text-[12.5px] font-semibold tracking-wide text-ink-3 uppercase" :title="g.text">{{ g.title }}</p>
          <ul class="mt-1.5 flex flex-col gap-0.5">
            <li v-for="c in chapters.filter((x) => x.audience === g.audience)" :key="c.id">
              <button
                type="button"
                class="flex w-full items-center gap-2.5 rounded-[10px] border px-3 py-2 text-left text-[14.5px] transition-colors"
                :class="c.id === current.id && !q ? 'border-line bg-surface font-medium text-ink' : 'border-transparent text-ink-2 hover:bg-ink/[0.05]'"
                :aria-current="c.id === current.id ? 'page' : undefined"
                @click="open(c)"
              >
                <component :is="ICONS[c.icon]" :size="17" :class="c.id === current.id && !q ? 'text-brand' : 'text-ink-3'" class="shrink-0" />
                <span class="min-w-0 truncate">{{ c.title }}</span>
              </button>
            </li>
          </ul>
        </div>
      </nav>

      <!-- Treffer der Suche -->
      <div v-if="q.trim().length >= 2" class="min-w-0 flex-1">
        <h2 class="text-[19px]">Suche nach „{{ q.trim() }}“</h2>
        <p v-if="!hits.length" class="mt-2 text-[15px] text-ink-3">Dazu steht hier nichts. Versuch ein anderes Wort – oder nimm links ein Kapitel.</p>
        <ul v-else class="card mt-4 divide-y divide-line overflow-hidden">
          <li v-for="h in hits" :key="`${h.chapter.id}-${h.i}`">
            <button type="button" class="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-sunk/60" @click="open(h.chapter, h.i)">
              <component :is="ICONS[h.chapter.icon]" :size="18" class="shrink-0 text-ink-3" />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-[15px] font-medium">{{ h.section.title }}</span>
                <span class="block truncate text-[13px] text-ink-3">{{ h.chapter.title }}<template v-if="h.section.lead"> · {{ h.section.lead.replace(/[`*]/g, '') }}</template></span>
              </span>
              <PhArrowRight :size="15" class="shrink-0 text-ink-3" />
            </button>
          </li>
        </ul>
      </div>

      <!-- Das gewählte Kapitel -->
      <article v-else class="min-w-0 flex-1">
        <header class="flex items-start gap-3.5">
          <span class="grid size-11 shrink-0 place-items-center rounded-[12px] bg-brand-soft text-brand"><component :is="ICONS[current.icon]" :size="22" weight="bold" /></span>
          <div class="min-w-0">
            <h2 class="text-[22px] leading-tight tracking-[-0.02em]">{{ current.title }}</h2>
            <p class="mt-0.5 text-[15px] text-ink-3">{{ current.intro }}</p>
          </div>
        </header>

        <!-- Das Wichtigste zuerst – wer nur das liest, weiß Bescheid -->
        <section class="mt-5 rounded-md border border-brand/30 bg-brand-softer px-5 py-4">
          <p class="text-[12.5px] font-semibold tracking-wide text-brand uppercase">Kurz gesagt</p>
          <ul class="mt-2 flex flex-col gap-1.5">
            <li v-for="(point, i) in current.summary" :key="i" class="flex gap-2.5 text-[15px] leading-relaxed text-ink">
              <span class="mt-[9px] size-1.5 shrink-0 rounded-full bg-brand" />
              <span>
                <template v-for="(t, k) in point.split(/(`[^`]+`)/).filter(Boolean)" :key="k">
                  <code v-if="t.startsWith('`')" class="rounded-[5px] bg-surface px-1.5 py-0.5 font-mono text-[0.9em]">{{ t.slice(1, -1) }}</code>
                  <template v-else>{{ t }}</template>
                </template>
              </span>
            </li>
          </ul>
        </section>

        <!-- Sprungmarken: bei mehr als drei Abschnitten -->
        <p v-if="current.sections.length > 3" class="mt-4 flex flex-wrap gap-1.5">
          <button v-for="(s, i) in current.sections" :key="s.title" type="button" class="badge hover:border-line-strong hover:text-ink" @click="jump(i)">{{ s.title }}</button>
        </p>

        <section v-for="(s, i) in current.sections" :id="`doc-section-${i}`" :key="s.title" class="card mt-5 scroll-mt-6 px-6 py-5">
          <h3 class="text-[17px]">{{ s.title }}</h3>
          <p v-if="s.lead" class="mt-1 text-[15px] text-ink-3">
            <template v-for="(t, k) in s.lead.split(/(`[^`]+`)/).filter(Boolean)" :key="k">
              <code v-if="t.startsWith('`')" class="rounded-[5px] bg-sunk px-1.5 py-0.5 font-mono text-[0.9em] text-ink-2">{{ t.slice(1, -1) }}</code>
              <template v-else>{{ t }}</template>
            </template>
          </p>
          <DocFigure v-if="s.figure" :name="s.figure" />
          <DocBlocks :blocks="s.blocks" />
          <!-- Einzelheiten bleiben zu, bis man sie braucht -->
          <details v-if="s.more" class="group mt-4 rounded-md border border-line">
            <summary class="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-[14.5px] font-medium text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
              <PhCaretDown :size="14" class="shrink-0 text-ink-3 transition-transform group-open:rotate-180" /> {{ s.more.label }}
            </summary>
            <div class="border-t border-line px-4 pb-4"><DocBlocks :blocks="s.more.blocks" /></div>
          </details>
        </section>

        <!-- Weiterblättern -->
        <nav class="mt-7 grid gap-3 grid-cols-1 sm:grid-cols-2" aria-label="Weitere Kapitel">
          <button v-if="chapters[index - 1]" type="button" class="card flex items-center gap-3 px-4 py-3 text-left hover:border-line-strong" @click="open(chapters[index - 1]!)">
            <PhArrowLeft :size="16" class="shrink-0 text-ink-3" />
            <span class="min-w-0"><span class="block text-[12.5px] text-ink-3">Davor</span><span class="block truncate text-[15px] font-medium">{{ chapters[index - 1]!.title }}</span></span>
          </button>
          <span v-else />
          <button v-if="chapters[index + 1]" type="button" class="card flex items-center justify-end gap-3 px-4 py-3 text-right hover:border-line-strong" @click="open(chapters[index + 1]!)">
            <span class="min-w-0"><span class="block text-[12.5px] text-ink-3">Weiter</span><span class="block truncate text-[15px] font-medium">{{ chapters[index + 1]!.title }}</span></span>
            <PhArrowRight :size="16" class="shrink-0 text-ink-3" />
          </button>
        </nav>
      </article>
    </div>
  </ViewFrame>
</template>
