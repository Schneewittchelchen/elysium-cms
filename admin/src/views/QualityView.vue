<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { PhArrowsClockwise, PhCheckCircle, PhLinkSimple, PhMonitorPlay, PhNotePencil } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import { errorMessage, http } from '../lib/api';
import { relativeTime, toast } from '../lib/ui';
import { can } from '../lib/session';

/**
 * Qualitätssicherung: was vor dem Veröffentlichen auffallen sollte, über alle Seiten hinweg.
 * Oben, wovon es wie viel gibt (zum Filtern), darunter je Seite die Hinweise und der Weg dorthin.
 */
type Severity = 'error' | 'warn' | 'info';
interface Finding {
  kind: string;
  severity: Severity;
  pageId: number;
  elementId: number | null;
  message: string;
}
interface Report {
  checkedAt: string;
  pages: { id: number; title: string; path: string; status: string }[];
  findings: Finding[];
  kinds: { kind: string; label: string; severity: Severity }[];
  externalCount: number;
}

const report = ref<Report | null>(null);
const external = ref<{ checked: number; skipped: number; findings: Finding[] } | null>(null);
const loading = ref(true);
const checkingLinks = ref(false);
const filter = ref<string | null>(null);

async function load() {
  loading.value = true;
  try {
    report.value = await http.get<Report>('/api/admin/quality');
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

async function checkLinks() {
  checkingLinks.value = true;
  try {
    external.value = await http.post('/api/admin/quality/links');
    const n = external.value!.findings.length;
    toast.success(n ? `${n} defekte externe Links gefunden` : `Alle ${external.value!.checked} externen Links antworten`);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    checkingLinks.value = false;
  }
}

const findings = computed(() => [...(external.value?.findings ?? []), ...(report.value?.findings ?? [])]);
const counts = computed(() => {
  const out: Record<string, number> = {};
  for (const f of findings.value) out[f.kind] = (out[f.kind] ?? 0) + 1;
  return out;
});
const kinds = computed(() => (report.value?.kinds ?? []).filter((k) => counts.value[k.kind]));
const shown = computed(() => findings.value.filter((f) => !filter.value || f.kind === filter.value));
/** Hinweise je Seite – Seiten mit Fehlern zuerst */
const groups = computed(() => {
  const rank = { error: 0, warn: 1, info: 2 } as const;
  return (report.value?.pages ?? [])
    .map((page) => ({ page, items: shown.value.filter((f) => f.pageId === page.id).sort((a, b) => rank[a.severity] - rank[b.severity]) }))
    .filter((g) => g.items.length)
    .sort((a, b) => rank[a.items[0]!.severity] - rank[b.items[0]!.severity] || b.items.length - a.items.length);
});
const dot = { error: 'bg-danger', warn: 'bg-draft', info: 'bg-line-strong' } as const;
const word = { error: 'Fehler', warn: 'Sollte behoben werden', info: 'Zur Kenntnis' } as const;
</script>

<template>
  <ViewFrame>
    <PageHeader title="Qualitätssicherung" description="Was auffallen sollte, bevor es Besucher sehen. Geprüft wird der Arbeitsstand aller Seiten.">
      <button class="btn" :disabled="loading" @click="load"><PhArrowsClockwise :size="15" /> Neu prüfen</button>
    </PageHeader>

    <div v-if="loading && !report" class="h-48 animate-pulse rounded-md bg-sunk" />
    <template v-else-if="report">
      <!-- Wovon gibt es wie viel? Ein Klick filtert. -->
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="badge h-8 px-3 text-[13.5px]" :class="!filter && 'border-line-strong bg-surface font-semibold text-ink'" @click="filter = null">
          Alle <span class="text-ink-3">{{ findings.length }}</span>
        </button>
        <button
          v-for="k in kinds"
          :key="k.kind"
          type="button"
          class="badge h-8 gap-2 px-3 text-[13.5px]"
          :class="filter === k.kind && 'border-line-strong bg-surface font-semibold text-ink'"
          @click="filter = filter === k.kind ? null : k.kind"
        >
          <span class="size-2 rounded-full" :class="dot[k.severity]" /> {{ k.label }} <span class="text-ink-3">{{ counts[k.kind] }}</span>
        </button>
        <span class="flex-1" />
        <button v-if="report.externalCount && can('pages.edit')" class="btn" :disabled="checkingLinks" :title="`${report.externalCount} Adressen außerhalb der Website wirklich aufrufen – dauert einen Moment`" @click="checkLinks">
          <span v-if="checkingLinks" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
          <PhLinkSimple v-else :size="15" />
          {{ checkingLinks ? 'Prüft …' : `${report.externalCount} externe Links prüfen` }}
        </button>
      </div>
      <p class="mt-2 text-[13px] text-ink-3">
        {{ report.pages.length }} Seiten geprüft {{ relativeTime(report.checkedAt) }}<template v-if="external"> · {{ external.checked }} externe Links aufgerufen<template v-if="external.skipped">, {{ external.skipped }} übersprungen</template></template>
      </p>

      <div v-if="!groups.length" class="card mt-6 flex flex-col items-center px-6 py-12 text-center">
        <PhCheckCircle :size="34" weight="fill" class="text-brand" />
        <p class="mt-3 text-[17px] font-semibold">{{ filter ? 'Hier ist alles in Ordnung' : 'Alles in Ordnung' }}</p>
        <p class="mt-1 text-[15px] text-ink-3">{{ filter ? 'In dieser Kategorie gibt es nichts zu tun.' : 'Auf keiner Seite ist etwas aufgefallen.' }}</p>
      </div>

      <section v-for="g in groups" :key="g.page.id" class="card mt-4 overflow-hidden">
        <header class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-5 py-3">
          <div class="min-w-[min(100%,200px)] flex-1">
            <p class="truncate text-[15.5px] font-semibold">{{ g.page.title }}</p>
            <p class="truncate font-mono text-[12.5px] text-ink-3">{{ g.page.path }} · {{ g.page.status === 'published' ? 'veröffentlicht' : 'Entwurf' }}</p>
          </div>
          <RouterLink :to="`/pages/${g.page.id}`" class="btn btn-sm hover:no-underline"><PhNotePencil :size="14" /> Seite</RouterLink>
          <RouterLink :to="`/visual/${g.page.id}`" class="btn btn-sm hover:no-underline"><PhMonitorPlay :size="14" /> Visuell</RouterLink>
        </header>
        <ul class="divide-y divide-line">
          <li v-for="(f, i) in g.items" :key="i" class="flex items-start gap-3 px-5 py-2.5 text-[14.5px] leading-snug">
            <span class="mt-[7px] size-2 shrink-0 rounded-full" :class="dot[f.severity]" :title="word[f.severity]" />
            <span class="min-w-0 flex-1 break-words text-ink-2">{{ f.message }}</span>
          </li>
        </ul>
      </section>
    </template>
  </ViewFrame>
</template>
