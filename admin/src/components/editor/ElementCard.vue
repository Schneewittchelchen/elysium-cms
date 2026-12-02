<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  PhArrowDown,
  PhArrowUp,
  PhCaretUp,
  PhCopy,
  PhCopySimple,
  PhCalendarBlank,
  PhGlobeHemisphereWest,
  PhSliders,
  PhStack,
  PhDotsSixVertical,
  PhEye,
  PhEyeSlash,
  PhPencilSimple,
  PhTrash,
  PhWarning,
  PhTranslate,
  PhArrowCounterClockwise,
} from '@phosphor-icons/vue';
import FieldForm from '../fields/FieldForm.vue';
import ElementPreview from './ElementPreview.vue';
import EditorActions from './EditorActions.vue';
import ElementSettingsPanel from './ElementSettingsPanel.vue';
import { typeIcon } from '../../lib/icons';
import { ApiError, errorMessage, fieldErrors, http } from '../../lib/api';
import { clone, toast } from '../../lib/ui';
import { typeByKey } from '../../lib/stores';
import type { ContentType, Element, ElementSettings, FieldDef } from '../../lib/types';

const props = defineProps<{
  element: Element;
  type: ContentType | undefined;
  editable: boolean;
  first: boolean;
  last: boolean;
  startOpen?: boolean;
  /** Übersetzungsmodus: Sprache (null = Standardsprache) und vorhandene Übersetzung */
  lang?: string | null;
  langName?: string;
  translation?: Record<string, unknown> | null;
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
  dirty: [dirty: boolean];
  dragstart: [e: DragEvent];
  /** Aktueller Entwurf für die Live-Vorschau */
  draft: [draft: { id: number; data: Record<string, unknown>; settings: ElementSettings; hidden: boolean } | null];
  translated: [data: Record<string, unknown> | null];
}>();

const translating = computed(() => !!props.lang);
/** Was gerade bearbeitet wird: Übersetzung (oder Kopie der Standardsprache als Startpunkt) bzw. Original */
const baseData = computed(() => (translating.value ? (props.translation ?? props.element.data) : props.element.data));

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
  return out;
});
watch(dirty, (d) => emit('dirty', d));
watch(baseData, (data) => {
  if (!dirty.value) draft.value = clone(data);
});
watch(
  () => props.element.settings,
  (settings) => {
    if (!dirty.value) draftSettings.value = clone(settings ?? {});
  },
);

/**
 * Inline-Bearbeitung aus der Vorschau: setzt ein Textfeld im Entwurf.
 * Pfad wie im Frontend markiert: "headline", "items.0.question" (Repeater) oder
 * "left.<uid|index>.data.headline" (verschachtelte Elemente). Nur Text/Textarea.
 */
function applyEdit(path: string, value: string): boolean {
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
const conflict = ref<{ element: Element; editor: string | null; self: boolean } | null>(null);

async function save(quiet = false, force = false): Promise<boolean> {
  saving.value = true;
  errors.value = {};
  try {
    if (translating.value) {
      const res = await http.put<{ data: Record<string, unknown> }>(`/api/admin/elements/${props.element.id}/translations/${props.lang}`, { data: draft.value });
      draft.value = clone(res.data);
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
    draft.value = clone(el.data);
    draftSettings.value = clone(el.settings ?? {});
    emit('saved', el);
    if (!quiet) toast.success(`${props.type?.name ?? 'Element'} gespeichert`);
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      const d = err.details as { element?: Element; editor?: string | null; self?: boolean } | undefined;
      if (d?.element) conflict.value = { element: d.element, editor: d.editor ?? null, self: !!d.self };
      open.value = true;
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

async function toggleHidden() {
  try {
    const el = await http.patch<Element>(`/api/admin/elements/${props.element.id}`, { hidden: !props.element.hidden });
    emit('saved', el);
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
  const theirs = conflict.value.element;
  conflict.value = null;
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

defineExpose({ applyEdit, save, discard, dirty });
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
    <!-- Kopfzeile: Typ + Aktionen -->
    <header class="flex h-12 items-center gap-2 pr-2.5 pl-2">
      <span
        v-if="editable"
        class="grid h-8 w-6 cursor-grab place-items-center rounded-[6px] text-ink-3 opacity-50 transition-opacity group-hover/card:opacity-100 hover:bg-sunk hover:text-ink active:cursor-grabbing"
        draggable="true"
        title="Ziehen zum Sortieren"
        @dragstart="emit('dragstart', $event)"
      >
        <PhDotsSixVertical :size="17" weight="bold" />
      </span>

      <span class="grid size-7 shrink-0 place-items-center rounded-[8px]" :class="type ? 'bg-brand-soft text-brand' : 'bg-draft-soft text-draft'">
        <component :is="type ? typeIcon(type.icon) : PhWarning" :size="15" weight="bold" />
      </span>
      <span class="text-[13.5px] font-medium text-ink-2">{{ type?.name ?? element.type }}</span>
      <span v-if="element.hidden" class="badge h-[22px]"><PhEyeSlash :size="12" /> versteckt</span>
      <span v-for="h in hints" :key="h.label" class="badge h-[22px]" :class="h.tone"><component :is="h.icon" :size="12" /> {{ h.label }}</span>
      <template v-if="translating">
        <span v-if="translation" class="badge badge-live h-[22px]"><PhTranslate :size="12" /> übersetzt</span>
        <span v-else class="badge badge-draft h-[22px]"><PhTranslate :size="12" /> nicht übersetzt</span>
      </template>
      <span v-if="dirty" class="badge badge-draft h-[22px]">ungespeichert</span>

      <span class="flex-1" />

      <div
        v-if="editable && !translating"
        class="flex items-center gap-0.5 transition-opacity focus-within:opacity-100 group-hover/card:opacity-100"
        :class="open ? 'opacity-100' : 'opacity-0'"
      >
        <button class="icon-btn icon-btn-sm" :disabled="first" title="Nach oben" @click="emit('move', -1)"><PhArrowUp :size="15" /></button>
        <button class="icon-btn icon-btn-sm" :disabled="last" title="Nach unten" @click="emit('move', 1)"><PhArrowDown :size="15" /></button>
        <button class="icon-btn icon-btn-sm" title="Kopieren – auf dieser oder einer anderen Seite einfügen" @click="emit('copy')"><PhCopy :size="15" /></button>
        <button class="icon-btn icon-btn-sm" title="Duplizieren" @click="emit('duplicate')"><PhCopySimple :size="15" /></button>
        <button class="icon-btn icon-btn-sm" :title="element.hidden ? 'Einblenden' : 'Ausblenden'" @click="toggleHidden">
          <PhEyeSlash v-if="!element.hidden" :size="15" />
          <PhEye v-else :size="15" />
        </button>
        <button class="icon-btn icon-btn-sm icon-btn-danger" title="Löschen" @click="emit('remove')"><PhTrash :size="15" /></button>
      </div>
      <button v-if="open" class="icon-btn icon-btn-sm" title="Zuklappen" @click="open = false"><PhCaretUp :size="15" /></button>
    </header>

    <!-- Eingeklappt: Inhaltsvorschau, Klick öffnet den Editor -->
    <button
      v-if="!open"
      type="button"
      class="relative block w-full rounded-b-[16px] px-6 pt-1 pb-5 text-left"
      :aria-label="`${type?.name ?? 'Element'} bearbeiten`"
      @click="open = true"
    >
      <template v-if="type">
        <ElementPreview :fields="type.fields" :data="translating ? (translation ?? element.data) : element.data" />
        <p v-if="translating && !translation" class="mt-2 text-[13px] text-ink-3">Zeigt den Originaltext – solange nicht übersetzt, wird dieser ausgeliefert.</p>
      </template>
      <p v-else class="text-[14px] text-ink-3">Inhaltstyp „{{ element.type }}“ ist nicht verfügbar.</p>
      <span
        class="absolute right-4 bottom-4 inline-flex items-center gap-1.5 rounded-full bg-ink px-3 py-1.5 text-[12.5px] font-medium text-surface opacity-0 shadow-float transition-opacity group-hover/card:opacity-100"
      >
        <PhPencilSimple :size="13" /> Bearbeiten
      </span>
    </button>

    <!-- Aufgeklappt: Formular -->
    <div v-else class="border-t border-line">
      <div v-if="!type" class="m-5 flex gap-2.5 rounded-[10px] bg-draft-soft px-4 py-3 text-[14px] text-ink-2">
        <PhWarning :size="18" class="shrink-0 text-draft" />
        Der Inhaltstyp „{{ element.type }}“ existiert nicht mehr oder seine Extension ist deaktiviert. Das Element wird nicht ausgeliefert.
      </div>
      <template v-else>
        <nav v-if="!translating" class="flex gap-1 border-b border-line px-5" role="tablist">
          <button class="tab h-11" role="tab" :aria-selected="tab === 'content'" @click="tab = 'content'"><PhStack :size="16" /> Inhalt</button>
          <button class="tab h-11" role="tab" :aria-selected="tab === 'settings'" @click="tab = 'settings'">
            <PhSliders :size="16" /> Einstellungen
            <span v-if="hints.length" class="size-1.5 rounded-full bg-brand" />
          </button>
          <!-- Aktionen von Extensions für dieses Element (z. B. „Mit KI füllen“) – beschriftet, direkt neben den Reitern -->
          <EditorActions v-if="editable" target="element" labeled :page-id="element.pageId" :element-id="element.id" :unsaved="dirty" />
        </nav>
        <div v-if="translating" class="flex items-center gap-2 border-b border-line bg-brand-softer px-7 py-2.5 text-[13.5px] text-ink-2">
          <PhTranslate :size="15" class="text-brand" />
          {{ translation ? `Übersetzung ${langName ?? lang}` : `Neue Übersetzung ${langName ?? lang} – vorausgefüllt mit dem Original` }}
          <span class="flex-1" />
          <button v-if="translation" type="button" class="inline-flex items-center gap-1 font-medium text-danger hover:underline" @click="removeTranslation">
            <PhArrowCounterClockwise :size="13" /> Übersetzung entfernen
          </button>
        </div>
        <div v-if="conflict" class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-draft-soft px-7 py-3.5 text-[14px]">
          <PhWarning :size="18" class="shrink-0 text-draft" />
          <span class="min-w-0 flex-1">
            <template v-if="conflict.self">Du hast dieses Element an anderer Stelle gespeichert (z. B. in einem anderen Tab), während es hier offen war.</template>
            <template v-else><strong>{{ conflict.editor ?? 'Jemand anderes' }}</strong> hat dieses Element gespeichert, während du es bearbeitet hast.</template>
          </span>
          <button type="button" class="btn btn-sm" @click="takeTheirs">{{ conflict.self ? 'Gespeicherte Fassung laden' : 'Deren Fassung laden' }}</button>
          <button type="button" class="btn btn-sm btn-danger" :disabled="saving" @click="save(false, true)">Meine trotzdem speichern</button>
        </div>
        <fieldset v-if="tab === 'content' || translating" class="px-7 py-7" :disabled="!editable">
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
        <footer v-if="editable" class="flex items-center gap-2 rounded-b-[16px] border-t border-line bg-surface-2 px-7 py-3.5">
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
