<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhArrowLeft, PhCursorText, PhEyeSlash, PhNotePencil, PhPlus, PhRocketLaunch, PhSidebarSimple, PhSliders, PhSparkle, PhWarning, PhX } from '@phosphor-icons/vue';
import ElementsPanel, { type ElementDraft } from '../components/editor/ElementsPanel.vue';
import PreviewPane, { type Anchor, type Hit, type StructureAction } from '../components/editor/PreviewPane.vue';
import PublishControls from '../components/editor/PublishControls.vue';
import CollabBar from '../components/editor/CollabBar.vue';
import FieldForm from '../components/fields/FieldForm.vue';
import ElementSettingsPanel from '../components/editor/ElementSettingsPanel.vue';
import LanguageMenu, { type LanguageState } from '../components/LanguageMenu.vue';
import { guardLeave } from '../lib/leave';
import { autoTranslate, canAutoTranslate, rememberLanguage, rememberedLanguage } from '../lib/translate';
import { visualTreeHidden } from '../lib/visual';
import { compact } from '../lib/viewport';
import { errorMessage, http } from '../lib/api';
import { EDITOR_RELOAD, editorActionBusy, editorActions, loadEditorActions, loadPages, loadTypes, markPageChanged, patchPageInStore, syncPageWithTree } from '../lib/stores';
import { can, session } from '../lib/session';
import { confirmDialog, storage, toast } from '../lib/ui';
import { registerUnsaved } from '../lib/unsaved';
import { containerOf, linkFieldFor, mediaFieldFor, partAt, withPart, type Path } from '../lib/fieldPaths';
import type { Element, FieldDef, Page, PageDetail, PageTranslation } from '../lib/types';

/**
 * Visueller Editor: das Frontend füllt die Fläche – gearbeitet wird direkt darin. Texte tippt man im Bild, alles andere
 * (Links, Bilder, Auswahlen, Listen, Einstellungen) steht in einem kleinen Fenster gleich neben dem angeklickten Element.
 * Eine Seitenleiste gibt es hier bewusst nicht; die Liste aller Elemente ist die Seitenansicht.
 */
const route = useRoute();
const router = useRouter();
const id = computed(() => Number(route.params.id));

const page = ref<PageDetail | null>(null);
const elements = ref<Element[]>([]);
const loading = ref(true);
const drafts = ref<ElementDraft[]>([]);
const dirtyCount = ref(0);

// ---------------------------------------------------------------- Sprachen
const defaultLang = computed(() => session.languages[0]?.code ?? 'de');
// Beginnt in der Sprache, in der zuletzt bearbeitet wurde
const lang = ref(rememberedLanguage(defaultLang.value));
const translating = computed(() => lang.value !== defaultLang.value);
const langName = computed(() => session.languages.find((l) => l.code === lang.value)?.name ?? lang.value);
const translation = ref<PageTranslation | null>(null);
const translationPath = ref<string | null>(null);
const elementTranslations = ref<Record<number, Record<string, unknown>>>({});
/** Elemente, deren Original nach dem Übersetzen geändert wurde */
const outdatedIds = ref<number[]>([]);
const langOutdated = (code: string) => (page.value?.translations.find((t) => t.lang === code)?.outdated ?? 0) > 0;

async function loadTranslation() {
  if (!translating.value || !page.value) return;
  const res = await http.get<{ translation: PageTranslation | null; path: string | null; elements: Record<number, Record<string, unknown>>; outdated?: number[] }>(
    `/api/admin/pages/${page.value.id}/translations/${lang.value}`,
  );
  translation.value = res.translation;
  translationPath.value = res.path;
  elementTranslations.value = res.elements;
  outdatedIds.value = res.outdated ?? [];
}

async function switchLang(code: string) {
  if (code === lang.value) return;
  if (dirtyCount.value && !(await confirmDialog({ title: 'Ungespeicherte Änderungen', message: 'Beim Sprachwechsel gehen ungespeicherte Änderungen verloren.', confirmLabel: 'Wechseln', danger: true }))) return;
  translation.value = null;
  translationPath.value = null;
  elementTranslations.value = {};
  outdatedIds.value = [];
  lang.value = code;
  rememberLanguage(code);
  drafts.value = [];
  dirtyCount.value = 0;
  try {
    await loadTranslation();
  } catch (e) {
    return void toast.error(errorMessage(e));
  }
}

const langState = (code: string): LanguageState => {
  if (code === defaultLang.value) return 'default';
  return page.value?.translations.find((x) => x.lang === code)?.status ?? 'missing';
};

// ---------------------------------------------------------------- Mit KI übersetzen
const aiFor = (code: string) => code !== defaultLang.value && page.value?.kind === 'page' && can('pages.edit') && canAutoTranslate(code);
const hasTranslation = computed(() => !!translation.value || Object.keys(elementTranslations.value).length > 0);
const aiTranslating = ref(false);

async function translateWithAi() {
  if (!page.value || !translating.value || aiTranslating.value || editorActionBusy.value) return;
  if (dirtyCount.value) return void toast.error('Bitte erst speichern – übersetzt wird der gespeicherte Stand.');
  if (hasTranslation.value) {
    const ok = await confirmDialog({ title: 'Neu übersetzen?', message: `Die KI übersetzt die Seite neu aus dem Original. Was bisher in ${langName.value} steht, wird ersetzt.`, confirmLabel: 'Neu übersetzen' });
    if (!ok) return;
  }
  aiTranslating.value = true;
  try {
    const message = await autoTranslate(page.value.id, lang.value);
    await onDiscarded();
    void loadPages().catch(() => undefined);
    toast.success(message);
  } catch (e) {
    toast.error(errorMessage(e));
  } finally {
    aiTranslating.value = false;
  }
}

// Im Baum verschoben/umbenannt → Pfad hier sofort nachziehen (die Vorschau lädt dann die neue Adresse)
syncPageWithTree(page, () => void loadTranslation().catch(() => {}));

// ---------------------------------------------------------------- Laden
onMounted(async () => {
  try {
    const [detail] = await Promise.all([http.get<PageDetail>(`/api/admin/pages/${id.value}`), loadTypes()]);
    page.value = detail;
    elements.value = detail.elements;
    if (translating.value) await loadTranslation();
    if (detail.kind !== 'page') {
      toast.error('Ordner und Links haben keine Vorschau.');
      router.replace(`/pages/${detail.id}`);
    }
  } catch (err) {
    toast.error(errorMessage(err));
    router.replace('/visual');
  } finally {
    loading.value = false;
  }
});

// Ungespeichertes zählt auch für die Warnung beim Schließen des Tabs und bei abgelaufener Anmeldung
onBeforeUnmount(registerUnsaved(() => dirtyCount.value > 0));
guardLeave(async () =>
  dirtyCount.value === 0
    ? true
    : confirmDialog({ title: 'Ungespeicherte Änderungen', message: `${dirtyCount.value} Element(e) sind nicht gespeichert. Trotzdem verlassen?`, confirmLabel: 'Verlassen', danger: true }),
);

const displayTitle = computed(() => (translating.value ? (translation.value?.title ?? page.value?.title) : page.value?.title) ?? '');
const displayPath = computed(() => (translating.value ? (translationPath.value ?? `/${lang.value}${page.value?.path ?? ''}`) : (page.value?.path ?? '/')));

/**
 * Klick in der Vorschau → kleines Fenster gleich daneben, mit genau dem, was angeklickt wurde:
 * Button → nur sein Link (der Text wird direkt im Button getippt), Bild → nur dieses Bild.
 * Lässt sich das Feld nicht zuordnen (oder wurde das Element an sich angeklickt), kommen die übrigen Felder.
 */
async function onSelect(elementId: number, anchor: Anchor | null, hit: Hit) {
  const api = elementsPanel.value?.quick(elementId);
  // Globaler Block: Sein Inhalt wird zentral gepflegt – das Fenster sagt das und führt dorthin
  if (api?.blockId()) return openQuick(elementId, anchor);
  if (hit.kind === 'ai') return openAi(elementId, anchor);
  if (!api) return;
  if (hit.kind === 'link') {
    const part = containerOf(api.fields(), api.getDraft(), hit.field);
    // Ohne eigenes Textfeld am Link zeigt der Pfad nur auf die Umgebung – dann zählt die Nähe, nicht der Name
    const field = linkFieldFor(hit.exact ? part : { ...part, key: null }, hit.key);
    if (field) return openQuick(elementId, anchor, { only: { path: part.path, field: field.key } });
  }
  if (hit.kind === 'image') {
    const spot = await mediaFieldFor(api.fields(), api.getDraft(), containerOf(api.fields(), api.getDraft(), hit.field), hit.src);
    if (spot) return openQuick(elementId, anchor, { only: { path: spot.path, field: spot.field.key } });
  }
  // Wer gerade im Button tippt und dessen Link nicht zuordenbar ist, soll nicht vom großen Fenster überrascht werden
  if (hit.kind === 'link' && hit.exact) return;
  openQuick(elementId, anchor);
}

// ---------------------------------------------------------------- Inline-Bearbeitung
const elementsPanel = ref<InstanceType<typeof ElementsPanel> | null>(null);
const preview = ref<InstanceType<typeof PreviewPane> | null>(null);

/** Text wurde direkt im Frontend getippt → als Entwurf ins Element übernehmen, ohne Popup */
let warnedField = '';
function onInlineEdit(elementId: number, field: string, value: string) {
  if (!hintSeen.value) dismissHint();
  if (elementsPanel.value?.applyEdit(elementId, field, value)) return;
  // Nicht inline bearbeitbar (falscher Pfad, Feldtyp, keine Rechte) → einmal Hinweis, kein Popup
  const key = `${elementId}:${field}`;
  if (warnedField === key) return;
  warnedField = key;
  if (elementsPanel.value?.quick(elementId)?.blockId()) return toast.error('Dieser Text gehört zu einem globalen Block – er wird unter „Vorlagen“ gepflegt, nicht auf der einzelnen Seite.');
  toast.error(`„${field}“ lässt sich hier nicht direkt bearbeiten – Klick neben den Text öffnet das Element.`);
}

// Bedienhinweis nur, bis man ihn einmal gesehen/genutzt hat
const hintStore = storage<boolean>('visual-hint-seen', false);
const hintSeen = ref(hintStore.get());
function dismissHint() {
  hintSeen.value = true;
  hintStore.set(true);
}

const busy = ref(false);
const canPublish = computed(() => can('pages.publish'));

/** Gespeicherter Inhalt → bei Live-Seiten „Änderungen nicht live“ */
function onContentChanged() {
  if (!page.value) return;
  page.value.updatedAt = new Date().toISOString();
  page.value.contentChanged = page.value.liveVersionId != null;
  markPageChanged(page.value.id);
  // Angelegt, verschoben, gelöscht: Die Vorschau zeigt den neuen Aufbau sofort
  requestAnimationFrame(() => preview.value?.refresh());
}

// ---------------------------------------------------------------- Aufbau direkt in der Vorschau
/** Anlegen, Verschieben, Löschen: nur mit Bearbeitungsrecht und in der Standardsprache */
const structural = computed(() => can('pages.edit') && !translating.value);
function onStructure(e: StructureAction) {
  const at = (elementId?: number) => (elementId == null ? -1 : elements.value.findIndex((x) => x.id === elementId));
  if (e.action === 'insert') {
    const after = at(e.afterId);
    const before = at(e.beforeId);
    elementsPanel.value?.insertAt(after >= 0 ? after + 1 : before >= 0 ? before : elements.value.length);
  } else {
    elementsPanel.value?.act(e.id, e.action);
  }
}
// ---------------------------------------------------------------- Kleines Fenster am Element: Link, Bild & Co.
/**
 * Was sich nicht im Bild tippen lässt, pflegt man hier – direkt neben dem Element, ohne das große Panel:
 * Links, Bilder, Auswahlen, Schalter … und Texte, die noch leer sind (leere Texte zeigt ein Frontend meist nicht an,
 * z. B. den Text eines Buttons).
 */
const QUICK_WIDTH = 400;
const quick = reactive({
  open: false,
  id: 0,
  keys: [] as string[],
  all: false,
  tab: 'fields' as 'fields' | 'settings',
  /** Nur ein einzelnes Feld (der Link des angeklickten Buttons, das angeklickte Bild) – samt Weg dorthin */
  only: null as { path: Path; field: string } | null,
  style: {} as Record<string, string>,
  /** Zählt mit jedem Öffnen hoch – so blendet sich das Fenster auch dann neu ein, wenn es schon offen war */
  seq: 0,
});

/**
 * Eine Regel für alle kleinen Fenster: Sie hängen am Klickpunkt – und nur dort.
 *  - waagerecht: rechts neben dem Mauszeiger; reicht der Platz nicht, links davon
 *  - senkrecht: darunter; ist dort zu wenig Platz (und darüber mehr), darüber – dann wächst das Fenster nach oben
 *  - Höhe: höchstens der Platz bis zum Fensterrand; mehr Inhalt scrollt innen. So wird nie etwas abgeschnitten,
 *    und das Fenster muss nachträglich nicht verschoben werden.
 * Ohne Klick (z. B. nach einem Fehler beim Speichern) mittig oben über der Vorschau.
 */
function spot(where: Anchor | null, width: number): Record<string, string> {
  const W = window.innerWidth;
  const H = window.innerHeight;
  width = Math.min(width, W - 24);
  const gap = 14;
  const edge = 12;
  const x = where ? where.left : W / 2 - width / 2 - gap;
  const y = where ? where.top : 96;
  let left = x + gap;
  if (left + width > W - edge) left = x - gap - width;
  left = Math.round(Math.min(Math.max(edge, left), W - width - edge));
  const below = H - y - gap - edge;
  const above = y - gap - 76; // unter der Kopfleiste des Editors bleiben
  if (below >= 320 || below >= above) return { left: `${left}px`, top: `${Math.round(y + gap)}px`, maxHeight: `${Math.round(Math.max(160, below))}px`, transformOrigin: 'top left' };
  return { left: `${left}px`, bottom: `${Math.round(H - y + gap)}px`, maxHeight: `${Math.round(above)}px`, transformOrigin: 'bottom left' };
}
function settle() {}
const quickApi = computed(() => (quick.open ? (elementsPanel.value?.quick(quick.id) ?? null) : null));
/** Der Teil des Elements, den das Fenster bearbeitet: das Element selbst oder z. B. ein Eintrag eines Wiederholfeldes */
const quickPart = computed(() => {
  const api = quickApi.value;
  if (!api) return null;
  if (!quick.only) return { fields: api.fields().filter((f) => quick.all || quick.keys.includes(f.key)), data: api.getDraft(), path: [] as Path };
  const data = partAt(api.getDraft(), quick.only.path);
  const part = data ? containerOf(api.fields(), api.getDraft(), [...quick.only.path, quick.only.field].join('.')) : null;
  const field = part?.fields.find((f) => f.key === quick.only!.field);
  return data && field ? { fields: [field], data, path: quick.only.path } : null;
});
const quickFields = computed<FieldDef[]>(() => quickPart.value?.fields ?? []);
function setQuick(next: Record<string, unknown>) {
  const api = quickApi.value;
  if (api && quickPart.value) api.setDraft(withPart(api.getDraft(), quickPart.value.path, next));
}
/** Gibt es außer dem Gezeigten noch Felder? (dann lohnt „Alle Felder“) */
const quickHasMore = computed(() => (quickApi.value?.fields().length ?? 0) > quick.keys.length);
function openQuick(elementId: number, where: Anchor | null, opts: { only?: { path: Path; field: string }; all?: boolean } = {}) {
  const api = elementsPanel.value?.quick(elementId);
  if (!api) return;
  const draft = api.getDraft();
  const empty = (v: unknown) => v === null || v === undefined || v === '';
  // Ausgefüllte Texte bearbeitet man im Bild – hier steht der Rest
  quick.keys = api
    .fields()
    .filter((f) => !['text', 'textarea', 'richtext'].includes(f.type) || empty(draft[f.key]))
    .map((f) => f.key);
  quick.only = opts.only ?? null;
  quick.all = !!opts.all;
  quick.tab = 'fields';
  quick.id = elementId;
  quick.style = spot(where, QUICK_WIDTH);
  quick.seq++;
  quick.open = true;
  settle();
  if (!hintSeen.value) dismissHint();
}
// ---------------------------------------------------------------- KI am Element: sagen, was anders werden soll
/** Die KI-Aktion für einzelne Elemente (kommt von der Extension „Seiten-Assistent“; ohne sie gibt es den Knopf nicht) */
const aiAction = computed(() => (structural.value ? (editorActions.value.find((a) => a.target === 'element' && a.ai) ?? null) : null));
const AI_IDEAS = ['Kürzer fassen', 'Verständlicher schreiben', 'Mehr Schwung', 'Rechtschreibung prüfen'];
const ai = reactive({ open: false, id: 0, text: '', busy: false, seq: 0, style: {} as Record<string, string> });
const aiInput = ref<HTMLTextAreaElement>();
function openAi(elementId: number, where: Anchor | null) {
  if (!aiAction.value || ai.busy) return;
  quick.open = false;
  ai.style = spot(where, 380);
  Object.assign(ai, { open: true, id: elementId, text: '', seq: ai.seq + 1 });
  settle();
  requestAnimationFrame(() => aiInput.value?.focus());
}
async function runAi(instruction = ai.text) {
  const action = aiAction.value;
  const text = instruction.trim();
  if (!action || !text || ai.busy || editorActionBusy.value) return;
  ai.busy = true;
  editorActionBusy.value = `${action.extension}/${action.key}`;
  try {
    // Die KI arbeitet mit dem gespeicherten Stand – offene Änderungen deshalb zuerst sichern
    if (dirtyCount.value && !(await saveAll())) return;
    const res = await http.post<{ message: string | null }>(`/api/admin/editor-actions/${action.extension}/${action.key}`, { pageId: id.value, elementId: ai.id, input: text });
    await onDiscarded();
    onContentChanged();
    void loadPages().catch(() => undefined);
    ai.open = false;
    toast.success(res.message ?? 'Die KI hat das Element überarbeitet');
    preview.value?.focusElement(ai.id);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    ai.busy = false;
    editorActionBusy.value = null;
  }
}

/** Aus einem Kommentar zum Element springen: in der Vorschau zeigen */
function showElement(elementId: number) {
  preview.value?.focusElement(elementId);
}

/** Neues Element: in der Vorschau zeigen – und, wenn das Panel zu ist, gleich in den ersten Text springen */
async function onCreated(elementId: number) {
  if (!hintSeen.value) dismissHint();
  await preview.value?.refresh();
  preview.value?.focusElement(elementId, true);
}

function onPublished(updated: Page) {
  if (!page.value) return;
  Object.assign(page.value, { status: updated.status, contentChanged: updated.contentChanged, liveVersionId: updated.liveVersionId, publishedAt: updated.publishedAt });
}

/** Verwerfen auf Live-Stand → Elemente neu laden, Vorschau aktualisieren */
const panelKey = ref(0);
async function onDiscarded(keepTyped = false) {
  const detail = await http.get<PageDetail>(`/api/admin/pages/${id.value}`);
  elements.value = detail.elements;
  if (page.value) page.value.translations = detail.translations;
  await loadTranslation();
  // Nach einer Aktion (z. B. der KI) behalten Karten mit Ungespeichertem es, die übrigen übernehmen den neuen Stand von selbst
  if (!keepTyped || !dirtyCount.value) {
    drafts.value = [];
    dirtyCount.value = 0;
    panelKey.value++;
  }
  requestAnimationFrame(() => preview.value?.refresh());
}

provide(EDITOR_RELOAD, () => onDiscarded(true));
void loadEditorActions();

async function saveAll(): Promise<boolean> {
  const failed = (await elementsPanel.value?.saveAllDetailed()) ?? [];
  // Etwas fehlt oder kollidiert: das betroffene Element mit allen Feldern zeigen – dort steht, was los ist
  if (failed.length) openQuick(failed[0]!, null, { all: true });
  return failed.length === 0;
}

/** Speichern (Arbeitsstand); mit publish=true direkt veröffentlichen */
async function save(publish = false) {
  busy.value = true;
  try {
    if (!(await saveAll())) return;
    if (publish) {
      const updated = await http.post<Page>(`/api/admin/pages/${id.value}/publish`, {});
      onPublished(updated);
      patchPageInStore(updated);
      toast.success('Gespeichert und veröffentlicht – die Änderungen sind live');
    } else {
      toast.success(page.value?.status === 'published' ? 'Gespeichert – noch nicht live' : 'Gespeichert');
    }
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    busy.value = false;
  }
}

function discardAll() {
  elementsPanel.value?.discardAll();
  requestAnimationFrame(() => preview.value?.refresh());
}


// ⌘S / Strg+S speichert alles
/** Klick neben das kleine Fenster schließt es – Dialoge, die aus ihm heraus aufgehen (Bild wählen, Seite verlinken), zählen dazu */
function onPointerDown(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  const inside = !!target?.closest?.('[data-quick-popup], [class*="z-[1"]');
  if (quick.open && !inside) quick.open = false;
  if (ai.open && !ai.busy && !inside) ai.open = false;
}
function onKey(e: KeyboardEvent) {
  // Escape schließt das kleine Fenster – außer es liegt gerade ein Dialog darüber (Bild wählen, Seite verlinken)
  if (e.key === 'Escape' && quick.open && !document.querySelector('[class*="z-[100]"]')) quick.open = false;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (dirtyCount.value && !busy.value) save();
  }
}
onMounted(() => {
  window.addEventListener('keydown', onKey);
  window.addEventListener('mousedown', onPointerDown, true);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('mousedown', onPointerDown, true);
});
</script>

<template>
  <div v-if="loading" class="grid h-full place-items-center text-ink-3">Lädt …</div>

  <div v-else-if="page" class="flex h-full flex-col">
    <!-- Kopf -->
    <header class="@container flex min-h-16 shrink-0 flex-wrap items-center gap-x-2 sm:gap-x-3 gap-y-2 border-b border-line bg-paper px-3 py-2 lg:px-5">
      <RouterLink v-if="compact" to="/visual" class="icon-btn" title="Zurück" aria-label="Zurück"><PhArrowLeft :size="18" /></RouterLink>
      <!-- Seitenbaum aus- und einblenden: ohne Baum bekommt die Website die ganze Breite -->
      <button
        v-else
        type="button"
        data-tour="visual-tree-toggle"
        class="icon-btn -ml-2"
        :aria-pressed="visualTreeHidden"
        :title="visualTreeHidden ? 'Seitenbaum einblenden' : 'Seitenbaum ausblenden – mehr Platz für die Website'"
        @click="visualTreeHidden = !visualTreeHidden"
      >
        <PhSidebarSimple :size="18" />
      </button>
      <div class="min-w-0 max-sm:min-w-[80px] max-sm:flex-1">
        <p class="truncate text-[16px] leading-tight font-semibold tracking-[-0.02em]">{{ displayTitle }}</p>
        <p class="truncate font-mono text-[12px] text-ink-3">{{ displayPath }}</p>
      </div>

      <span class="flex-1 max-sm:hidden" />

      <button
        v-if="translating && aiFor(lang)"
        type="button"
        class="btn"
        :class="aiTranslating && 'ai-working'"
        :disabled="!!editorActionBusy"
        title="Titel, Adresse, SEO-Angaben und alle Elemente von der KI übersetzen lassen"
        @click="translateWithAi"
      >
        <PhSparkle :size="16" weight="fill" class="ai-icon" /> {{ aiTranslating ? 'Übersetzt …' : 'Mit KI übersetzen' }}
      </button>
      <LanguageMenu v-if="session.languages.length > 1" :current="lang" :state="langState" :outdated="langOutdated" :disabled="aiTranslating" button-class="btn" @select="switchLang" />

      <CollabBar :page-id="page.id" :elements="elements" @focus="showElement" />
      <RouterLink :to="`/pages/${page.id}`" data-tour="visual-page" class="btn @max-2xl:px-3 hover:no-underline" title="Eigenschaften, SEO und Formular-Ansicht">
        <PhNotePencil :size="16" /> <span class="@max-2xl:sr-only">Seite</span>
      </RouterLink>

      <PublishControls :page="page" :unsaved="dirtyCount" :translating="translating" @updated="onPublished" @discarded="onDiscarded()" />
    </header>

    <!-- Frontend groß, Bearbeiten im Panel darüber -->
    <div class="relative min-h-0 flex-1" data-tour="visual-preview">
      <PreviewPane
        ref="preview"
        class="h-full"
        :page-id="page.id"
        :path="displayPath"
        :lang="translating ? lang : null"
        :drafts="drafts"
        :selected-id="null"
        :structure="structural"
        :ai="!!aiAction"
        @select="onSelect"
        @pointer="((quick.open = false), ai.busy || (ai.open = false))"
        @edit="onInlineEdit"
        @structure="onStructure"
        @save="dirtyCount && !busy && save()"
      />
      <!-- Kleines Fenster am Angeklickten: ein einzelnes Feld (Link des Buttons, das Bild) oder – über „Felder“ am Element –
           alles Übrige. Ein Klick daneben schließt es; die Vorschau zeigt jede Änderung sofort, gespeichert wird unten. -->
      <section
        v-if="quick.open && quickApi && quickPart"
        :key="`quick-${quick.seq}`"
        data-quick-popup
        class="fixed z-50 flex max-w-[calc(100vw-24px)] animate-pop flex-col overflow-hidden rounded-[16px] border border-line bg-paper shadow-pop"
        :style="{ ...quick.style, width: `${QUICK_WIDTH}px` }"
        role="dialog"
        :aria-label="`${quickApi.typeName()} bearbeiten`"
      >
        <!-- Ein einzelnes Feld braucht keinen Kopf: Es trägt seine Beschriftung selbst – nur das „X“ zum Schließen ist immer da -->
        <button v-if="quick.only" type="button" class="icon-btn icon-btn-sm absolute top-2 right-2 z-10" title="Schließen" @click="quick.open = false"><PhX :size="15" /></button>
        <header v-if="!quick.only" class="flex h-12 shrink-0 items-center gap-2 border-b border-line pr-2 pl-4">
          <p class="min-w-0 flex-1 truncate text-[14.5px] font-semibold">{{ quickApi.typeName() }}</p>
          <span v-if="quickApi.isHidden()" class="badge h-[22px]"><PhEyeSlash :size="12" /> versteckt</span>
          <button
            v-if="!translating"
            class="icon-btn icon-btn-sm"
            :class="quick.tab === 'settings' && 'bg-sunk text-ink'"
            :aria-pressed="quick.tab === 'settings'"
            title="Einstellungen: ausblenden, Zeitraum, Umgebungen, Sprungmarke"
            @click="quick.tab = quick.tab === 'settings' ? 'fields' : 'settings'"
          >
            <PhSliders :size="15" />
          </button>
          <button class="icon-btn icon-btn-sm" title="Schließen" @click="quick.open = false"><PhX :size="15" /></button>
        </header>
        <div v-if="quickApi.getConflict()" class="flex shrink-0 flex-col gap-2 border-b border-line bg-draft-soft px-4 py-3 text-[13.5px]">
          <p class="flex gap-2"><PhWarning :size="17" class="shrink-0 text-draft" />
            <span v-if="quickApi.getConflict()!.self">Du hast dieses Element an anderer Stelle gespeichert, während es hier offen war.</span>
            <span v-else><strong>{{ quickApi.getConflict()!.editor ?? 'Jemand anderes' }}</strong> hat dieses Element gespeichert, während du es bearbeitet hast.</span>
          </p>
          <div class="flex flex-wrap gap-2">
            <button class="btn btn-sm" @click="quickApi.takeTheirs()">{{ quickApi.getConflict()!.self ? 'Gespeicherte Fassung laden' : 'Deren Fassung laden' }}</button>
            <button class="btn btn-sm btn-danger" @click="quickApi.saveAnyway()">Meine trotzdem speichern</button>
          </div>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto" :class="(quick.only || quick.tab === 'fields') && 'px-4 py-4'">
          <template v-if="quick.only || quick.tab === 'fields'">
            <div v-if="quickApi.blockId()" class="text-[14px] leading-relaxed text-ink-2">
              <p>
                <strong class="text-ink">Globaler Block<template v-if="quickApi.blockName()"> „{{ quickApi.blockName() }}“</template>.</strong>
                Sein Inhalt wird an einer Stelle gepflegt und erscheint auf jeder Seite, die ihn zeigt.
              </p>
              <RouterLink v-if="canPublish" class="btn btn-sm mt-3 hover:no-underline" :to="`/library?tab=blocks&block=${quickApi.blockId()}`">Block bearbeiten</RouterLink>
            </div>
            <FieldForm
              v-else-if="quickFields.length"
              :model-value="quickPart.data"
              :fields="quickFields"
              :errors="quickApi.getErrors()"
              :prefix="quickPart.path.length ? `${quickPart.path.filter((seg) => seg !== 'data').join('.')}.` : ''"
              @update:model-value="setQuick"
            />
            <p v-else class="text-[14px] text-ink-3">Hier gibt es nichts weiter einzustellen – Texte, Buttons und Bilder klickst du direkt in der Vorschau an.</p>
          </template>
          <ElementSettingsPanel
            v-else
            :model-value="quickApi.getSettings()"
            :hidden="quickApi.isHidden()"
            :errors="quickApi.getErrors()"
            @update:model-value="quickApi.setSettings($event)"
            @toggle-hidden="quickApi.toggleHidden()"
          />
        </div>
        <footer v-if="!quick.only && quick.tab === 'fields' && quickHasMore" class="flex shrink-0 items-center gap-2 border-t border-line bg-surface-2 px-4 py-2.5">
          <button class="btn btn-sm" @click="quick.all = !quick.all">{{ quick.all ? 'Nur das Nötige' : 'Alle Felder' }}</button>
        </footer>
      </section>
      <!-- KI am Element: in eigenen Worten sagen, was anders werden soll – das Ergebnis erscheint gleich in der Vorschau -->
      <!-- (Der Verlaufsrand setzt seine eigene Positionierung – deshalb sitzt er auf einer inneren Fläche, nicht auf dem schwebenden Rahmen) -->
      <section v-if="ai.open && aiAction" :key="`ai-${ai.seq}`" data-quick-popup class="fixed z-50 flex w-[400px] max-w-[calc(100vw-24px)] animate-pop flex-col" :style="ai.style" role="dialog" aria-label="Element mit KI überarbeiten">
       <div class="min-h-0 overflow-y-auto rounded-[16px] bg-paper p-3 shadow-pop" :class="ai.busy ? 'ai-working' : 'ai-ring'">
        <div class="flex items-center gap-2 pb-2 pl-1">
          <p class="flex min-w-0 flex-1 items-center gap-2 text-[14px] font-semibold"><PhSparkle :size="16" weight="fill" class="ai-icon" /> {{ ai.busy ? 'Die KI schreibt …' : 'Was soll anders werden?' }}</p>
          <!-- Schließen geht immer sichtbar – nicht nur über Escape oder einen Klick daneben -->
          <button type="button" class="icon-btn icon-btn-sm relative z-[2]" title="Schließen" :disabled="ai.busy" @click="ai.open = false"><PhX :size="15" /></button>
        </div>
        <form @submit.prevent="runAi()">
          <textarea
            ref="aiInput"
            v-model="ai.text"
            rows="2"
            maxlength="600"
            class="textarea min-h-[64px] w-full resize-none text-[14.5px]"
            :disabled="ai.busy"
            placeholder="z. B. kürzer und lockerer, mit einem Beispiel aus der Praxis"
            @keydown.enter.exact.prevent="runAi()"
          />
          <div class="mt-2 flex flex-wrap gap-1.5">
            <button v-for="idea in AI_IDEAS" :key="idea" type="button" class="badge hover:border-line-strong hover:text-ink" :disabled="ai.busy" @click="runAi(idea)">{{ idea }}</button>
          </div>
          <div class="mt-3 flex items-center gap-2">
            <p class="min-w-0 flex-1 text-[12.5px] leading-snug text-ink-3">Offene Änderungen werden vorher gespeichert. Zurücknehmen geht unter „Seiten-Assistent“.</p>
            <button class="btn btn-ai shrink-0" :disabled="ai.busy || !ai.text.trim()"><PhSparkle :size="15" weight="fill" class="ai-icon" /> Los</button>
          </div>
        </form>
       </div>
      </section>

      <!-- Leere Seite: In der Vorschau gibt es noch nichts zum Anklicken -->
      <div v-if="structural && elements.length === 0" class="pointer-events-none absolute inset-0 z-10 grid place-items-center">
        <div class="pointer-events-auto flex flex-col items-center gap-3 rounded-[18px] border border-line bg-paper px-8 py-7 text-center shadow-pop">
          <p class="text-[15px] font-semibold">Diese Seite hat noch keine Inhalte</p>
          <button class="btn btn-primary" @click="elementsPanel?.insertAt(0)"><PhPlus :size="15" weight="bold" /> Erstes Element hinzufügen</button>
        </div>
      </div>

      <!-- Unsichtbar: hält die Entwürfe aller Elemente, speichert sie und führt Anlegen/Verschieben/Löschen aus -->
      <div class="hidden">
        <ElementsPanel
          ref="elementsPanel"
          :key="`${lang}-${panelKey}`"
          v-model:elements="elements"
          v-model:translations="elementTranslations"
          v-model:outdated="outdatedIds"
          :page-id="page.id"
          :lang="translating ? lang : null"
          :lang-name="langName"
          placeholders
          @created="onCreated"
          @dirty="dirtyCount = $event"
          @drafts="drafts = $event"
          @changed="onContentChanged"
        />
      </div>

      <!-- Ungespeicherte Änderungen: speichern bzw. direkt veröffentlichen -->
      <Transition
        enter-from-class="translate-y-4 opacity-0"
        leave-to-class="translate-y-4 opacity-0"
        enter-active-class="transition duration-200 ease-snap"
        leave-active-class="transition duration-150"
      >
        <div
          v-if="dirtyCount"
          class="absolute bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 max-sm:bottom-3 max-sm:w-[calc(100%-24px)] max-sm:flex-wrap max-sm:justify-end max-sm:p-2.5 rounded-[14px] border border-line bg-paper py-1.5 pr-1.5 pl-4 whitespace-nowrap shadow-pop"
        >
          <span class="size-2 rounded-full bg-draft" />
          <span class="mr-2 max-sm:flex-1 text-[14px] font-medium">{{ dirtyCount === 1 ? '1 ungespeicherte Änderung' : `${dirtyCount} ungespeicherte Änderungen` }}</span>
          <button class="btn btn-ghost" :disabled="busy" @click="discardAll">Verwerfen</button>
          <button
            class="btn"
            :class="!canPublish && 'btn-primary'"
            :disabled="busy"
            :title="page.status === 'published' ? 'Speichern – live geht es erst mit „Veröffentlichen“ (⌘S)' : 'Speichern, Seite bleibt Entwurf (⌘S)'"
            @click="save()"
          >
            Speichern
          </button>
          <button v-if="canPublish" class="btn btn-primary" :disabled="busy" @click="save(true)">
            <PhRocketLaunch :size="15" weight="fill" /> Speichern & veröffentlichen
          </button>
        </div>
      </Transition>

      <p
        v-if="!quick.open && !dirtyCount && !hintSeen"
        class="absolute bottom-6 left-1/2 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-2 rounded-[18px] bg-[#18181b]/90 py-1.5 pr-1.5 pl-4 text-[13px] text-white shadow-pop ring-1 ring-white/10"
      >
        <PhCursorText :size="15" class="shrink-0" /> Texte anklicken und tippen · Klick auf einen Button öffnet sein Link-Ziel, Klick auf ein Bild das Bild · die gestrichelte Leiste zwischen den Elementen fügt neue ein
        <button type="button" class="grid size-6 shrink-0 place-items-center rounded-full hover:bg-white/15" aria-label="Hinweis ausblenden" @click="dismissHint">
          <PhX :size="13" />
        </button>
      </p>
    </div>
  </div>
</template>
