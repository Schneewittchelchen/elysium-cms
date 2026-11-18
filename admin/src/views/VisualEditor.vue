<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { PhCloudSlash, PhCursorText, PhNotePencil, PhRocketLaunch, PhStack, PhTranslate, PhX } from '@phosphor-icons/vue';
import ElementsPanel, { type ElementDraft } from '../components/editor/ElementsPanel.vue';
import PreviewPane from '../components/editor/PreviewPane.vue';
import { errorMessage, http } from '../lib/api';
import { loadPages, loadTypes } from '../lib/stores';
import { can, session } from '../lib/session';
import { confirmDialog, toast } from '../lib/ui';
import type { Element, Page, PageDetail, PageTranslation } from '../lib/types';

/**
 * Visueller Editor: das Frontend groß in der Mitte, Bearbeiten in einem Panel darüber.
 * Klick auf ein Element im Frontend → Panel öffnet sich mit genau diesem Element.
 */
const route = useRoute();
const router = useRouter();
const id = computed(() => Number(route.params.id));

const page = ref<PageDetail | null>(null);
const elements = ref<Element[]>([]);
const loading = ref(true);
const panel = ref(false);
const focusId = ref<number | null>(null);
const drafts = ref<ElementDraft[]>([]);
const dirtyCount = ref(0);

// ---------------------------------------------------------------- Sprachen
const defaultLang = computed(() => session.languages[0]?.code ?? 'de');
const lang = ref(defaultLang.value);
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
  if (dirtyCount.value && !(await confirmDialog({ title: 'Ungespeicherte Änderungen', message: 'Beim Sprachwechsel gehen ungespeicherte Änderungen verloren.', confirmLabel: 'Wechseln', danger: true }))) return;
  lang.value = code;
  drafts.value = [];
  await loadTranslation().catch((e) => toast.error(errorMessage(e)));
}

const langState = (code: string) => {
  if (code === defaultLang.value) return 'default';
  return page.value?.translations.find((x) => x.lang === code)?.status ?? 'missing';
};

// ---------------------------------------------------------------- Laden
onMounted(async () => {
  try {
    const [detail] = await Promise.all([http.get<PageDetail>(`/api/admin/pages/${id.value}`), loadTypes()]);
    page.value = detail;
    elements.value = detail.elements;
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

onBeforeRouteLeave(async () =>
  dirtyCount.value === 0
    ? true
    : confirmDialog({ title: 'Ungespeicherte Änderungen', message: `${dirtyCount.value} Element(e) sind nicht gespeichert. Trotzdem verlassen?`, confirmLabel: 'Verlassen', danger: true }),
);

const displayTitle = computed(() => (translating.value ? (translation.value?.title ?? page.value?.title) : page.value?.title) ?? '');
const displayPath = computed(() => (translating.value ? (translationPath.value ?? `/${lang.value}${page.value?.path ?? ''}`) : (page.value?.path ?? '/')));

function onSelect(elementId: number) {
  panel.value = true;
  focusId.value = null;
  requestAnimationFrame(() => (focusId.value = elementId));
}

// ---------------------------------------------------------------- Inline-Bearbeitung
const elementsPanel = ref<InstanceType<typeof ElementsPanel> | null>(null);
const preview = ref<InstanceType<typeof PreviewPane> | null>(null);

/** Text wurde direkt im Frontend getippt → als Entwurf ins Element übernehmen, ohne Popup */
let warnedField = '';
function onInlineEdit(elementId: number, field: string, value: string) {
  if (elementsPanel.value?.applyEdit(elementId, field, value)) return;
  // Nicht inline bearbeitbar (falscher Pfad, Feldtyp, keine Rechte) → einmal Hinweis, kein Popup
  const key = `${elementId}:${field}`;
  if (warnedField === key) return;
  warnedField = key;
  toast.error(`„${field}“ lässt sich hier nicht direkt bearbeiten – Klick neben den Text öffnet das Element.`);
}

const busy = ref(false);
const canPublish = computed(() => can('pages.publish') && !translating.value);
/** Seite ist live → Speichern veröffentlicht die Änderungen sofort */
const liveSave = computed(() => page.value?.status === 'published' && !translating.value);

async function saveAll(): Promise<boolean> {
  const failed = (await elementsPanel.value?.saveAll()) ?? 0;
  if (failed) {
    panel.value = true;
    return false;
  }
  return true;
}

async function patchStatus(status: 'draft' | 'published') {
  const updated = await http.patch<Page>(`/api/admin/pages/${id.value}`, { status });
  if (page.value) page.value.status = updated.status;
  await loadPages();
}

/** Speichern; mit publish=true geht die Seite danach gleich live */
async function save(publish = false) {
  busy.value = true;
  try {
    if (!(await saveAll())) return;
    if (publish && page.value?.status !== 'published') {
      await patchStatus('published');
      toast.success('Gespeichert und veröffentlicht – die Seite ist live');
    } else {
      toast.success(page.value?.status === 'published' && !translating.value ? 'Gespeichert – Änderungen sind live' : 'Gespeichert');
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

async function setStatus(status: 'draft' | 'published') {
  busy.value = true;
  try {
    await patchStatus(status);
    toast.success(status === 'published' ? 'Seite ist live' : 'Seite zurückgezogen');
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    busy.value = false;
  }
}

// ⌘S / Strg+S speichert alles
function onKey(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (dirtyCount.value && !busy.value) save();
  }
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div v-if="loading" class="grid h-full place-items-center text-ink-3">Lädt …</div>

  <div v-else-if="page" class="flex h-full flex-col">
    <!-- Kopf -->
    <header class="flex h-16 shrink-0 items-center gap-3 border-b border-line bg-paper px-5">
      <div class="min-w-0">
        <p class="truncate text-[16px] leading-tight font-semibold tracking-[-0.02em]">{{ displayTitle }}</p>
        <p class="truncate font-mono text-[12px] text-ink-3">{{ displayPath }}</p>
      </div>
      <span v-if="page.status === 'published'" class="badge badge-live shrink-0"><span class="size-1.5 rounded-full bg-published" /> Live</span>
      <span v-else class="badge badge-draft shrink-0">Entwurf</span>

      <span class="flex-1" />

      <div v-if="session.languages.length > 1" class="inline-flex items-center gap-0.5 rounded-[9px] border border-line bg-sunk p-0.5">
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

      <button class="btn" :class="panel && 'border-brand text-brand'" @click="panel = !panel">
        <PhStack :size="16" /> Elemente <span class="text-ink-3">{{ elements.length }}</span>
      </button>
      <RouterLink :to="`/pages/${page.id}`" class="btn hover:no-underline" title="Eigenschaften, SEO und Formular-Ansicht">
        <PhNotePencil :size="16" /> Seite
      </RouterLink>

      <template v-if="canPublish">
        <button v-if="page.status === 'draft'" class="btn" :class="!dirtyCount && 'btn-primary'" :disabled="busy || dirtyCount > 0" :title="dirtyCount ? 'Erst die Änderungen speichern' : ''" @click="setStatus('published')">
          <PhRocketLaunch :size="15" weight="fill" /> Veröffentlichen
        </button>
        <button v-else class="btn" :disabled="busy" @click="setStatus('draft')"><PhCloudSlash :size="15" /> Zurückziehen</button>
      </template>
    </header>

    <!-- Frontend groß, Bearbeiten im Panel darüber -->
    <div class="relative min-h-0 flex-1">
      <PreviewPane
        ref="preview"
        class="h-full"
        :page-id="page.id"
        :path="displayPath"
        :lang="translating ? lang : null"
        :drafts="drafts"
        :selected-id="focusId"
        @select="onSelect"
        @edit="onInlineEdit"
        @save="dirtyCount && !busy && save()"
      />

      <Transition
        enter-from-class="translate-x-6 opacity-0"
        leave-to-class="translate-x-6 opacity-0"
        enter-active-class="transition duration-200 ease-snap"
        leave-active-class="transition duration-150"
      >
        <!-- v-show statt v-if: Entwürfe bleiben erhalten, wenn das Panel zugeht -->
        <aside
          v-show="panel"
          class="absolute top-[72px] right-4 bottom-4 z-20 flex w-[540px] max-w-[calc(100%-32px)] flex-col overflow-hidden rounded-[18px] border border-line bg-paper shadow-pop"
        >
          <header class="flex h-14 shrink-0 items-center gap-2 border-b border-line px-5">
            <p class="text-[15px] font-semibold">{{ translating ? `Inhalte · ${langName}` : 'Inhalte' }}</p>
            <span class="text-[13px] text-ink-3">{{ elements.length }}</span>
            <span class="flex-1" />
            <button class="icon-btn" title="Schließen" @click="panel = false"><PhX :size="17" /></button>
          </header>
          <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
            <ElementsPanel
              ref="elementsPanel"
              :key="lang"
              v-model:elements="elements"
              v-model:translations="elementTranslations"
              :page-id="page.id"
              :lang="translating ? lang : null"
              :lang-name="langName"
              :focus-id="focusId"
              @dirty="dirtyCount = $event"
              @drafts="drafts = $event"
            />
          </div>
        </aside>
      </Transition>


      <!-- Ungespeicherte Änderungen: speichern bzw. direkt veröffentlichen -->
      <Transition
        enter-from-class="translate-y-4 opacity-0"
        leave-to-class="translate-y-4 opacity-0"
        enter-active-class="transition duration-200 ease-snap"
        leave-active-class="transition duration-150"
      >
        <div
          v-if="dirtyCount"
          class="absolute bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-[14px] border border-line bg-paper py-1.5 pr-1.5 pl-4 whitespace-nowrap shadow-pop"
          :class="panel && 'lg:-ml-[278px]'"
        >
          <span class="size-2 rounded-full bg-draft" />
          <span class="mr-2 text-[14px] font-medium">{{ dirtyCount === 1 ? '1 ungespeicherte Änderung' : `${dirtyCount} ungespeicherte Änderungen` }}</span>
          <button class="btn btn-ghost" :disabled="busy" @click="discardAll">Verwerfen</button>
          <template v-if="canPublish && page.status === 'draft'">
            <button class="btn" :disabled="busy" title="Speichern, Seite bleibt Entwurf (⌘S)" @click="save()">Speichern</button>
            <button class="btn btn-primary" :disabled="busy" @click="save(true)">
              <PhRocketLaunch :size="15" weight="fill" /> Speichern & veröffentlichen
            </button>
          </template>
          <button
            v-else
            class="btn btn-primary"
            :disabled="busy"
            :title="liveSave ? 'Die Seite ist live – Änderungen sind nach dem Speichern sofort sichtbar (⌘S)' : 'Speichern (⌘S)'"
            @click="save()"
          >
            <PhRocketLaunch v-if="liveSave" :size="15" weight="fill" />
            {{ liveSave ? 'Live speichern' : 'Speichern' }}
          </button>
        </div>
      </Transition>

      <p
        v-if="!panel && !dirtyCount"
        class="pointer-events-none absolute bottom-6 left-1/2 -translate-x-1/2 rounded-full bg-ink/80 px-4 py-2 text-[13px] whitespace-nowrap text-white shadow-pop"
      >
        <PhCursorText :size="15" class="-mt-0.5 mr-1 inline" /> Texte anklicken und direkt tippen · Klick aufs Element öffnet alle Felder
      </p>
    </div>
  </div>
</template>
