<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { PhArrowDownRight, PhArrowUpRight, PhChartBar, PhCode, PhCopy, PhMinus, PhTable } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import Modal from '../components/Modal.vue';
import StatList, { type StatRow } from '../components/StatList.vue';
import { deliveryOrigin, errorMessage, http } from '../lib/api';
import { storage, toast } from '../lib/ui';

/**
 * Statistiken: wie die Website besucht wird. Oben der Zeitraum und die Kennzahlen, dann der Verlauf, darunter
 * vier Ranglisten in zwei Spalten – links Seiten und Ereignisse, rechts Herkunft und Geräte. Jede Rangliste hat oben ihre Ansichten zum Umschalten.
 */
type Range = '7d' | '30d' | '90d' | '12m';
type Measure = 'visitors' | 'views';
interface Point {
  date: string;
  views: number;
  visitors: number;
}
interface Totals {
  views: number;
  visitors: number;
  bounces: number;
  duration: number;
}
interface Count {
  value: string;
  count: number;
}
interface PageRow {
  path: string;
  pageId: number | null;
  title: string | null;
  views: number;
  visitors: number;
}
interface Summary {
  range: Range;
  unit: 'day' | 'month';
  hasData: boolean;
  online: number;
  totals: Totals;
  previous: Totals;
  series: Point[];
  pages: PageRow[];
  entries: PageRow[];
  sources: { source: string; visitors: number }[];
  campaigns: Count[];
  devices: Count[];
  browsers: Count[];
  systems: Count[];
  languages: Count[];
  events: Count[];
}

const RANGES: { key: Range; label: string; before: string }[] = [
  { key: '7d', label: '7 Tage', before: 'den 7 Tagen davor' },
  { key: '30d', label: '30 Tage', before: 'den 30 Tagen davor' },
  { key: '90d', label: '90 Tage', before: 'den 90 Tagen davor' },
  { key: '12m', label: '12 Monate', before: 'den 12 Monaten davor' },
];
const MEASURES: { key: Measure; label: string }[] = [
  { key: 'visitors', label: 'Besucher' },
  { key: 'views', label: 'Aufrufe' },
];

const rangeStore = storage<Range>('visits-range', '30d');
const range = ref<Range>(RANGES.some((r) => r.key === rangeStore.get()) ? rangeStore.get() : '30d');
const measure = ref<Measure>('visitors');
const data = ref<Summary | null>(null);
const loading = ref(true);
const asTable = ref(false);
const setupOpen = ref(false);

async function load(quiet = false) {
  if (!quiet) loading.value = true;
  try {
    data.value = await http.get<Summary>(`/api/admin/visits?range=${range.value}`);
  } catch (err) {
    if (!quiet) toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
// „Gerade auf der Website“ soll stimmen, ohne dass man neu lädt
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void load();
  timer = setInterval(() => document.visibilityState === 'visible' && void load(true), 60_000);
});
onBeforeUnmount(() => clearInterval(timer));
watch(range, (r) => {
  rangeStore.set(r);
  void load();
});

const number = new Intl.NumberFormat('de-DE');
const decimal = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const dayFormat = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short' });
const dayLong = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
const monthFormat = new Intl.DateTimeFormat('de-DE', { month: 'short', year: '2-digit' });
const monthLong = new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' });
const dateOf = (key: string) => {
  const [y = 1970, m = 1, d = 1] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const label = (p: Point, long = false) => {
  const month = data.value?.unit === 'month';
  return (month ? (long ? monthLong : monthFormat) : long ? dayLong : dayFormat).format(dateOf(p.date));
};
const duration = (seconds: number) => {
  const s = Math.round(seconds);
  return s < 60 ? `${s} Sek.` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} Min.`;
};

// ---------------------------------------------------------------- Kennzahlen
const per = (t: Totals) => ({
  visitors: t.visitors,
  views: t.views,
  depth: t.visitors ? t.views / t.visitors : 0,
  single: t.visitors ? (t.bounces / t.visitors) * 100 : 0,
  time: t.visitors ? t.duration / t.visitors : 0,
});
const before = computed(() => RANGES.find((r) => r.key === range.value)!.before);
/** Veränderung zum Zeitraum davor – in Worten, nicht nur als Pfeil */
function change(now: number, was: number) {
  if (was === 0) return { icon: PhMinus, text: 'kein Vergleich' };
  const percent = Math.round(((now - was) / was) * 100);
  if (percent === 0) return { icon: PhMinus, text: 'unverändert' };
  return { icon: percent > 0 ? PhArrowUpRight : PhArrowDownRight, text: `${Math.abs(percent)} % ${percent > 0 ? 'mehr' : 'weniger'}` };
}
const figures = computed(() => {
  if (!data.value) return [];
  const now = per(data.value.totals);
  const was = per(data.value.previous);
  return [
    { key: 'visitors', label: 'Besucher', value: number.format(now.visitors), hint: 'Gezählt je Tag: Wer an zwei Tagen kommt, zählt zweimal.', change: change(now.visitors, was.visitors) },
    { key: 'views', label: 'Aufrufe', value: number.format(now.views), hint: 'Jede geöffnete Seite zählt – auch mehrere vom selben Besucher.', change: change(now.views, was.views) },
    { key: 'depth', label: 'Seiten je Besuch', value: decimal.format(now.depth), hint: 'Wie viele Seiten ein Besucher im Schnitt ansieht.', change: change(now.depth, was.depth) },
    { key: 'single', label: 'Nur eine Seite', value: `${Math.round(now.single)} %`, hint: 'Anteil der Besucher, die nach der ersten Seite wieder gegangen sind.', change: change(now.single, was.single) },
    { key: 'time', label: 'Dauer je Besuch', value: duration(now.time), hint: 'Zeit zwischen dem ersten und dem letzten Seitenaufruf, im Schnitt. Wer nur eine Seite ansieht, zählt mit 0 Sekunden.', change: change(now.time, was.time) },
  ];
});

// ---------------------------------------------------------------- Verlauf
const series = computed(() => data.value?.series ?? []);
/** Obere Grenze der Achse: eine runde Zahl, deren Hälfte auch rund ist */
const top = computed(() => {
  const max = Math.max(0, ...series.value.map((p) => p[measure.value]));
  if (max <= 2) return 2;
  const pow = 10 ** Math.floor(Math.log10(max));
  return ([2, 4, 6, 8, 10].find((m) => max <= m * pow) ?? 10) * pow;
});
const ticks = computed(() => [top.value, top.value / 2, 0]);
/** Nicht jeder Balken bekommt ein Datum – etwa sieben über die Breite, vom letzten aus gezählt */
const labelled = (i: number) => {
  const n = series.value.length;
  const step = n <= 12 ? 1 : Math.ceil(n / 7);
  return (n - 1 - i) % step === 0;
};
const hover = ref<number | null>(null);
const hovered = computed(() => (hover.value === null ? null : (series.value[hover.value] ?? null)));
const measureLabel = computed(() => MEASURES.find((m) => m.key === measure.value)!.label);

// ---------------------------------------------------------------- Ranglisten
const OTHER = '(weitere)';
const pagesTab = ref<'pages' | 'entries'>('pages');
const sourcesTab = ref<'sites' | 'campaigns'>('sites');
const devicesTab = ref<'devices' | 'browsers' | 'systems' | 'languages'>('devices');
const pageRows = (list: PageRow[]): StatRow[] =>
  list.slice(0, 10).map((p) => ({
    key: `${p.pageId}:${p.path}`,
    label: p.title ?? (p.path === OTHER ? 'Weitere Adressen' : p.path),
    sub: p.title ? p.path : undefined,
    to: p.pageId ? `/pages/${p.pageId}` : undefined,
    value: p.visitors,
    hint: pagesTab.value === 'pages' ? `${number.format(p.views)} Aufrufe` : undefined,
  }));
const plain = (list: Count[], name: (v: string) => string = (v) => v): StatRow[] => list.map((c) => ({ key: c.value, label: c.value === OTHER ? 'Weitere' : name(c.value), value: c.count }));
const languageNames = new Intl.DisplayNames(['de'], { type: 'language' });
const language = (code: string) => {
  try {
    const name = languageNames.of(code) ?? code;
    return name.charAt(0).toUpperCase() + name.slice(1);
  } catch {
    return code;
  }
};
const pagesList = computed(() => pageRows(pagesTab.value === 'pages' ? (data.value?.pages ?? []) : (data.value?.entries ?? [])));
const sourcesList = computed<StatRow[]>(() =>
  sourcesTab.value === 'campaigns'
    ? plain(data.value?.campaigns ?? [])
    : (data.value?.sources ?? []).slice(0, 10).map((s) => ({
        key: s.source,
        label: s.source === '' ? 'Direkt aufgerufen' : s.source === OTHER ? 'Weitere' : s.source,
        value: s.visitors,
        hint: s.source === '' ? 'Adresse eingetippt, Lesezeichen, Link aus einer E-Mail oder App' : undefined,
      })),
);
const devicesList = computed(() => (devicesTab.value === 'languages' ? plain(data.value?.languages ?? [], language) : plain(data.value?.[devicesTab.value] ?? [])));
const eventsList = computed(() => plain(data.value?.events ?? []).slice(0, 10));

const snippet = `<script src="${deliveryOrigin}/visits.js" defer><\/script>`;
const eventSnippet = '<button data-elysium-event="Angebot angefragt">Anfragen</button>';
const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast.success('Kopiert'));
</script>

<template>
  <ViewFrame>
    <PageHeader title="Statistiken" description="Wie die Website besucht wird – gezählt ohne Cookies und ohne Personen zu speichern.">
      <span v-if="data?.hasData" class="badge h-8 gap-2 px-3 text-[13.5px]" title="Besucher, die in den letzten fünf Minuten eine Seite aufgerufen haben">
        <span class="size-2 rounded-full" :class="data.online ? 'bg-brand' : 'bg-line-strong'" /> {{ number.format(data.online) }} gerade auf der Website
      </span>
      <button class="btn" @click="setupOpen = true"><PhCode :size="15" /> Einbinden</button>
      <div class="seg" role="group" aria-label="Zeitraum">
        <button v-for="r in RANGES" :key="r.key" type="button" class="seg-item" :aria-pressed="range === r.key" @click="range = r.key">{{ r.label }}</button>
      </div>
    </PageHeader>

    <div v-if="loading && !data" class="h-72 animate-pulse rounded-md bg-sunk" />
    <div v-else-if="data && !data.hasData" class="card">
      <EmptyState :icon="PhChartBar" title="Noch keine Zahlen" text="Damit Elysium CMS zählen kann, muss die Website jeden Seitenaufruf melden. Dafür genügt eine Zeile im Kopf der Website.">
        <button class="btn btn-primary" @click="setupOpen = true"><PhCode :size="15" /> So wird es eingebunden</button>
      </EmptyState>
    </div>
    <div v-else-if="!data" class="card">
      <EmptyState :icon="PhChartBar" title="Die Zahlen ließen sich nicht laden" text="Läuft der Server mit dem aktuellen Stand? Nach einem Update braucht er einen Neustart.">
        <button class="btn" @click="load()">Noch einmal versuchen</button>
      </EmptyState>
    </div>
    <template v-else>
      <!-- Kennzahlen des Zeitraums -->
      <dl class="grid grid-cols-2 gap-3 @2xl:grid-cols-3 @4xl:grid-cols-5">
        <div v-for="f in figures" :key="f.key" class="card min-w-0 px-3.5 py-4 sm:px-4 @5xl:px-5" :title="f.hint">
          <dt class="text-[14px] text-ink-2">{{ f.label }}</dt>
          <dd class="mt-1 text-[20px] leading-tight sm:text-[22px] @5xl:text-[28px] font-semibold tracking-[-0.02em] whitespace-nowrap text-ink tabular-nums">{{ f.value }}</dd>
          <dd class="mt-1 flex items-center gap-1.5 text-[13.5px] text-ink-3"><component :is="f.change.icon" :size="14" /> {{ f.change.text }}</dd>
        </div>
      </dl>
      <p class="mt-2 text-[13px] text-ink-3">Verglichen mit {{ before }}.</p>

      <!-- Verlauf -->
      <div class="card mt-3 px-5 pt-4 pb-4">
        <div class="mb-4 flex flex-wrap items-center gap-3">
          <h2 class="flex-1 text-[15.5px] whitespace-nowrap">{{ measureLabel }} je {{ data.unit === 'month' ? 'Monat' : 'Tag' }}</h2>
          <div class="seg seg-sm" role="group" aria-label="Was das Diagramm zeigt">
            <button v-for="m in MEASURES" :key="m.key" type="button" class="seg-item" :aria-pressed="measure === m.key" @click="measure = m.key">{{ m.label }}</button>
          </div>
          <button class="btn btn-sm" :aria-pressed="asTable" @click="asTable = !asTable">
            <component :is="asTable ? PhChartBar : PhTable" :size="15" /> {{ asTable ? 'Als Diagramm' : 'Als Tabelle' }}
          </button>
        </div>

        <div v-if="asTable" class="max-h-[320px] overflow-y-auto">
          <table class="table">
            <thead>
              <tr>
                <th>{{ data.unit === 'month' ? 'Monat' : 'Tag' }}</th>
                <th class="text-right">Besucher</th>
                <th class="text-right">Aufrufe</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in [...series].reverse()" :key="p.date">
                <td><span class="max-sm:hidden">{{ label(p, true) }}</span><span class="sm:hidden">{{ label(p) }}</span></td>
                <td class="text-right tabular-nums">{{ number.format(p.visitors) }}</td>
                <td class="text-right tabular-nums">{{ number.format(p.views) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="flex gap-3">
          <!-- Achse: drei ruhige Marken -->
          <div class="flex h-[220px] flex-col justify-between text-right text-[12px] leading-none text-ink-3 tabular-nums" aria-hidden="true">
            <span v-for="t in ticks" :key="t" class="-translate-y-1/2 first:translate-y-0 last:translate-y-0">{{ number.format(t) }}</span>
          </div>
          <div class="min-w-0 flex-1">
            <div class="relative h-[220px]" @mouseleave="hover = null">
              <div class="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden="true">
                <span v-for="t in ticks" :key="t" class="h-px bg-line" />
              </div>
              <div class="absolute inset-0 flex items-stretch gap-[2px]" role="img" :aria-label="`${measureLabel} je ${data.unit === 'month' ? 'Monat' : 'Tag'} – die Zahlen stehen auch in der Tabellenansicht`">
                <div v-for="(p, i) in series" :key="p.date" class="flex min-w-0 flex-1 items-end rounded-t-[5px]" :class="hover === i && 'bg-sunk'" @mouseenter="hover = i">
                  <span class="block w-full rounded-t-[4px] bg-brand" :class="hover !== null && hover !== i && 'opacity-60'" :style="{ height: `${(p[measure] / top) * 100}%`, minHeight: p[measure] > 0 ? '2px' : '0' }" />
                </div>
              </div>
              <!-- Der Hinweis hängt über der Spalte und bleibt im Diagramm -->
              <div
                v-if="hovered && hover !== null"
                class="pointer-events-none absolute top-1 z-10 w-max max-sm:right-0! max-sm:left-0! max-sm:w-auto! max-sm:transform-none! rounded-[10px] border border-line bg-surface px-3 py-2 text-[13px] shadow-md"
                :style="{ left: `${((hover + 0.5) / series.length) * 100}%`, transform: `translateX(${hover < series.length / 2 ? '12px' : 'calc(-100% - 12px)'})` }"
              >
                <p class="font-medium text-ink">{{ label(hovered, true) }}</p>
                <p class="mt-0.5 text-ink-2 tabular-nums">{{ number.format(hovered.visitors) }} Besucher · {{ number.format(hovered.views) }} Aufrufe</p>
              </div>
            </div>
            <div class="mt-2 flex gap-[2px] text-[12px] text-ink-3" aria-hidden="true">
              <span v-for="(p, i) in series" :key="p.date" class="relative h-4 min-w-0 flex-1">
                <span v-if="labelled(i)" class="absolute top-0 whitespace-nowrap" :class="i === series.length - 1 ? 'right-0' : i === 0 ? 'left-0' : 'left-1/2 -translate-x-1/2'">{{ label(p) }}</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- Vier Ranglisten in zwei Spalten, die unabhängig voneinander wachsen (keine Lücke neben einer langen Liste).
           Schmal: eine Spalte in der Reihenfolge Seiten, Herkunft, Geräte, Ereignisse. -->
      <div class="mt-3 grid items-start gap-3 grid-cols-1 @3xl:grid-cols-2">
        <div class="contents @3xl:flex @3xl:flex-col @3xl:gap-3">
          <section class="card overflow-hidden">
            <div class="flex flex-wrap items-center gap-3 px-5 pt-4 pb-3">
              <h2 class="flex-1 text-[15.5px] whitespace-nowrap">Seiten</h2>
              <div class="seg seg-sm" role="group" aria-label="Welche Seiten">
                <button type="button" class="seg-item" :aria-pressed="pagesTab === 'pages'" @click="pagesTab = 'pages'">Meistbesucht</button>
                <button type="button" class="seg-item" title="Mit welcher Seite Besuche begonnen haben" :aria-pressed="pagesTab === 'entries'" @click="pagesTab = 'entries'">Einstieg</button>
              </div>
            </div>
            <StatList :rows="pagesList" unit="Besucher" empty="In diesem Zeitraum wurde nichts aufgerufen." />
          </section>

          <section class="card order-last overflow-hidden @3xl:order-none">
            <div class="flex items-center gap-3 px-5 pt-4 pb-3">
              <h2 class="flex-1 text-[15.5px] whitespace-nowrap">Ereignisse</h2>
              <!-- hält die Überschrift auf der Höhe der Nachbarn mit Umschalter -->
              <span class="h-9" aria-hidden="true" />
            </div>
            <StatList :rows="eventsList" unit="Anzahl" empty="Noch nichts gezählt. Heruntergeladene Dateien und Klicks auf Links zu anderen Websites erscheinen hier von selbst – eigene Ereignisse wie „Formular abgeschickt“ lassen sich ergänzen (siehe „Einbinden“)." />
          </section>

        </div>
        <div class="contents @3xl:flex @3xl:flex-col @3xl:gap-3">
          <section class="card overflow-hidden">
            <div class="flex flex-wrap items-center gap-3 px-5 pt-4 pb-3">
              <h2 class="flex-1 text-[15.5px] whitespace-nowrap">Herkunft</h2>
              <div class="seg seg-sm" role="group" aria-label="Welche Herkunft">
                <button type="button" class="seg-item" :aria-pressed="sourcesTab === 'sites'" @click="sourcesTab = 'sites'">Websites</button>
                <button type="button" class="seg-item" title="Links mit einem Kampagnen-Namen, z. B. aus dem Newsletter (utm_campaign)" :aria-pressed="sourcesTab === 'campaigns'" @click="sourcesTab = 'campaigns'">Kampagnen</button>
              </div>
            </div>
            <StatList
              :rows="sourcesList"
              unit="Besucher"
              :empty="sourcesTab === 'campaigns' ? 'Noch niemand kam über einen Kampagnen-Link. Dafür hängt man an einen Link z. B. „?utm_campaign=Newsletter“ an.' : 'In diesem Zeitraum kam niemand.'"
            />
          </section>

          <section class="card overflow-hidden">
            <div class="flex flex-wrap items-center gap-3 px-5 pt-4 pb-3">
              <h2 class="flex-1 text-[15.5px] whitespace-nowrap">Geräte</h2>
              <div class="seg seg-sm" role="group" aria-label="Welche Angabe">
                <button type="button" class="seg-item" :aria-pressed="devicesTab === 'devices'" @click="devicesTab = 'devices'">Gerät</button>
                <button type="button" class="seg-item" :aria-pressed="devicesTab === 'browsers'" @click="devicesTab = 'browsers'">Browser</button>
                <button type="button" class="seg-item" :aria-pressed="devicesTab === 'systems'" @click="devicesTab = 'systems'">System</button>
                <button type="button" class="seg-item" :aria-pressed="devicesTab === 'languages'" @click="devicesTab = 'languages'">Sprache</button>
              </div>
            </div>
            <StatList :rows="devicesList" unit="Besucher" empty="Dazu gibt es in diesem Zeitraum noch keine Zahlen." />
          </section>

        </div>
      </div>
      <p class="mt-4 text-[13px] text-ink-3">Besucher werden je Tag gezählt: Wer an zwei Tagen kommt, zählt zweimal. Suchmaschinen und die Vorschau im Backend zählen nicht mit.</p>
    </template>

    <Modal :open="setupOpen" title="Statistiken einbinden" subtitle="Diese Zeile gehört in den Kopf der Website. Danach meldet sie jeden Seitenaufruf – auch Seitenwechsel ohne Neuladen." :width="640" @close="setupOpen = false">
      <div class="flex items-start gap-2 max-sm:flex-col">
        <pre class="min-w-0 flex-1 max-sm:w-full rounded-[10px] bg-sunk px-3.5 py-3 font-mono text-[13px] break-all whitespace-pre-wrap text-ink">{{ snippet }}</pre>
        <button class="btn" @click="copy(snippet)"><PhCopy :size="15" /> Kopieren</button>
      </div>
      <ul class="mt-4 flex list-disc flex-col gap-1.5 pl-5 text-[14px] text-ink-2">
        <li>Es werden keine Cookies gesetzt und nichts im Browser gespeichert.</li>
        <li>Gespeichert werden nur Summen je Tag. Wer da war, vergisst Elysium CMS am nächsten Tag.</li>
        <li>Heruntergeladene Dateien und Klicks auf Links zu anderen Websites zählt das Skript von selbst als Ereignis.</li>
      </ul>
      <h3 class="mt-5 text-[14.5px]">Eigene Ereignisse zählen</h3>
      <p class="mt-1 text-[14px] text-ink-2">Ein Knopf oder Link bekommt einen Namen – jeder Klick darauf erscheint unter „Ereignisse“:</p>
      <div class="mt-2 flex items-start gap-2 max-sm:flex-col">
        <pre class="min-w-0 flex-1 max-sm:w-full rounded-[10px] bg-sunk px-3.5 py-3 font-mono text-[13px] break-all whitespace-pre-wrap text-ink">{{ eventSnippet }}</pre>
        <button class="btn" @click="copy(eventSnippet)"><PhCopy :size="15" /> Kopieren</button>
      </div>
      <template #footer>
        <RouterLink to="/docs" class="mr-auto text-[14px] text-ink-3 hover:text-ink">Zur Dokumentation</RouterLink>
        <button class="btn btn-primary" @click="setupOpen = false">Fertig</button>
      </template>
    </Modal>
  </ViewFrame>
</template>
