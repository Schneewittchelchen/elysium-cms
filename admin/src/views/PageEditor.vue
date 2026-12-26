<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  PhArrowLeft,
  PhBracketsCurly,
  PhCalendarBlank,
  PhCaretDown,
  PhClockCounterClockwise,
  PhEye,
  PhFolderSimple,
  PhGlobeHemisphereWest,
  PhHouseLine,
  PhLinkSimple,
  PhMagnifyingGlass,
  PhMonitorPlay,
  PhPlus,
  PhSliders,
  PhSparkle,
  PhStack,
} from '@phosphor-icons/vue';
import ElementsPanel from '../components/editor/ElementsPanel.vue';
import PropertiesPanel from '../components/editor/PropertiesPanel.vue';
import SeoPanel from '../components/editor/SeoPanel.vue';
import TranslationPanel from '../components/editor/TranslationPanel.vue';
import PublishControls from '../components/editor/PublishControls.vue';
import CollabBar from '../components/editor/CollabBar.vue';
import ScheduledLock from '../components/ScheduledLock.vue';
import VersionsPanel from '../components/editor/VersionsPanel.vue';
import PopMenu from '../components/PopMenu.vue';
import EditorActions from '../components/editor/EditorActions.vue';
import LanguageMenu, { type LanguageState } from '../components/LanguageMenu.vue';
import { guardLeave } from '../lib/leave';
import { deliveryOrigin, errorMessage, http } from '../lib/api';
import { EDITOR_RELOAD, editorActionBusy, loadEditorActions, loadPages, loadTypes, markPageChanged, syncPageWithTree } from '../lib/stores';
import { autoTranslate, canAutoTranslate, rememberLanguage, rememberedLanguage } from '../lib/translate';
import { can, session } from '../lib/session';
import { confirmDialog, formatDate, relativeTime, toast } from '../lib/ui';
import { hasUnsaved, registerUnsaved } from '../lib/unsaved';
import type { Element, Page, PageDetail, PageTranslation } from '../lib/types';

const route = useRoute();
const router = useRouter();
const id = computed(() => Number(route.params.id));

const page = ref<PageDetail | null>(null);
const elements = ref<Element[]>([]);
const loading = ref(true);
const tab = ref<'content' | 'props' | 'seo' | 'versions'>('content');
const dirtyCount = ref(0);
/** Einmal geöffnete Reiter bleiben eingehängt: Beim Wechseln geht nichts Getipptes verloren */
const opened = ref(new Set<string>());
watch(tab, (t) => opened.value.add(t), { immediate: true });
/** Zählt hoch, wenn Getipptes verworfen wurde → Formulare frisch aufbauen */
const formKey = ref(0);

// ---------------------------------------------------------------- Sprachen
const defaultLang = computed(() => session.languages[0]?.code ?? 'de');
const multilingual = computed(() => session.languages.length > 1);
// Beginnt in der Sprache, in der zuletzt bearbeitet wurde – sie springt beim Wechsel der Seite nicht zurück
const lang = ref<string>(rememberedLanguage(defaultLang.value));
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

// Im Baum verschoben/umbenannt → Pfad & Slug hier sofort nachziehen (auch den der Übersetzung)
syncPageWithTree(page, () => void loadTranslation().catch(() => {}));

async function switchLang(code: string) {
  if (code === lang.value) return;
  if (hasUnsaved()) {
    const ok = await confirmDialog({ title: 'Ungespeicherte Änderungen', message: 'Beim Sprachwechsel gehen ungespeicherte Änderungen verloren.', confirmLabel: 'Wechseln', danger: true });
    if (!ok) return;
    dirtyCount.value = 0;
    formKey.value++;
  }
  translation.value = null;
  translationPath.value = null;
  elementTranslations.value = {};
  outdatedIds.value = [];
  lang.value = code;
  rememberLanguage(code);
  if (tab.value === 'seo' && translating.value) tab.value = 'props';
  try {
    await loadTranslation();
  } catch (e) {
    return void toast.error(errorMessage(e));
  }
}

const langState = (code: string): LanguageState => {
  if (code === defaultLang.value) return 'default';
  const t = page.value?.translations.find((x) => x.lang === code);
  return t ? t.status : 'missing';
};

// ---------------------------------------------------------------- Mit KI übersetzen
/** Kann die KI diese Seite in die Sprache übersetzen (Extension an, Recht vorhanden)? */
const aiFor = (code: string) => code !== defaultLang.value && page.value?.kind === 'page' && can('pages.edit') && canAutoTranslate(code);
const hasTranslation = computed(() => !!translation.value || Object.keys(elementTranslations.value).length > 0);
const hasElementTranslations = computed(() => Object.keys(elementTranslations.value).length > 0);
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
    await reloadContent();
    void loadPages().catch(() => undefined);
    toast.success(message);
  } catch (e) {
    toast.error(errorMessage(e));
  } finally {
    aiTranslating.value = false;
  }
}

// ---------------------------------------------------------------- Laden

/** Inhalte neu laden (nach Verwerfen/Wiederherstellen) – Karten werden frisch aufgebaut */
const panelKey = ref(0);
async function reloadContent(keepTyped = false) {
  const detail = await http.get<PageDetail>(`/api/admin/pages/${id.value}`);
  page.value = detail;
  await loadTranslation();
  elements.value = detail.elements;
  // Karten mit Ungespeichertem behalten es, die übrigen übernehmen den neuen Stand von selbst
  if (keepTyped && dirtyCount.value) return;
  dirtyCount.value = 0;
  panelKey.value++;
}

// Nach einer Aktion (z. B. der KI): Was inzwischen woanders getippt wurde, bleibt stehen
provide(EDITOR_RELOAD, () => reloadContent(true));
void loadEditorActions();

/** Gespeicherter Inhalt → bei Live-Seiten „Änderungen nicht live“ */
function onContentChanged() {
  if (!page.value) return;
  page.value.updatedAt = new Date().toISOString();
  page.value.contentChanged = page.value.liveVersionId != null;
  markPageChanged(page.value.id);
}

// ⌘S / Strg+S speichert alle geänderten Elemente und das Formular, das gerade zu sehen ist
const elementsPanel = ref<InstanceType<typeof ElementsPanel> | null>(null);
type FormPanel = { dirty: boolean; save(): Promise<void> };
const propsForm = ref<FormPanel | null>(null);
const seoForm = ref<FormPanel | null>(null);
async function onKey(e: KeyboardEvent) {
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 's') return;
  e.preventDefault();
  if (can('pages.edit')) {
    const form = tab.value === 'props' ? propsForm.value : tab.value === 'seo' ? seoForm.value : null;
    if (form?.dirty) await form.save(); // meldet selbst, ob es geklappt hat
  }
  if (!dirtyCount.value || !elementsPanel.value) return;
  const failed = await elementsPanel.value.saveAll();
  if (!failed) toast.success('Gespeichert');
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

/** Nach Veröffentlichen: Versionsliste aktualisieren */
const versionRevision = ref(0);
function onPublished(updated: Page) {
  onSaved(updated);
  versionRevision.value++;
}

async function onRestored(updated: Page) {
  onSaved(updated);
  await reloadContent();
}

onMounted(async () => {
  try {
    const [detail] = await Promise.all([http.get<PageDetail>(`/api/admin/pages/${id.value}`), loadTypes()]);
    page.value = detail;
    elements.value = detail.elements;
    if (detail.kind !== 'page') tab.value = 'props';
    // Ordner haben keine Sprachfassungen; sonst gleich die Übersetzung der gemerkten Sprache laden
    if (detail.kind === 'folder') lang.value = defaultLang.value;
    else if (translating.value) await loadTranslation();
  } catch (err) {
    toast.error(errorMessage(err));
    router.replace('/pages');
  } finally {
    loading.value = false;
  }
});

// Ungespeichertes zählt auch für die Warnung beim Schließen des Tabs und bei abgelaufener Anmeldung
onBeforeUnmount(registerUnsaved(() => dirtyCount.value > 0));
guardLeave(async () =>
  !hasUnsaved() ? true : confirmDialog({ title: 'Ungespeicherte Änderungen', message: 'Trotzdem verlassen?', confirmLabel: 'Verlassen', danger: true }),
);

function onSaved(updated: Page) {
  if (!page.value) return;
  const { translations: _ignored, ...rest } = updated;
  page.value = { ...page.value, ...rest };
}

async function onTranslationSaved(t: PageTranslation | null) {
  translation.value = t;
  if (!page.value) return;
  page.value.translations = t ? [...page.value.translations.filter((x) => x.lang !== t.lang), t] : page.value.translations.filter((x) => x.lang !== lang.value);
  if (!t) elementTranslations.value = {};
  await Promise.all([loadTranslation(), loadPages()]);
}

// ---------------------------------------------------------------- Kopf

const displayTitle = computed(() => (translating.value ? (translation.value?.title ?? page.value?.title) : page.value?.title) ?? '');
const displayPath = computed(() => (translating.value ? (translationPath.value ?? `/${lang.value}${page.value?.path ?? ''}`) : (page.value?.path ?? '/')));
const segments = computed(() => displayPath.value.split('/').filter(Boolean));

const scheduled = computed(() => {
  const p = page.value;
  if (!p) return null;
  const now = Date.now();
  if (p.publishAt && Date.parse(p.publishAt) > now) return `online ab ${formatDate(p.publishAt)}`;
  if (p.unpublishAt && Date.parse(p.unpublishAt) <= now) return `offline seit ${formatDate(p.unpublishAt)}`;
  if (p.unpublishAt) return `offline ab ${formatDate(p.unpublishAt)}`;
  return null;
});

function openFrontend(base: string) {
  window.open(`${base}${displayPath.value === '/' ? '/' : displayPath.value}`, '_blank', 'noopener');
}

function openJson() {
  if (!page.value) return;
  window.open(`${deliveryOrigin}/page${displayPath.value === '/' ? '' : displayPath.value}?preview=1`, '_blank', 'noopener');
}

const kindIcon = computed(() =>
  page.value?.isHome ? PhHouseLine : page.value?.kind === 'folder' ? PhFolderSimple : page.value?.kind === 'link' ? PhLinkSimple : PhGlobeHemisphereWest,
);

</script>

<template>
  <div class="flex h-full">
    <div class="relative h-full min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
      <div v-if="loading" class="mx-auto w-full max-w-[1500px] px-4 pt-6 sm:px-12 sm:pt-12">
        <div class="h-4 w-40 animate-pulse rounded-xs bg-sunk" />
        <div class="mt-3 h-9 w-80 animate-pulse rounded-sm bg-sunk" />
        <div class="mt-10 flex flex-col gap-3">
          <div v-for="i in 3" :key="i" class="h-[60px] animate-pulse rounded-md bg-sunk" />
        </div>
      </div>

      <template v-else-if="page">
        <header class="sticky top-0 z-20 max-lg:static border-b border-line bg-paper/85 backdrop-blur-xl">
          <div class="mx-auto w-full max-w-[1500px] p-4">
            <div class="flex min-w-0 items-center gap-1.5 font-mono text-[13px] text-ink-3 max-lg:overflow-hidden max-lg:whitespace-nowrap">
              <RouterLink to="/pages" class="icon-btn -my-1.5 -ml-1.5 lg:hidden" title="Zurück" aria-label="Zurück"><PhArrowLeft :size="18" /></RouterLink>
              <component :is="kindIcon" :size="14" />
              <span>/</span>
              <template v-for="(s, i) in segments" :key="i">
                <span :class="i === segments.length - 1 && 'font-medium text-ink'">{{ s }}</span>
                <span v-if="i < segments.length - 1">/</span>
              </template>
            </div>

            <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
              <h1 class="min-w-[min(100%,260px)] flex-1 truncate">{{ displayTitle }}</h1>
              <template v-if="page.kind !== 'folder'">
                <span v-if="scheduled" class="badge badge-draft"><PhCalendarBlank :size="12" /> {{ scheduled }}</span>
                <CollabBar :page-id="page.id" :elements="elements" />
                <PublishControls
                  :page="page"
                  :unsaved="dirtyCount"
                  :translating="translating"
                  @updated="onPublished"
                  @discarded="reloadContent()"
                />
              </template>
              <span v-else class="badge">Ordner</span>
            </div>

            <div class="mt-3 flex flex-wrap items-center gap-x-2 gap-y-2">
              <p class="mr-1 text-[13.5px] text-ink-3">
                Zuletzt geändert {{ relativeTime(page.updatedAt) }}
              </p>
              <span v-if="page.environments?.length" class="badge badge-brand" title="Diese Seite (samt Unterseiten) gibt es nur in diesen Umgebungen – einstellbar unter Eigenschaften">
                <PhGlobeHemisphereWest :size="13" /> nur {{ page.environments.join(', ') }}
              </span>
              <span class="flex-1" />
              <template v-if="page.kind !== 'folder'">
                <RouterLink v-if="page.kind === 'page'" :to="`/visual/${page.id}`" data-tour="page-visual" class="btn btn-ghost btn-sm hover:no-underline" title="Frontend groß anzeigen und Elemente per Klick bearbeiten">
                  <PhMonitorPlay :size="15" /> Visuell bearbeiten
                </RouterLink>
                <EditorActions v-if="page.kind === 'page' && can('pages.edit') && !translating" target="page" :page-id="page.id" :unsaved="dirtyCount > 0" />
                <PopMenu :width="280">
                  <template #trigger>
                    <button class="btn btn-ghost btn-sm" data-tour="page-view"><PhEye :size="15" /> Ansehen <PhCaretDown :size="11" /></button>
                  </template>
                  <button v-for="f in session.frontends" :key="f.name" class="menu-item h-auto py-2" @click="openFrontend(f.url)">
                    <PhGlobeHemisphereWest :size="17" />
                    <span class="min-w-0">
                      <span class="block font-medium">{{ f.name }}</span>
                      <span class="block truncate font-mono text-[12px] text-ink-3">{{ f.url }}{{ displayPath === '/' ? '' : displayPath }}</span>
                    </span>
                  </button>
                  <RouterLink
                    v-if="!session.frontends.length && can('settings.manage')"
                    to="/settings"
                    class="menu-item text-ink-3 no-underline hover:no-underline"
                  ><PhPlus :size="17" /> Frontend-Domains hinterlegen</RouterLink>
                  <div class="mx-1 my-[5px] h-px bg-line" />
                  <button class="menu-item h-auto py-2" @click="openJson">
                    <PhBracketsCurly :size="17" />
                    <span>
                      <span class="block font-medium">JSON der Delivery-API</span>
                      <span class="block text-[12px] text-ink-3">inklusive Entwürfe</span>
                    </span>
                  </button>
                </PopMenu>
              </template>
              <!-- Sprachumschalter -->
              <LanguageMenu v-if="multilingual && page.kind !== 'folder'" :current="lang" :state="langState" :outdated="langOutdated" :disabled="aiTranslating" @select="switchLang" />
            </div>

            <nav class="-mb-px mt-5 flex gap-2 overflow-x-auto overflow-y-hidden pb-px [scrollbar-width:none] max-sm:-mx-4 max-sm:mt-3 max-sm:gap-0 max-sm:px-2" role="tablist" data-tour="page-tabs">
              <button v-if="page.kind === 'page'" class="tab" role="tab" :aria-selected="tab === 'content'" @click="tab = 'content'">
                <PhStack :size="16" /> Inhalte <span class="rounded-full bg-sunk px-1.5 font-mono text-[12px] font-medium text-ink-3">{{ elements.length }}</span>
              </button>
              <button class="tab" role="tab" :aria-selected="tab === 'props'" @click="tab = 'props'">
                <PhSliders :size="16" /> Eigenschaften
              </button>
              <button v-if="page.kind === 'page' && !translating" class="tab" role="tab" :aria-selected="tab === 'seo'" @click="tab = 'seo'">
                <PhMagnifyingGlass :size="16" /> SEO
              </button>
              <button v-if="page.kind === 'page'" class="tab" role="tab" :aria-selected="tab === 'versions'" @click="tab = 'versions'">
                <PhClockCounterClockwise :size="16" /> Versionen
              </button>
            </nav>
          </div>
        </header>

        <div class="mx-auto w-full max-w-[1500px] p-4">
          <ScheduledLock v-if="page.kind === 'page' && can('pages.edit')" kind="page" :id="page.id" class="mb-4" />
          <!-- Übersetzen: was hier geht, steht als Knöpfe über dem Hinweis – direkt über den Inhalten -->
          <template v-if="translating && tab === 'content'">
            <div class="mb-3 flex flex-wrap items-center gap-2">
              <button
                v-if="aiFor(lang)"
                type="button"
                class="btn btn-sm btn-ai"
                :class="aiTranslating && 'ai-working'"
                :disabled="!!editorActionBusy"
                title="Titel, Adresse, SEO-Angaben und alle Elemente von der KI übersetzen lassen"
                @click="translateWithAi"
              >
                <PhSparkle :size="15" weight="fill" class="ai-icon" /> {{ aiTranslating ? 'Übersetzt …' : 'Mit KI übersetzen' }}
              </button>
              <button type="button" class="btn btn-sm" :disabled="aiTranslating" @click="tab = 'props'"><PhSliders :size="15" /> Titel und Adresse übersetzen</button>
            </div>
            <div class="mb-2 rounded-[12px] bg-brand-softer px-5 py-3.5 text-[14px] text-ink-2">
              <template v-if="aiTranslating">Die KI übersetzt diese Seite gerade (<strong>{{ langName }}</strong>). Das dauert einen Moment – danach kannst du alles prüfen und ändern.</template>
              <template v-else>
                Du bearbeitest die <strong>{{ langName }}</strong>-Fassung. Reihenfolge und Elemente legst du in der Standardsprache fest – hier übersetzt du nur die Inhalte: Element aufklappen und den Text ändern.
                <template v-if="!hasElementTranslations"> Die Inhalte stehen noch im Original.</template>
                <strong v-if="outdatedIds.length" class="font-medium text-ink"> {{ outdatedIds.length === 1 ? 'Bei einem Element wurde das Original seitdem geändert.' : `Bei ${outdatedIds.length} Elementen wurde das Original seitdem geändert.` }}</strong>
              </template>
            </div>
          </template>
          <div v-if="aiTranslating && tab === 'content'" class="mt-3 flex flex-col gap-3" aria-hidden="true">
            <div v-for="i in Math.min(Math.max(elements.length, 1), 6)" :key="i" class="h-[60px] animate-pulse rounded-md bg-sunk" />
          </div>
          <ElementsPanel
            v-if="!aiTranslating && page.kind === 'page'"
            v-show="tab === 'content'"
            data-tour="page-content"
            ref="elementsPanel"
            :key="`${lang}-${panelKey}`"
            v-model:elements="elements"
            v-model:translations="elementTranslations"
            v-model:outdated="outdatedIds"
            :page-id="page.id"
            :lang="translating ? lang : null"
            :lang-name="langName"
            :preview-path="displayPath"
            @dirty="dirtyCount = $event"
            @changed="onContentChanged"
          />
          <TranslationPanel
            v-if="translating && opened.has('props')"
            v-show="tab === 'props'"
            ref="propsForm"
            :key="`${lang}-${formKey}`"
            class="pt-3"
            :page="page"
            :lang="lang"
            :lang-name="langName"
            :translation="translation"
            :path="translationPath"
            @saved="onTranslationSaved"
          />
          <PropertiesPanel v-else-if="opened.has('props')" v-show="tab === 'props'" ref="propsForm" :key="formKey" class="pt-3" :page="page" @saved="onSaved" />
          <SeoPanel v-if="page.kind === 'page' && !translating && opened.has('seo')" v-show="tab === 'seo'" ref="seoForm" :key="formKey" class="pt-3" :page="page" @saved="onSaved" />
          <VersionsPanel v-if="tab === 'versions'" class="pt-3" :page-id="page.id" :revision="versionRevision" :unsaved="dirtyCount > 0" @restored="onRestored" />
        </div>
      </template>
    </div>

  </div>
</template>
