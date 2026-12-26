<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  PhArrowDown,
  PhArrowUp,
  PhCaretDown,
  PhCaretUp,
  PhDotsThree,
  PhImage,
  PhCopy,
  PhCopySimple,
  PhCalendarBlank,
  PhGlobeHemisphereWest,
  PhSliders,
  PhStack,
  PhDotsSixVertical,
  PhEye,
  PhEyeSlash,
  PhTrash,
  PhWarning,
  PhSparkle,
  PhTranslate,
  PhArrowCounterClockwise,
  PhBookmarkSimple,
  PhLinkSimple,
} from '@phosphor-icons/vue';
import FieldForm from '../fields/FieldForm.vue';
import PopMenu from '../PopMenu.vue';
import ElementThumb from './ElementThumb.vue';
import EditorActions from './EditorActions.vue';
import ElementSettingsPanel from './ElementSettingsPanel.vue';
import { typeIcon } from '../../lib/icons';
import { ApiError, errorMessage, fieldErrors, http } from '../../lib/api';
import { clone, toast } from '../../lib/ui';
import { editorActionBusy, getMedia, typeByKey } from '../../lib/stores';
import { autoTranslate, canAutoTranslateElement } from '../../lib/translate';
import { confirmDialog } from '../../lib/ui';
import { summarize } from '../../lib/elementSummary';
import { thumbs } from '../../lib/elementThumbs';
import { blockById } from '../../lib/library';
import { can, session } from '../../lib/session';
import type { ContentType, Element, ElementSettings, FieldDef, Media } from '../../lib/types';

const props = defineProps<{
  element: Element;
  type: ContentType | undefined;
  editable: boolean;
  first: boolean;
  last: boolean;
  startOpen?: boolean;
  /** Miniatur aus dem echten Frontend unter der Zeile zeigen (Seitenansicht): Adresse der Seite und Stand */
  preview?: { path: string; revision: number } | null;
  /** Übersetzungsmodus: Sprache (null = Standardsprache) und vorhandene Übersetzung */
  lang?: string | null;
  langName?: string;
  translation?: Record<string, unknown> | null;
  /** Das Original wurde geändert, seit dieses Element übersetzt wurde */
  outdated?: boolean;
  /** Von außen öffnen (Klick in der Live-Vorschau) */
  focused?: boolean;
}>();
const emit = defineEmits<{
  saved: [element: Element];
  remove: [];
  move: [dir: -1 | 1];
  /** In die Zwischenablage */
  copy: [];
  /** Direkt dahinter verdoppeln */
  duplicate: [];
  /** Als Vorlage speichern bzw. zu einem globalen Block machen (der Name wird außen erfragt) */
  template: [];
  block: [];
  dirty: [dirty: boolean];
  dragstart: [e: DragEvent];
  /** Aktueller Entwurf für die Live-Vorschau */
  draft: [draft: { id: number; data: Record<string, unknown>; settings: ElementSettings; hidden: boolean } | null];
  translated: [data: Record<string, unknown> | null];
}>();

const translating = computed(() => !!props.lang);
/** Was gerade bearbeitet wird: Übersetzung (oder Kopie der Standardsprache als Startpunkt) bzw. Original */
const baseData = computed(() => (translating.value ? (props.translation ?? props.element.data) : props.element.data));

/** Globaler Block: Inhalt und Übersetzung kommen von dort und werden dort gepflegt */
const linked = computed(() => !!props.element.settings?.blockId);
const block = computed(() => blockById(props.element.settings?.blockId));
const canPublish = can('pages.publish');

const open = ref(props.startOpen ?? false);
const draft = ref<Record<string, unknown>>(clone(baseData.value));
const draftSettings = ref<ElementSettings>(clone(props.element.settings ?? {}));
const tab = ref<'content' | 'settings'>('content');
const errors = ref<Record<string, string>>({});
const saving = ref(false);

const dirty = computed(
  () =>
    JSON.stringify(draft.value) !== JSON.stringify(baseData.value) ||
    (!translating.value && JSON.stringify(draftSettings.value) !== JSON.stringify(props.element.settings ?? {})),
);

// Entwurf an die Live-Vorschau melden
watch(
  [draft, draftSettings, dirty],
  () => emit('draft', dirty.value ? { id: props.element.id, data: draft.value, settings: draftSettings.value, hidden: props.element.hidden } : null),
  { deep: true },
);

// Klick in der Vorschau öffnet das Element und scrollt hin
const root = ref<HTMLElement | null>(null);
watch(
  () => props.focused,
  (f) => {
    if (!f) return;
    open.value = true;
    requestAnimationFrame(() => root.value?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  },
);

/** Die Zeile des Elements: Titel, Auszug, erstes Bild – aus dem, was gerade im Formular steht */
const summary = computed(() => summarize(props.type?.fields ?? [], draft.value));
const thumb = ref<Media | null>(null);
watch(
  () => summary.value.mediaId,
  async (mediaId) => {
    const media = mediaId ? await getMedia(mediaId) : null;
    if (summary.value.mediaId === mediaId) thumb.value = media ?? null;
  },
  { immediate: true },
);
/** Miniatur nur eingeklappt, für sichtbare Elemente und solange das Frontend mitspielt */
const showThumb = computed(() => !!props.preview && !open.value && !!props.type && !props.element.hidden && !hiddenHere.value && thumbs.enabled && !thumbs.unavailable);
/** Gibt es unter dem Titel etwas zu melden? (sonst bleibt die Zeile zweizeilig) */
const badges = computed(() => linked.value || props.element.hidden || hints.value.length > 0 || translating.value || summary.value.missing.length > 0 || dirty.value);

/** Kurz-Hinweise im Kopf: geplant, abgelaufen, nur in bestimmten Umgebungen */
const hints = computed(() => {
  const s = props.element.settings ?? {};
  const out: { label: string; tone: string; icon: object }[] = [];
  const now = Date.now();
  if (s.visibleFrom && Date.parse(s.visibleFrom) > now) {
    out.push({ label: `ab ${new Date(s.visibleFrom).toLocaleDateString('de-DE')}`, tone: 'badge-draft', icon: PhCalendarBlank });
  }
  if (s.visibleUntil && Date.parse(s.visibleUntil) <= now) out.push({ label: 'abgelaufen', tone: 'badge-danger', icon: PhCalendarBlank });
  else if (s.visibleUntil) out.push({ label: `bis ${new Date(s.visibleUntil).toLocaleDateString('de-DE')}`, tone: '', icon: PhCalendarBlank });
  if (s.environments?.length) out.push({ label: `nur ${s.environments.join(', ')}`, tone: 'badge-brand', icon: PhGlobeHemisphereWest });
  if (s.languages?.length && !hiddenHere.value) {
    out.push({ label: `nur ${session.languages.filter((l) => s.languages!.includes(l.code)).map((l) => l.name).join(', ') || s.languages.join(', ')}`, tone: 'badge-brand', icon: PhTranslate });
  }
  return out;
});
watch(dirty, (d) => emit('dirty', d));
// Kommt von außen ein neuer Stand (Übersetzung geladen, KI hat übersetzt, neu geladen), übernimmt ihn der Entwurf –
// solange er noch dem bisherigen Stand entsprach. Nur wirklich Geändertes bleibt stehen (und gilt als ungespeichert).
watch(baseData, (data, old) => {
  if (JSON.stringify(draft.value) === JSON.stringify(old)) draft.value = clone(data);
});
watch(
  () => props.element.settings,
  (settings, old) => {
    if (JSON.stringify(draftSettings.value) === JSON.stringify(old ?? {})) draftSettings.value = clone(settings ?? {});
  },
);

// Die Verknüpfung mit einem globalen Block ist kein Entwurf: Sie entsteht und endet außerhalb des Formulars
watch(
  () => props.element.settings?.blockId,
  (id) => {
    const next = { ...draftSettings.value };
    if (id) next.blockId = id;
    else delete next.blockId;
    draftSettings.value = next;
  },
);

/**
 * Inline-Bearbeitung aus der Vorschau: setzt ein Textfeld im Entwurf.
 * Pfad wie im Frontend markiert: "headline", "items.0.question" (Repeater) oder
 * "left.<uid|index>.data.headline" (verschachtelte Elemente). Nur Text/Textarea.
 */
function applyEdit(path: string, value: string): boolean {
  if (linked.value) return false;
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const seg = path.split('.');
  let fields: FieldDef[] = props.type?.fields ?? [];
  let target: unknown = draft.value;
  for (let i = 0; i < seg.length; i++) {
    const f = fields.find((x) => x.key === seg[i]);
    if (!f || !isObj(target)) return false;
    if (i === seg.length - 1) {
      if (f.type !== 'text' && f.type !== 'textarea') return false;
      target[f.key] = f.type === 'text' ? value.replace(/\s*\n\s*/g, ' ') : value;
      return true;
    }
    if (f.type === 'richtext') return applyRichText(target, f.key, seg.slice(i + 1), value);
    const list = target[f.key];
    const ref = seg[++i] ?? '';
    if (!Array.isArray(list)) return false;
    const item: unknown = /^\d+$/.test(ref) ? list[Number(ref)] : list.find((x) => isObj(x) && x._uid === ref);
    if (!isObj(item)) return false;
    if (f.type === 'repeater') {
      fields = f.fields ?? [];
      target = item;
    } else if (f.type === 'blocks' && seg[++i] === 'data') {
      fields = typeByKey(String(item.type))?.fields ?? [];
      if (!isObj(item.data)) item.data = {};
      target = item.data;
    } else return false;
  }
  return false;
}

/**
 * Richtext inline: Pfad zeigt auf einen Textknoten im TipTap-JSON, z. B. ["content","2","content","0","content","1"].
 * Nur der Text wird ersetzt – Struktur und Formatierung (fett, Links …) bleiben erhalten.
 */
function applyRichText(target: Record<string, unknown>, key: string, path: string[], value: string): boolean {
  if (path.length === 0 || path.length % 2 !== 0) return false;
  const doc = clone(target[key]) as { content?: unknown[] } | null;
  let node: unknown = doc;
  for (let i = 0; i < path.length; i += 2) {
    if (path[i] !== 'content' || !/^\d+$/.test(path[i + 1] ?? '')) return false;
    const children = (node as { content?: unknown[] } | null)?.content;
    if (!Array.isArray(children)) return false;
    node = children[Number(path[i + 1])];
  }
  const text = node as { type?: string; text?: string } | undefined;
  if (!text || text.type !== 'text') return false;
  text.text = value.replace(/\s*\n\s*/g, ' ');
  target[key] = doc; // neue Referenz → der Richtext-Editor im Panel übernimmt die Änderung
  return true;
}

/** Jemand anderes hat inzwischen gespeichert: dessen Fassung + Name */
const conflict = ref<{ element?: Element; translation?: Record<string, unknown>; editor: string | null; self: boolean } | null>(null);

/** Hat inzwischen jemand anderes gespeichert? Dann beide Fassungen zur Wahl stellen */
function noteConflict(err: unknown): err is ApiError {
  if (!(err instanceof ApiError) || err.status !== 409) return false;
  const d = err.details as { element?: Element; translation?: Record<string, unknown>; editor?: string | null; self?: boolean } | undefined;
  if (d?.element || d?.translation) conflict.value = { element: d.element, translation: d.translation, editor: d.editor ?? null, self: !!d.self };
  open.value = true;
  return true;
}
/** Konflikterkennung: auf diesem Stand beruht das Ungespeicherte. Ohne Ungespeichertes gibt es nichts zu verlieren. */
const basedOn = () => (dirty.value && !translating.value ? { baseUpdatedAt: props.element.updatedAt } : {});

async function save(quiet = false, force = false): Promise<boolean> {
  saving.value = true;
  errors.value = {};
  // Was gerade abgeschickt wird – was währenddessen weitergetippt wird, bleibt stehen
  const sent = JSON.stringify(draft.value);
  const sentSettings = JSON.stringify(draftSettings.value);
  try {
    if (translating.value) {
      const res = await http.put<{ data: Record<string, unknown> }>(`/api/admin/elements/${props.element.id}/translations/${props.lang}`, {
        data: draft.value,
        // Konflikterkennung: auf dieser Fassung beruht die Bearbeitung
        ...(force ? {} : { base: props.translation ?? null }),
      });
      conflict.value = null;
      if (JSON.stringify(draft.value) === sent) draft.value = clone(res.data);
      emit('translated', res.data);
      if (!quiet) toast.success(`${props.type?.name ?? 'Element'} (${props.langName ?? props.lang}) gespeichert`);
      return true;
    }
    const el = await http.patch<Element>(`/api/admin/elements/${props.element.id}`, {
      data: draft.value,
      settings: draftSettings.value,
      // Konflikterkennung: auf diesem Stand beruht die Bearbeitung
      ...(force ? {} : { baseUpdatedAt: props.element.updatedAt }),
    });
    conflict.value = null;
    if (JSON.stringify(draft.value) === sent) draft.value = clone(el.data);
    if (JSON.stringify(draftSettings.value) === sentSettings) draftSettings.value = clone(el.settings ?? {});
    emit('saved', el);
    if (!quiet) toast.success(`${props.type?.name ?? 'Element'} gespeichert`);
    return true;
  } catch (err) {
    if (noteConflict(err)) {
      if (!quiet) toast.error(err.message);
      return false;
    }
    errors.value = fieldErrors(err);
    // Fehler sichtbar machen: Karte aufklappen
    open.value = true;
    tab.value = 'content';
    toast.error(`${props.type?.name ?? 'Element'}: ${errorMessage(err)}`);
    return false;
  } finally {
    saving.value = false;
  }
}

// ---------------------------------------------------------------- Nur in bestimmten Sprachen zeigen
/** In der Sprache, die gerade bearbeitet wird, ausgeblendet? */
const hiddenHere = computed(() => {
  const only = props.element.settings?.languages ?? [];
  return !!props.lang && only.length > 0 && !only.includes(props.lang);
});
/** Blendet das Element nur in dieser Sprache aus bzw. wieder ein – die anderen Sprachen bleiben, wie sie sind */
async function toggleLanguage() {
  if (!props.lang) return;
  const all = session.languages.map((l) => l.code);
  const only = props.element.settings?.languages?.length ? props.element.settings.languages : all;
  const next = hiddenHere.value ? [...only, props.lang] : only.filter((c) => c !== props.lang);
  if (!next.length) return void toast.error('In mindestens einer Sprache muss das Element sichtbar bleiben – sonst blende es ganz aus.');
  try {
    const el = await http.patch<Element>(`/api/admin/elements/${props.element.id}`, {
      settings: { ...(props.element.settings ?? {}), languages: all.every((c) => next.includes(c)) ? [] : next },
      ...basedOn(),
    });
    emit('saved', el);
    toast.success(hiddenHere.value ? `Erscheint wieder in ${props.langName ?? props.lang}` : `In ${props.langName ?? props.lang} ausgeblendet – gilt nach dem Veröffentlichen`);
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

// ---------------------------------------------------------------- Nur dieses Element von der KI übersetzen lassen
const canTranslateHere = computed(() => !!props.lang && !linked.value && !!props.type && can('pages.edit') && canAutoTranslateElement(props.lang));
const aiTranslating = ref(false);
async function translateWithAi() {
  const lang = props.lang;
  if (!lang || aiTranslating.value || editorActionBusy.value) return;
  if (dirty.value) return void toast.error('Bitte erst speichern – übersetzt wird der gespeicherte Stand.');
  if (props.translation) {
    const ok = await confirmDialog({ title: 'Element neu übersetzen?', message: `Die KI übersetzt dieses Element neu aus dem Original. Was bisher in ${props.langName ?? lang} steht, wird ersetzt.`, confirmLabel: 'Neu übersetzen' });
    if (!ok) return;
  }
  aiTranslating.value = true;
  try {
    const message = await autoTranslate(props.element.pageId, lang, props.element.id);
    // Die neue Übersetzung holen und nur diese Karte auffrischen – der Rest der Seite bleibt, wie er ist
    const res = await http.get<{ elements: Record<number, Record<string, unknown>> }>(`/api/admin/pages/${props.element.pageId}/translations/${lang}`);
    const data = res.elements[props.element.id];
    if (data) emit('translated', data);
    toast.success(message);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    aiTranslating.value = false;
  }
}

async function toggleHidden() {
  try {
    const el = await http.patch<Element>(`/api/admin/elements/${props.element.id}`, { hidden: !props.element.hidden, ...basedOn() });
    emit('saved', el);
  } catch (err) {
    noteConflict(err);
    toast.error(errorMessage(err));
  }
}

/** Vom globalen Block lösen: Das Element behält den Inhalt und wird wieder hier gepflegt */
async function detach() {
  try {
    const el = await http.patch<Element>(`/api/admin/elements/${props.element.id}`, { settings: { ...(props.element.settings ?? {}), blockId: null } });
    draft.value = clone(el.data);
    draftSettings.value = clone(el.settings ?? {});
    emit('saved', el);
    toast.success('Gelöst – das Element wird jetzt wieder auf dieser Seite gepflegt');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function removeTranslation() {
  try {
    await http.del(`/api/admin/elements/${props.element.id}/translations/${props.lang}`);
    emit('translated', null);
    draft.value = clone(props.element.data);
    toast.success('Übersetzung entfernt – es wird wieder der Originaltext ausgeliefert');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

/** Konflikt: die Fassung der anderen Person übernehmen (eigene Änderungen verwerfen) */
function takeTheirs() {
  if (!conflict.value) return;
  const { element: theirs, translation } = conflict.value;
  conflict.value = null;
  if (translation) {
    emit('translated', translation);
    draft.value = clone(translation);
  }
  if (!theirs) return;
  emit('saved', theirs);
  draft.value = clone(theirs.data);
  draftSettings.value = clone(theirs.settings ?? {});
}

function discard() {
  conflict.value = null;
  draft.value = clone(baseData.value);
  draftSettings.value = clone(props.element.settings ?? {});
  errors.value = {};
}

defineExpose({
  applyEdit,
  save,
  discard,
  dirty,
  /** Für das kleine Fenster im visuellen Editor: Felder des Typs und der Entwurf, an dem gerade gearbeitet wird */
  fields: () => props.type?.fields ?? [],
  typeName: () => props.type?.name ?? props.element.type,
  getDraft: () => draft.value,
  setDraft: (next: Record<string, unknown>) => {
    draft.value = next;
  },
  getSettings: () => draftSettings.value,
  setSettings: (next: ElementSettings) => {
    draftSettings.value = next;
  },
  isHidden: () => props.element.hidden,
  /** Globaler Block, zu dem das Element gehört (null = gewöhnliches Element) */
  blockId: () => props.element.settings?.blockId ?? null,
  blockName: () => block.value?.name ?? null,
  toggleHidden,
  getErrors: () => errors.value,
  /** Jemand anderes hat inzwischen gespeichert: wer, und die beiden Auswege */
  getConflict: () => (conflict.value ? { editor: conflict.value.editor, self: conflict.value.self } : null),
  takeTheirs,
  saveAnyway: () => save(false, true),
});
</script>

<template>
  <article
    ref="root"
    class="group/card rounded-[16px] border bg-surface transition-[border-color,box-shadow]"
    :class="[
      open ? 'border-line-strong shadow-float' : 'border-line shadow-card hover:border-line-strong',
      element.hidden && 'opacity-60',
      Object.keys(errors).length && 'border-danger/60',
    ]"
  >
    <!-- Eine Zeile je Element: woran man es erkennt, was fehlt – ein Klick klappt die Felder darunter auf -->
    <header class="flex min-h-[60px] cursor-pointer items-center gap-2.5 py-2 pr-2.5 pl-2" @click="open = !open">
      <span
        v-if="editable"
        class="grid h-8 w-6 shrink-0 cursor-grab pointer-coarse:hidden place-items-center rounded-[6px] text-ink-3 hover:bg-sunk hover:text-ink active:cursor-grabbing"
        draggable="true"
        title="Ziehen zum Sortieren"
        @click.stop
        @dragstart="emit('dragstart', $event)"
      >
        <PhDotsSixVertical :size="17" weight="bold" />
      </span>

      <span class="grid size-9 shrink-0 place-items-center rounded-[10px]" :class="type ? 'bg-brand-soft text-brand' : 'bg-draft-soft text-draft'">
        <component :is="type ? typeIcon(type.icon) : PhWarning" :size="18" weight="bold" />
      </span>

      <button type="button" class="min-w-0 flex-1 text-left focus-visible:ring-0" :aria-expanded="open" :aria-label="`${type?.name ?? 'Element'} ${open ? 'zuklappen' : 'bearbeiten'}`">
        <!-- Aufgeklappt stehen die Inhalte direkt darunter in den Feldern (oder in der Miniatur) – dann genügt der Name des Typs -->
        <span v-if="open || showThumb" class="block truncate text-[15px] leading-snug font-semibold text-ink">{{ type?.name ?? element.type }}</span>
        <template v-else>
          <span class="block truncate text-[15px] leading-snug" :class="summary.title ? 'font-semibold text-ink' : 'text-ink-3'">{{ summary.title || 'Noch leer' }}</span>
          <span class="block truncate text-[13px] leading-snug text-ink-3">
            <span class="font-medium text-ink-2">{{ type?.name ?? element.type }}</span><template v-if="summary.detail"> · {{ summary.detail }}</template>
          </span>
        </template>
        <!-- Nur wenn es etwas zu sagen gibt: versteckt, geplant, fehlende Pflichtfelder, ungespeichert -->
        <span v-if="badges" class="mt-1.5 flex flex-wrap gap-1.5">
          <span v-if="linked" class="badge badge-brand h-[22px]"><PhLinkSimple :size="12" /> Globaler Block<template v-if="block"> · {{ block.name }}</template></span>
          <span v-if="element.hidden" class="badge h-[22px]"><PhEyeSlash :size="12" /> versteckt</span>
          <span v-if="hiddenHere" class="badge h-[22px]"><PhEyeSlash :size="12" /> in {{ langName ?? lang }} ausgeblendet</span>
          <span v-if="translating && outdated && translation" class="badge badge-draft h-[22px]"><PhWarning :size="12" /> Original geändert</span>
          <span v-for="h in hints" :key="h.label" class="badge h-[22px]" :class="h.tone"><component :is="h.icon" :size="12" /> {{ h.label }}</span>
          <template v-if="translating">
            <span v-if="translation" class="badge badge-live h-[22px]"><PhTranslate :size="12" /> übersetzt</span>
            <span v-else class="badge badge-draft h-[22px]"><PhTranslate :size="12" /> nicht übersetzt</span>
          </template>
          <span v-if="summary.missing.length" class="badge badge-draft h-[22px]">Fehlt noch: {{ summary.missing.join(', ') }}</span>
          <span v-if="dirty" class="badge badge-draft h-[22px]">ungespeichert</span>
        </span>
      </button>

      <span v-if="summary.mediaId && !open && !showThumb" class="grid size-10 shrink-0 place-items-center overflow-hidden rounded-[8px] bg-sunk text-ink-3">
        <img v-if="thumb?.mime.startsWith('image/')" :src="thumb.url" :alt="thumb.alt" class="size-full object-cover" />
        <PhImage v-else :size="18" />
      </span>

      <PopMenu v-if="editable && !translating" :width="230">
        <template #trigger>
          <button class="icon-btn" aria-label="Aktionen für dieses Element" title="Aktionen"><PhDotsThree :size="18" weight="bold" /></button>
        </template>
        <button class="menu-item" :disabled="first" @click="emit('move', -1)"><PhArrowUp :size="16" /> Nach oben</button>
        <button class="menu-item" :disabled="last" @click="emit('move', 1)"><PhArrowDown :size="16" /> Nach unten</button>
        <button class="menu-item" title="Auf dieser oder einer anderen Seite einfügen" @click="emit('copy')"><PhCopy :size="16" /> Kopieren</button>
        <button class="menu-item" @click="emit('duplicate')"><PhCopySimple :size="16" /> Duplizieren</button>
        <button class="menu-item" title="Zum Wiederverwenden auf anderen Seiten" @click="emit('template')"><PhBookmarkSimple :size="16" /> Als Vorlage speichern</button>
        <button v-if="!linked && canPublish && type" class="menu-item" title="Einmal pflegen, auf vielen Seiten zeigen" @click="emit('block')"><PhLinkSimple :size="16" /> Als globalen Block</button>
        <button class="menu-item" @click="toggleHidden">
          <PhEyeSlash v-if="!element.hidden" :size="16" /><PhEye v-else :size="16" />
          {{ element.hidden ? 'Einblenden' : 'Ausblenden' }}
        </button>
        <div class="mx-1 my-[5px] h-px bg-line" />
        <button class="menu-item menu-item-danger" @click="emit('remove')"><PhTrash :size="16" /> Löschen</button>
      </PopMenu>
      <!-- In einer Übersetzung: dieses eine Element von der KI übersetzen lassen – sichtbar am Element, nicht im Menü versteckt -->
      <button
        v-if="translating && canTranslateHere"
        type="button"
        class="btn btn-sm btn-ai shrink-0"
        :class="aiTranslating && 'ai-working'"
        :disabled="aiTranslating || !!editorActionBusy"
        title="Nur dieses Element von der KI übersetzen lassen"
        @click.stop="translateWithAi"
      >
        <PhSparkle :size="15" weight="fill" class="ai-icon" /> {{ aiTranslating ? 'Übersetzt …' : 'Mit KI übersetzen' }}
      </button>
      <!-- In einer Übersetzung: dasselbe Menü, mit dem einen, was hier geht – nur für diese Sprache ein- und ausblenden -->
      <PopMenu v-if="editable && translating" :width="270">
        <template #trigger>
          <button class="icon-btn" aria-label="Aktionen für dieses Element" title="Aktionen"><PhDotsThree :size="18" weight="bold" /></button>
        </template>
        <button class="menu-item h-auto py-2" @click="toggleLanguage">
          <PhEye v-if="hiddenHere" :size="16" /><PhEyeSlash v-else :size="16" />
          <span class="min-w-0">
            <span class="block font-medium">{{ hiddenHere ? `In ${langName ?? lang} wieder zeigen` : `In ${langName ?? lang} ausblenden` }}</span>
            <span class="block text-[12px] leading-snug text-ink-3">Die anderen Sprachen bleiben, wie sie sind.</span>
          </span>
        </button>
      </PopMenu>
      <span class="icon-btn pointer-events-none" aria-hidden="true">
        <PhCaretUp v-if="open" :size="16" />
        <PhCaretDown v-else :size="16" />
      </span>
    </header>

    <!-- Eingeklappt, mit Vorschau: so stellt das Frontend dieses Element dar -->
    <button v-if="showThumb" type="button" class="block w-full overflow-hidden rounded-b-[15px] border-t border-line focus-visible:ring-0" tabindex="-1" aria-hidden="true" @click="open = true">
      <ElementThumb :page-id="element.pageId" :element-id="element.id" :path="preview!.path" :lang="lang ?? null" :revision="preview!.revision" />
    </button>

    <!-- Aufgeklappt: Formular -->
    <div v-if="open" class="border-t border-line">
      <div v-if="!type" class="m-5 flex gap-2.5 rounded-[10px] bg-draft-soft px-4 py-3 text-[14px] text-ink-2">
        <PhWarning :size="18" class="shrink-0 text-draft" />
        Der Inhaltstyp „{{ element.type }}“ existiert nicht mehr oder seine Extension ist deaktiviert. Das Element wird nicht ausgeliefert.
      </div>
      <template v-else>
        <nav v-if="!translating" class="flex gap-1 border-b border-line px-1.5 max-sm:overflow-x-auto max-sm:[scrollbar-width:none] sm:px-5" role="tablist">
          <button class="tab h-11" role="tab" :aria-selected="tab === 'content'" @click="tab = 'content'"><PhStack :size="16" /> Inhalt</button>
          <button class="tab h-11" role="tab" :aria-selected="tab === 'settings'" @click="tab = 'settings'">
            <PhSliders :size="16" /> Einstellungen
            <span v-if="hints.length" class="size-1.5 rounded-full bg-brand" />
          </button>
          <!-- Aktionen von Extensions für dieses Element (z. B. „Mit KI füllen“) – beschriftet, direkt neben den Reitern -->
          <EditorActions v-if="editable && !linked" target="element" labeled :page-id="element.pageId" :element-id="element.id" :unsaved="dirty" />
        </nav>
        <div v-if="translating" class="flex items-center gap-2 border-b border-line bg-brand-softer px-4 py-2.5 sm:px-7 text-[13.5px] text-ink-2">
          <PhTranslate :size="15" class="text-brand" />
          {{ translation ? `Übersetzung ${langName ?? lang}` : `Neue Übersetzung ${langName ?? lang} – vorausgefüllt mit dem Original` }}
          <span class="flex-1" />
          <button v-if="translation" type="button" class="inline-flex items-center gap-1 font-medium text-danger hover:underline" @click="removeTranslation">
            <PhArrowCounterClockwise :size="13" /> Übersetzung entfernen
          </button>
        </div>
        <!-- Das Original wurde nach dem Übersetzen geändert: prüfen und bestätigen – oder oben neu übersetzen lassen -->
        <div v-if="translating && outdated && translation" class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-draft-soft px-4 py-3 sm:px-7 text-[14px] text-ink-2">
          <PhWarning :size="17" class="shrink-0 text-draft" />
          <span class="min-w-[min(100%,200px)] flex-1">Das Original wurde nach dieser Übersetzung geändert. Prüfe, ob sie noch passt.</span>
          <button type="button" class="btn btn-sm" :disabled="saving" @click="save()">Passt noch</button>
        </div>
        <div v-if="conflict" class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-draft-soft px-4 py-3.5 sm:px-7 text-[14px]">
          <PhWarning :size="18" class="shrink-0 text-draft" />
          <span class="min-w-[min(100%,200px)] flex-1">
            <template v-if="conflict.self">Du hast dieses Element an anderer Stelle gespeichert (z. B. in einem anderen Tab), während es hier offen war.</template>
            <template v-else><strong>{{ conflict.editor ?? 'Jemand anderes' }}</strong> hat dieses Element gespeichert, während du es bearbeitet hast.</template>
          </span>
          <button type="button" class="btn btn-sm" @click="takeTheirs">{{ conflict.self ? 'Gespeicherte Fassung laden' : 'Deren Fassung laden' }}</button>
          <button type="button" class="btn btn-sm btn-danger" :disabled="saving" @click="save(false, true)">Meine trotzdem speichern</button>
        </div>
        <div v-if="linked && (tab === 'content' || translating)" class="px-4 py-5 sm:px-7 sm:py-6 text-[14.5px] leading-relaxed text-ink-2">
          <p>
            <strong class="text-ink">Globaler Block<template v-if="block"> „{{ block.name }}“</template>.</strong>
            Sein Inhalt wird an einer Stelle gepflegt und erscheint auf jeder Seite, die ihn zeigt – Änderungen sind sofort überall sichtbar.
          </p>
          <div class="mt-4 flex flex-wrap gap-2">
            <RouterLink v-if="canPublish" class="btn btn-sm hover:no-underline" :to="`/library?tab=blocks&block=${element.settings.blockId}`"><PhLinkSimple :size="15" /> Block bearbeiten</RouterLink>
            <button v-if="editable && !translating" type="button" class="btn btn-ghost btn-sm" title="Das Element behält den Inhalt und wird wieder auf dieser Seite gepflegt" @click="detach">Vom Block lösen</button>
          </div>
        </div>
        <fieldset v-else-if="tab === 'content' || translating" class="px-4 py-5 sm:px-7 sm:py-7" :disabled="!editable">
          <FieldForm v-model="draft" :fields="type.fields" :errors="errors" />
        </fieldset>
        <ElementSettingsPanel
          v-else
          v-model="draftSettings"
          :hidden="element.hidden"
          :errors="errors"
          :disabled="!editable"
          @toggle-hidden="toggleHidden"
        />
        <footer v-if="editable" class="flex items-center gap-2 rounded-b-[16px] border-t border-line bg-surface-2 px-4 py-3.5 sm:px-7">
          <span class="font-mono text-[12px] text-ink-3">#{{ element.id }} · {{ type.key }}</span>
          <span class="flex-1" />
          <button class="btn btn-ghost btn-sm" :disabled="!dirty || saving" @click="discard">Verwerfen</button>
          <button class="btn btn-primary btn-sm" :disabled="!dirty || saving" @click="save()">
            <span v-if="saving" class="size-3 animate-spin rounded-full border-2 border-current border-r-transparent" />
            Speichern
          </button>
        </footer>
      </template>
    </div>
  </article>
</template>
