<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import {
  PhBracketsCurly,
  PhCalendarBlank,
  PhCaretDown,
  PhCloudSlash,
  PhEye,
  PhFolderSimple,
  PhGlobeHemisphereWest,
  PhHouseLine,
  PhLinkSimple,
  PhMagnifyingGlass,
  PhMonitorPlay,
  PhPlus,
  PhRocketLaunch,
  PhSliders,
  PhStack,
  PhTranslate,
} from '@phosphor-icons/vue';
import ElementsPanel from '../components/editor/ElementsPanel.vue';
import PropertiesPanel from '../components/editor/PropertiesPanel.vue';
import SeoPanel from '../components/editor/SeoPanel.vue';
import TranslationPanel from '../components/editor/TranslationPanel.vue';
import PopMenu from '../components/PopMenu.vue';
import { deliveryOrigin, errorMessage, http } from '../lib/api';
import { loadPages, loadTypes } from '../lib/stores';
import { can, session } from '../lib/session';
import { confirmDialog, formatDate, relativeTime, toast } from '../lib/ui';
import type { Element, Page, PageDetail, PageTranslation } from '../lib/types';

const route = useRoute();
const router = useRouter();
const id = computed(() => Number(route.params.id));

const page = ref<PageDetail | null>(null);
const elements = ref<Element[]>([]);
const loading = ref(true);
const tab = ref<'content' | 'props' | 'seo'>('content');
const dirtyCount = ref(0);

// ---------------------------------------------------------------- Sprachen
const defaultLang = computed(() => session.languages[0]?.code ?? 'de');
const multilingual = computed(() => session.languages.length > 1);
const lang = ref<string>(defaultLang.value);
const translating = computed(() => lang.value !== defaultLang.value);
const langName = computed(() => session.languages.find((l) => l.code === lang.value)?.name ?? lang.value);
const translation = ref<PageTranslation | null>(null);
const translationPath = ref<string | null>(null);
const elementTranslations = ref<Record<number, Record<string, unknown>>>({});

async function loadTranslation() {
  if (!translating.value || !page.value) return;
  const res = await http.get<{ translation: PageTranslation | null; path: string | null; elements: Record<number, Record<string, unknown>> }>(
    `/api/admin/pages/${page.value.id}/translations/${lang.value}`,
  );
  translation.value = res.translation;
  translationPath.value = res.path;
  elementTranslations.value = res.elements;
}

async function switchLang(code: string) {
  if (dirtyCount.value) {
    const ok = await confirmDialog({ title: 'Ungespeicherte Änderungen', message: 'Beim Sprachwechsel gehen ungespeicherte Änderungen verloren.', confirmLabel: 'Wechseln', danger: true });
    if (!ok) return;
  }
  lang.value = code;
    if (tab.value === 'seo' && translating.value) tab.value = 'props';
  await loadTranslation().catch((e) => toast.error(errorMessage(e)));
}

const langState = (code: string) => {
  if (code === defaultLang.value) return 'default';
  const t = page.value?.translations.find((x) => x.lang === code);
  return t ? t.status : 'missing';
};

// ---------------------------------------------------------------- Laden

onMounted(async () => {
  try {
    const [detail] = await Promise.all([http.get<PageDetail>(`/api/admin/pages/${id.value}`), loadTypes()]);
    page.value = detail;
    elements.value = detail.elements;
    if (detail.kind !== 'page') tab.value = 'props';
  } catch (err) {
    toast.error(errorMessage(err));
    router.replace('/pages');
  } finally {
    loading.value = false;
  }
});

onBeforeRouteLeave(async () => {
  if (dirtyCount.value === 0) return true;
  return confirmDialog({
    title: 'Ungespeicherte Änderungen',
    message: `${dirtyCount.value} Element(e) haben ungespeicherte Änderungen. Trotzdem verlassen?`,
    confirmLabel: 'Verlassen',
    danger: true,
  });
});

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

const publishing = ref(false);
async function setStatus(status: 'draft' | 'published') {
  publishing.value = true;
  try {
    const updated = await http.patch<Page>(`/api/admin/pages/${id.value}`, { status });
    onSaved(updated);
    await loadPages();
    toast.success(status === 'published' ? 'Seite ist live' : 'Seite zurückgezogen');
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    publishing.value = false;
  }
}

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
    <div class="h-full min-w-0 flex-1 overflow-y-auto">
      <div v-if="loading" class="mx-auto max-w-[1000px] px-12 pt-12">
        <div class="h-4 w-40 animate-pulse rounded-xs bg-sunk" />
        <div class="mt-3 h-9 w-80 animate-pulse rounded-sm bg-sunk" />
        <div class="mt-10 flex flex-col gap-3">
          <div v-for="i in 3" :key="i" class="h-[60px] animate-pulse rounded-md bg-sunk" />
        </div>
      </div>

      <template v-else-if="page">
        <header class="sticky top-0 z-20 border-b border-line bg-paper/85 backdrop-blur-xl">
          <div class="mx-auto max-w-[1000px] px-12 pt-10">
            <div class="flex items-center gap-1.5 font-mono text-[13px] text-ink-3">
              <component :is="kindIcon" :size="14" />
              <span>/</span>
              <template v-for="(s, i) in segments" :key="i">
                <span :class="i === segments.length - 1 && 'font-medium text-ink'">{{ s }}</span>
                <span v-if="i < segments.length - 1">/</span>
              </template>
            </div>

            <div class="mt-3 flex flex-wrap items-center gap-3">
              <h1 class="min-w-0 flex-1 truncate">{{ displayTitle }}</h1>
              <template v-if="page.kind !== 'folder'">
                <span v-if="page.status === 'published'" class="badge badge-live"><span class="size-1.5 rounded-full bg-published" /> Live</span>
                <span v-else class="badge badge-draft"><span class="size-1.5 rounded-full border border-draft" /> Entwurf</span>
                <span v-if="scheduled" class="badge badge-draft"><PhCalendarBlank :size="12" /> {{ scheduled }}</span>

                <RouterLink v-if="page.kind === 'page'" :to="`/visual/${page.id}`" class="btn hover:no-underline" title="Frontend groß anzeigen und Elemente per Klick bearbeiten">
                  <PhMonitorPlay :size="16" /> Visuell bearbeiten
                </RouterLink>
                <PopMenu :width="280">
                  <template #trigger>
                    <button class="btn"><PhEye :size="16" /> Ansehen <PhCaretDown :size="12" /></button>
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
                <template v-if="can('pages.publish') && !translating">
                  <button v-if="page.status === 'draft'" class="btn btn-primary" :disabled="publishing" @click="setStatus('published')">
                    <PhRocketLaunch :size="15" weight="fill" /> Veröffentlichen
                  </button>
                  <button v-else class="btn" :disabled="publishing" @click="setStatus('draft')"><PhCloudSlash :size="15" /> Zurückziehen</button>
                </template>
              </template>
              <span v-else class="badge">Ordner</span>
            </div>

            <div class="mt-2 flex flex-wrap items-center gap-3">
              <p class="text-[13.5px] text-ink-3">
                Zuletzt geändert {{ relativeTime(page.updatedAt) }}<template v-if="page.publishedAt"> · live seit {{ relativeTime(page.publishedAt) }}</template>
              </p>
              <span class="flex-1" />
              <!-- Sprachumschalter -->
              <div v-if="multilingual && page.kind !== 'folder'" class="inline-flex items-center gap-0.5 rounded-[9px] border border-line bg-sunk p-0.5" role="tablist" aria-label="Sprache">
                <PhTranslate :size="15" class="mx-1.5 text-ink-3" />
                <button
                  v-for="l in session.languages"
                  :key="l.code"
                  type="button"
                  class="inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[13px] font-semibold uppercase transition"
                  :class="lang === l.code ? 'bg-surface text-ink shadow-card' : 'text-ink-3 hover:text-ink'"
                  :title="l.name"
                  @click="switchLang(l.code)"
                >
                  {{ l.code }}
                  <span
                    v-if="langState(l.code) !== 'default'"
                    class="size-1.5 rounded-full"
                    :class="{ 'bg-published': langState(l.code) === 'published', 'shadow-[inset_0_0_0_1.5px_var(--draft)]': langState(l.code) === 'draft', 'bg-line-strong': langState(l.code) === 'missing' }"
                  />
                </button>
              </div>
            </div>

            <nav class="-mb-px mt-5 flex gap-2" role="tablist">
              <button v-if="page.kind === 'page'" class="tab" role="tab" :aria-selected="tab === 'content'" @click="tab = 'content'">
                <PhStack :size="16" /> Inhalte <span class="rounded-full bg-sunk px-1.5 font-mono text-[12px] font-medium text-ink-3">{{ elements.length }}</span>
              </button>
              <button class="tab" role="tab" :aria-selected="tab === 'props'" @click="tab = 'props'">
                <PhSliders :size="16" /> {{ translating ? `Übersetzung ${langName}` : 'Eigenschaften' }}
              </button>
              <button v-if="page.kind === 'page' && !translating" class="tab" role="tab" :aria-selected="tab === 'seo'" @click="tab = 'seo'">
                <PhMagnifyingGlass :size="16" /> SEO
              </button>
            </nav>
          </div>
        </header>

        <div class="mx-auto max-w-[1000px] px-12 pt-8 pb-24">
          <div v-if="translating && tab === 'content'" class="mb-2 rounded-[12px] bg-brand-softer px-5 py-3.5 text-[14px] text-ink-2">
            Du bearbeitest die <strong>{{ langName }}</strong>-Fassung. Reihenfolge und Elemente legst du in der Standardsprache fest – hier übersetzt du nur die Inhalte.
            <template v-if="!translation"> Die Seite selbst ist noch nicht übersetzt: <button type="button" class="font-medium text-brand hover:underline" @click="tab = 'props'">Titel & URL übersetzen</button>.</template>
          </div>
          <ElementsPanel
            v-if="tab === 'content' && page.kind === 'page'"
            :key="lang"
            v-model:elements="elements"
            v-model:translations="elementTranslations"
            :page-id="page.id"
            :lang="translating ? lang : null"
            :lang-name="langName"
            @dirty="dirtyCount = $event"
          />
          <template v-else-if="tab === 'props'">
            <TranslationPanel
              v-if="translating"
              class="pt-3"
              :page="page"
              :lang="lang"
              :lang-name="langName"
              :translation="translation"
              :path="translationPath"
              @saved="onTranslationSaved"
            />
            <PropertiesPanel v-else class="pt-3" :page="page" @saved="onSaved" />
          </template>
          <SeoPanel v-else-if="tab === 'seo'" class="pt-3" :page="page" @saved="onSaved" />
        </div>
      </template>
    </div>

  </div>
</template>
