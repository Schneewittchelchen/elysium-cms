<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhCheckCircle, PhInfo, PhPuzzlePiece, PhSparkle, PhWarning } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import SectionTabs from '../components/SectionTabs.vue';
import Modal from '../components/Modal.vue';
import FieldForm from '../components/fields/FieldForm.vue';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { loadTypes } from '../lib/stores';
import { confirmDialog, toast } from '../lib/ui';
import type { FieldDef } from '../lib/types';

/**
 * Eigener Bereich einer Extension. Die Extension beschreibt die Ansicht als Bausteine (Kennzahlen, Text, Tabelle,
 * Formular, Knöpfe) – dargestellt wird sie hier im Design des Backends. Alternativ bettet sie eine eigene Seite ein.
 */
interface ActionRef {
  action: string;
  label: string;
  primary?: boolean;
  danger?: boolean;
  confirm?: string;
  /** Kennung, die der Knopf mitschickt */
  row?: string;
}
/** Knopf, der in einen anderen Bereich des Backends führt */
interface LinkRef {
  to: string;
  label: string;
  primary?: boolean;
}
/** Zeile einer Tabelle – mit `_details` lässt sie sich öffnen */
type TableRow = { id: string | number; _details?: { label: string; value: string }[] } & Record<string, unknown>;
/** Lange Listen seitenweise: gezeigte Seite und Zahl der Seiten */
type Paging = { page: number; pages: number };
type TableBlock = { type: 'table'; title?: string; columns: { key: string; label: string }[]; rows: TableRow[]; details?: { title: string; openAction?: string }; rowActions?: ActionRef[]; empty?: string; paging?: Paging };
type Block =
  | { type: 'stats'; items: { label: string; value: string | number; hint?: string }[] }
  | { type: 'text'; text: string; tone?: 'info' | 'success' | 'warning' }
  | TableBlock
  | { type: 'form'; title?: string; action: string; submitLabel?: string; fields: FieldDef[]; values?: Record<string, unknown> }
  | { type: 'actions'; items: (ActionRef | LinkRef)[] };
interface Tab {
  key: string;
  label: string;
  blocks: Block[];
  badge?: number;
}
interface ModuleResponse {
  extension: string;
  key: string;
  label: string;
  /** KI-Funktion – Eingabe und Knopf tragen den KI-Farbverlauf */
  ai?: boolean;
  page?: string;
  view?: { title?: string; description?: string; blocks: Block[]; tabs?: Tab[]; tab?: string; refresh?: number };
}

const route = useRoute();
const router = useRouter();
// kodiert: Ein präparierter Link mit „..%2F“ in der Adresse darf nicht zu einem anderen API-Pfad führen
const base = computed(() => `/api/admin/modules/${encodeURIComponent(route.params.ext as string)}/${encodeURIComponent(route.params.key as string)}`);
/** Seite einer langen Liste (?page=…, ohne Angabe die erste) – die Ansicht kommt dann mit dieser Seite */
const listPage = computed(() => {
  const n = Number(route.query.page);
  return Number.isInteger(n) && n > 1 ? n : 1;
});
const viewUrl = computed(() => (listPage.value > 1 ? `${base.value}?page=${listPage.value}` : base.value));

const data = ref<ModuleResponse | null>(null);
const loading = ref(true);
const failed = ref<string | null>(null);
const busy = ref<string | null>(null);
/** Eingaben und Fehler je Formular (Schlüssel = Aktion) */
const forms = reactive<Record<string, Record<string, unknown>>>({});
const formErrors = reactive<Record<string, Record<string, string>>>({});
/**
 * Geöffnete Zeile: Die Tabelle zeigt nur das Nötigste, die Einzelheiten stehen in einem Fenster. Festgehalten wird
 * ein Abbild der Zeile – so bleibt das Fenster stehen, auch wenn die Ansicht dahinter neu lädt.
 */
const opened = ref<{ title: string; subtitle: string; row: TableRow; actions: ActionRef[] } | null>(null);

/** Reiter: der aus der Adresse (?tab=…), sonst der Standard der Extension, sonst der erste */
const tabs = computed(() => data.value?.view?.tabs ?? []);
const activeTab = computed(() => {
  const wanted = typeof route.query.tab === 'string' ? route.query.tab : null;
  return tabs.value.find((t) => t.key === wanted) ?? tabs.value.find((t) => t.key === data.value?.view?.tab) ?? tabs.value[0] ?? null;
});
const tabLinks = computed(() => tabs.value.map((t) => ({ to: `${route.path}?tab=${encodeURIComponent(t.key)}`, label: t.label, count: t.badge })));
/** Was gerade zu sehen ist: die Bausteine der Ansicht, darunter die des gewählten Reiters */
const blocks = computed<Block[]>(() => [...(data.value?.view?.blocks ?? []), ...(activeTab.value?.blocks ?? [])]);

/** Verlassen: Späte Antworten gehen die nächste Seite nichts an */
let alive = true;
onBeforeUnmount(() => (alive = false));

function apply(view: ModuleResponse['view']) {
  if (!alive || !data.value) return;
  data.value.view = view;
  // Formulare behalten Getipptes; neue bekommen die Startwerte der Extension
  for (const b of [...(view?.blocks ?? []), ...(view?.tabs ?? []).flatMap((t) => t.blocks)]) if (b.type === 'form' && !forms[b.action]) forms[b.action] = { ...(b.values ?? {}) };
  // Den Reiter in der Adresse festhalten: Nach einer Aktion (oder beim Neuladen) bleibt man, wo man war – auch wenn
  // die Extension inzwischen einen anderen Standard vorschlägt
  if (activeTab.value && route.query.tab !== activeTab.value.key) void router.replace({ query: { ...route.query, tab: activeTab.value.key } });
  scheduleRefresh(view?.refresh);
}

// Ansichten, die sich selbst aktualisieren (z. B. während im Hintergrund etwas läuft): still nachladen,
// ohne Ladeanzeige und ohne Getipptes zu verlieren
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleRefresh(seconds?: number) {
  clearTimeout(refreshTimer);
  if (!seconds) return;
  const url = viewUrl.value;
  refreshTimer = setTimeout(async () => {
    if (url !== viewUrl.value || !data.value) return;
    if (busy.value) return scheduleRefresh(seconds); // eine Aktion läuft – ihr Ergebnis bringt die neue Ansicht mit
    try {
      const res = await http.get<ModuleResponse>(url);
      if (url === viewUrl.value && data.value && !busy.value) apply(res.view);
    } catch {
      scheduleRefresh(seconds); // kurzer Aussetzer (z. B. Server startet neu) – später erneut versuchen
    }
  }, Math.min(Math.max(seconds, 2), 60) * 1000);
}
onBeforeUnmount(() => clearTimeout(refreshTimer));

async function load() {
  clearTimeout(refreshTimer);
  loading.value = true;
  failed.value = null;
  data.value = null;
  for (const k of Object.keys(forms)) delete forms[k];
  opened.value = null;
  try {
    await loadTypes(); // Formulare können Felder wie „Datensatz“ oder verschachtelte Elemente enthalten
    const res = await http.get<ModuleResponse>(viewUrl.value);
    data.value = res;
    apply(res.view);
  } catch (err) {
    failed.value = errorMessage(err);
  } finally {
    loading.value = false;
  }
}
watch(base, load, { immediate: true });

/** Andere Seite der Liste: nur die Ansicht nachladen (beim Wechsel des Bereichs lädt `load` ohnehin alles) */
watch(listPage, async () => {
  if (loading.value || !data.value) return;
  const url = viewUrl.value;
  try {
    const res = await http.get<ModuleResponse>(url);
    if (url === viewUrl.value && data.value) apply(res.view);
  } catch (err) {
    toast.error(errorMessage(err));
  }
});
const goToPage = (page: number) => router.replace({ query: { ...route.query, page: page > 1 ? String(page) : undefined } });

function openRow(block: TableBlock, row: TableRow) {
  if (!row._details?.length) return;
  const first = block.columns[0];
  opened.value = { title: block.details?.title || block.title || data.value?.label || '', subtitle: first ? cell(row[first.key]) : '', row, actions: block.rowActions ?? [] };
  // z. B. „als gelesen merken“ – still, ohne Meldung
  if (block.details?.openAction) void run({ action: block.details.openAction, label: '' }, { row: row.id, quiet: true });
}
/** Knopf im Fenster: Aktion ausführen, danach ist das Fenster zu (die Zeile kann sich geändert haben oder fort sein) */
async function runOpened(a: ActionRef) {
  const row = opened.value?.row.id;
  if (row === undefined) return;
  if (await run(a, { row })) opened.value = null;
}

async function run(
  ref: ActionRef | { action: string; confirm?: string; label: string; danger?: boolean },
  opts: { row?: string | number; form?: Extract<Block, { type: 'form' }>; quiet?: boolean } = {},
): Promise<boolean> {
  if (ref.confirm) {
    const ok = await confirmDialog({ title: ref.label, message: ref.confirm, confirmLabel: ref.label, danger: ref.danger });
    if (!ok) return false;
  }
  const id = `${ref.action}:${opts.row ?? ''}`;
  if (!opts.quiet) busy.value = id;
  if (opts.form) formErrors[ref.action] = {};
  try {
    const res = await http.post<{ message: string | null; view: ModuleResponse['view'] }>(`${base.value}/actions/${encodeURIComponent(ref.action)}`, {
      ...(opts.form ? { values: forms[ref.action] ?? {} } : {}),
      ...(opts.row !== undefined ? { row: opts.row } : {}),
      // Die Ansicht danach zeigt dieselbe Seite der Liste
      ...(listPage.value > 1 ? { page: listPage.value } : {}),
    });
    if (opts.form) forms[ref.action] = { ...(opts.form.values ?? {}) }; // nach Erfolg leeren
    apply(res.view);
    if (res.message && !opts.quiet) toast.success(res.message);
    return true;
  } catch (err) {
    if (opts.form) formErrors[ref.action] = fieldErrors(err);
    if (!opts.quiet) toast.error(errorMessage(err));
    return false;
  } finally {
    if (!opts.quiet) busy.value = null;
  }
}

const cell = (v: unknown) => (v === null || v === undefined || v === '' ? '–' : typeof v === 'boolean' ? (v ? 'Ja' : 'Nein') : String(v));
</script>

<template>
  <!-- Eigene Seite der Extension: füllt den ganzen Arbeitsbereich -->
  <iframe
    v-if="data?.page"
    :key="data.page"
    :src="data.page"
    :title="data.label"
    class="block size-full border-0"
    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
  />

  <ViewFrame v-else>
    <div v-if="loading" class="flex flex-col gap-3">
      <div class="h-9 w-72 animate-pulse rounded-sm bg-sunk" />
      <div class="mt-6 h-40 animate-pulse rounded-md bg-sunk" />
    </div>

    <EmptyState v-else-if="failed" :icon="PhPuzzlePiece" title="Dieser Bereich lässt sich nicht öffnen" :text="failed">
      <button class="btn" @click="load">Erneut versuchen</button>
    </EmptyState>

    <template v-else-if="data?.view">
      <SectionTabs v-if="tabLinks.length" :tabs="tabLinks" />
      <PageHeader :title="data.view.title || data.label" :description="data.view.description" />

      <div class="flex flex-col gap-6">
        <template v-for="(block, i) in blocks" :key="`${activeTab?.key ?? ''}:${i}`">
          <!-- Kennzahlen -->
          <dl v-if="block.type === 'stats'" class="grid gap-3 grid-cols-1 @md:grid-cols-2 @4xl:grid-cols-4">
            <div v-for="s in block.items" :key="s.label" class="card px-5 py-4">
              <dt class="text-[13.5px] text-ink-3">{{ s.label }}</dt>
              <dd class="mt-1 text-[26px] leading-tight font-semibold tracking-[-0.02em] tabular-nums wrap-anywhere">{{ s.value }}</dd>
              <dd v-if="s.hint" class="mt-1 text-[13px] text-ink-3">{{ s.hint }}</dd>
            </div>
          </dl>

          <!-- Hinweistext -->
          <p
            v-else-if="block.type === 'text'"
            class="flex gap-2.5 rounded-[12px] px-4 py-3.5 text-[14.5px] leading-relaxed whitespace-pre-line"
            :class="[data.ai && data.view.refresh && i === 0 && 'ai-working', { 'bg-sunk text-ink-2': !block.tone || block.tone === 'info', 'bg-published/[0.08] text-ink': block.tone === 'success', 'bg-draft-soft text-ink': block.tone === 'warning' }]"
          >
            <PhCheckCircle v-if="block.tone === 'success'" :size="18" class="mt-0.5 shrink-0 text-published" />
            <PhWarning v-else-if="block.tone === 'warning'" :size="18" class="mt-0.5 shrink-0 text-draft" />
            <PhSparkle v-else-if="data.ai && data.view.refresh && i === 0" :size="18" weight="fill" class="ai-icon mt-0.5 shrink-0" />
            <PhInfo v-else :size="18" class="mt-0.5 shrink-0 text-ink-3" />
            <span>{{ block.text }}</span>
          </p>

          <!-- Tabelle -->
          <section v-else-if="block.type === 'table'" class="card overflow-hidden">
            <h2 v-if="block.title" class="border-b border-line px-5 py-3.5 text-[16px]">{{ block.title }}</h2>
            <p v-if="block.rows.length === 0" class="px-5 py-8 text-center text-[14.5px] text-ink-3">{{ block.empty || 'Noch nichts vorhanden.' }}</p>
            <div v-else class="overflow-x-auto">
              <table class="table-stack w-full text-left text-[14.5px]">
                <thead>
                  <tr class="border-b border-line bg-surface-2 text-[13px] text-ink-3">
                    <th v-for="c in block.columns" :key="c.key" class="px-5 py-2.5 font-medium whitespace-nowrap">{{ c.label }}</th>
                    <th v-if="block.rowActions?.length" class="w-px px-5 py-2.5"><span class="sr-only">Aktionen</span></th>
                  </tr>
                </thead>
                <tbody>
                  <!-- Zeilen mit Einzelheiten lassen sich anklicken (die erste Spalte ist dafür auch ein Knopf für die Tastatur) -->
                  <tr
                    v-for="row in block.rows"
                    :key="row.id"
                    class="border-b border-line last:border-0"
                    :class="{ 'cursor-pointer transition-colors hover:bg-surface-2': !!row._details?.length }"
                    @click="openRow(block, row)"
                  >
                    <td v-for="(c, ci) in block.columns" :key="c.key" class="sm:max-w-[260px] sm:truncate sm:px-5 sm:py-3 @5xl:max-w-[420px]" :title="cell(row[c.key])">
                      <!-- „_to“ macht die erste Spalte zum Link in einen anderen Bereich des Backends -->
                      <RouterLink v-if="ci === 0 && typeof row._to === 'string' && row._to.startsWith('/')" :to="row._to" class="font-medium" @click.stop>{{ cell(row[c.key]) }}</RouterLink>
                      <button v-else-if="ci === 0 && row._details?.length" type="button" class="cursor-pointer font-medium text-brand hover:underline hover:underline-offset-3" @click.stop="openRow(block, row)">{{ cell(row[c.key]) }}</button>
                      <template v-else><span v-if="cell(row[c.key])" class="cell-label">{{ c.label }}</span>{{ cell(row[c.key]) }}</template>
                    </td>
                    <td v-if="block.rowActions?.length" class="whitespace-nowrap sm:sticky sm:right-0 sm:bg-surface sm:px-3 sm:py-2" @click.stop>
                      <div class="flex justify-end gap-1.5">
                        <button
                          v-for="a in block.rowActions"
                          :key="a.action"
                          type="button"
                          class="btn btn-sm"
                          :class="a.danger ? 'btn-ghost text-danger hover:bg-danger-soft' : 'btn-ghost'"
                          :disabled="busy === `${a.action}:${row.id}`"
                          @click="run(a, { row: row.id })"
                        >
                          {{ a.label }}
                        </button>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <!-- Lange Listen: seitenweise, Knöpfe immer sichtbar (am Anfang bzw. Ende ausgegraut) -->
            <div v-if="block.paging && block.paging.pages > 1" class="flex items-center justify-between gap-3 border-t border-line px-5 py-2.5 text-[13.5px] text-ink-3">
              <span class="tabular-nums">{{ `Seite ${block.paging.page} von ${block.paging.pages}` }}</span>
              <div class="flex gap-1.5">
                <button type="button" class="btn btn-sm btn-ghost" :disabled="block.paging.page <= 1" @click="goToPage(block.paging.page - 1)">Zurück</button>
                <button type="button" class="btn btn-sm btn-ghost" :disabled="block.paging.page >= block.paging.pages" @click="goToPage(block.paging.page + 1)">Weiter</button>
              </div>
            </div>
          </section>

          <!-- Formular -->
          <form v-else-if="block.type === 'form'" class="card flex max-w-[720px] flex-col gap-5 p-4 sm:p-6" :class="data.ai && 'ai-form'" @submit.prevent="run({ action: block.action, label: block.submitLabel || 'Speichern' }, { form: block })">
            <h2 v-if="block.title" class="text-[16px]">{{ block.title }}</h2>
            <FieldForm v-model="forms[block.action]!" :fields="block.fields" :errors="formErrors[block.action] ?? {}" />
            <div class="flex justify-end">
              <button class="btn" :class="data.ai ? 'btn-ai' : 'btn-primary'" :disabled="busy === `${block.action}:`">
                <PhSparkle v-if="data.ai" :size="15" weight="fill" class="ai-icon" /> {{ busy === `${block.action}:` ? 'Bitte warten …' : block.submitLabel || 'Speichern' }}
              </button>
            </div>
          </form>

          <!-- Knöpfe -->
          <div v-else-if="block.type === 'actions'" class="flex flex-wrap gap-2">
            <template v-for="a in block.items" :key="'to' in a ? `to:${a.to}` : a.action">
              <!-- Knopf, der in einen anderen Bereich des Backends führt (z. B. „Neu anlegen“) -->
              <RouterLink v-if="'to' in a" :to="a.to" class="btn hover:no-underline" :class="a.primary && 'btn-primary'">{{ a.label }}</RouterLink>
              <button
                v-else
                type="button"
                class="btn"
                :class="[a.primary && 'btn-primary', a.danger && 'btn-danger']"
                :disabled="busy === `${a.action}:${a.row ?? ''}`"
                @click="run(a, { row: a.row })"
              >
                {{ a.label }}
              </button>
            </template>
          </div>
        </template>

        <p v-if="blocks.length === 0" class="text-[14.5px] text-ink-3">Diese Extension zeigt hier noch nichts an.</p>
      </div>

      <!-- Einzelheiten einer Tabellenzeile -->
      <Modal :open="!!opened" :title="opened?.title ?? ''" :subtitle="opened?.subtitle" :width="640" @close="opened = null">
        <dl v-if="opened" class="flex flex-col gap-4">
          <div v-for="(d, di) in opened.row._details" :key="di">
            <dt class="text-[13.5px] text-ink-3">{{ d.label }}</dt>
            <dd class="mt-0.5 text-[15px] leading-relaxed wrap-anywhere whitespace-pre-line">{{ d.value || '–' }}</dd>
          </div>
        </dl>
        <template v-if="opened?.actions.length" #footer>
          <button
            v-for="a in opened.actions"
            :key="a.action"
            type="button"
            class="btn"
            :class="a.danger && 'btn-ghost text-danger hover:bg-danger-soft'"
            :disabled="busy === `${a.action}:${opened.row.id}`"
            @click="runOpened(a)"
          >
            {{ a.label }}
          </button>
        </template>
      </Modal>
    </template>
  </ViewFrame>
</template>
