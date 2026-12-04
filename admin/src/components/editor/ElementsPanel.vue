<script setup lang="ts">
import { computed, onMounted, reactive, ref, type ComponentPublicInstance } from 'vue';
import { PhClipboardText, PhPlus, PhStack } from '@phosphor-icons/vue';
import ElementCard from './ElementCard.vue';
import TypePicker from './TypePicker.vue';
import InsertRail from './InsertRail.vue';
import EmptyState from '../EmptyState.vue';
import NameModal from '../NameModal.vue';
import { loadLibrary } from '../../lib/library';
import { errorMessage, http } from '../../lib/api';
import { typeByKey } from '../../lib/stores';
import { can } from '../../lib/session';
import { confirmDialog, toast } from '../../lib/ui';
import { clearClipboard, clipboard, copyElements, forgetElements } from '../../lib/clipboard';
import { setThumbnails, thumbFrontend, thumbs } from '../../lib/elementThumbs';
import ToggleSwitch from '../ToggleSwitch.vue';
import type { ContentType, Element, ElementSettings, FieldDef, GlobalBlock, Template } from '../../lib/types';

export type ElementDraft = { id: number; data: Record<string, unknown>; settings: ElementSettings; hidden: boolean };

const props = defineProps<{
  pageId: number;
  elements: Element[];
  /** Übersetzungsmodus */
  lang?: string | null;
  langName?: string;
  translations?: Record<number, Record<string, unknown>>;
  /** Elemente, deren Original nach dem Übersetzen geändert wurde */
  outdated?: number[];
  /** Element, das in der Live-Vorschau angeklickt wurde */
  focusId?: number | null;
  /** Neue Elemente mit Platzhaltertexten anlegen (visueller Editor: sofort sichtbar und dort überschreibbar) */
  placeholders?: boolean;
  /** Seitenansicht: Miniaturen aus dem echten Frontend anbieten – dafür die Adresse der Seite */
  previewPath?: string | null;
}>();
const emit = defineEmits<{
  'update:elements': [elements: Element[]];
  'update:translations': [value: Record<number, Record<string, unknown>>];
  'update:outdated': [ids: number[]];
  dirty: [count: number];
  drafts: [drafts: ElementDraft[]];
  /** Inhalt wurde gespeichert (Element geändert, angelegt, gelöscht, verschoben) */
  changed: [];
  /** Neues Element angelegt */
  created: [id: number];
}>();

const editable = can('pages.edit');
/** Struktur (anlegen, sortieren, löschen) wird nur in der Standardsprache bearbeitet */
const structural = computed(() => editable && !props.lang);

// Entwürfe aller Karten sammeln → Live-Vorschau
const drafts = reactive(new Map<number, ElementDraft>());
function onDraft(id: number, d: ElementDraft | null) {
  if (d) drafts.set(id, d);
  else drafts.delete(id);
  emit('drafts', [...drafts.values()]);
}

function onTranslated(id: number, data: Record<string, unknown> | null) {
  const next = { ...(props.translations ?? {}) };
  if (data) next[id] = data;
  else delete next[id];
  emit('update:translations', next);
  // Gespeichert oder entfernt: Die Übersetzung ist wieder am Original ausgerichtet
  if (props.outdated?.includes(id)) emit('update:outdated', props.outdated.filter((x) => x !== id));
  revision.value++;
  emit('changed');
}
const picker = ref<{ open: boolean; index: number }>({ open: false, index: 0 });
const justCreated = ref<number | null>(null);

// Ungespeicherte Änderungen zählen (für den Hinweis beim Verlassen)
const dirtySet = reactive(new Set<number>());
function onDirty(id: number, dirty: boolean) {
  if (dirty) dirtySet.add(id);
  else dirtySet.delete(id);
  emit('dirty', dirtySet.size);
}

// Karten-Instanzen – für Inline-Bearbeitung aus der Vorschau und „alles speichern“
type CardApi = {
  applyEdit(path: string, value: string): boolean;
  save(quiet?: boolean): Promise<boolean>;
  discard(): void;
  dirty: boolean;
  fields(): FieldDef[];
  typeName(): string;
  getDraft(): Record<string, unknown>;
  setDraft(next: Record<string, unknown>): void;
  getSettings(): ElementSettings;
  setSettings(next: ElementSettings): void;
  isHidden(): boolean;
  blockId(): number | null;
  blockName(): string | null;
  toggleHidden(): Promise<void>;
  getErrors(): Record<string, string>;
  getConflict(): { editor: string | null; self: boolean } | null;
  takeTheirs(): void;
  saveAnyway(): Promise<boolean>;
};
export type ElementQuickApi = CardApi;
const cards = new Map<number, CardApi>();
function setCard(id: number, c: Element | ComponentPublicInstance | null) {
  if (c) cards.set(id, c as unknown as CardApi);
  else cards.delete(id);
}

defineExpose({
  /** Text aus der Vorschau übernehmen; false = Feld nicht inline bearbeitbar */
  applyEdit(id: number, path: string, value: string): boolean {
    return editable && !!cards.get(id)?.applyEdit(path, value);
  },
  /** Alle geänderten Elemente speichern; gibt die Anzahl fehlgeschlagener zurück */
  async saveAll(): Promise<number> {
    let failed = 0;
    for (const id of [...dirtySet]) if (!(await cards.get(id)?.save(true))) failed++;
    return failed;
  },
  discardAll() {
    for (const id of [...dirtySet]) cards.get(id)?.discard();
  },
  /** Für das kleine Fenster im visuellen Editor: Zugriff auf den Entwurf eines Elements (null = nicht bearbeitbar) */
  quick(id: number): CardApi | null {
    return (editable && cards.get(id)) || null;
  },
  /** Wie saveAll, nennt aber die Elemente, bei denen es nicht geklappt hat */
  async saveAllDetailed(): Promise<number[]> {
    const failed: number[] = [];
    for (const id of [...dirtySet]) if (!(await cards.get(id)?.save(true))) failed.push(id);
    return failed;
  },
  /** Aus der Vorschau: Auswahl der Typen öffnen, das neue Element kommt an diese Stelle */
  insertAt(index: number) {
    if (structural.value) picker.value = { open: true, index: Math.min(Math.max(index, 0), props.elements.length) };
  },
  /** Aus der Vorschau: Element verschieben, duplizieren oder löschen */
  act(id: number, action: 'up' | 'down' | 'duplicate' | 'remove') {
    const i = props.elements.findIndex((e) => e.id === id);
    const el = props.elements[i];
    if (!el || !structural.value) return;
    if (action === 'up' && i > 0) void moveTo(el, i - 1);
    else if (action === 'down' && i < props.elements.length - 1) void moveTo(el, i + 1);
    else if (action === 'duplicate') void duplicate(el, i);
    else if (action === 'remove') void remove(el);
  },
});

/**
 * Zählt bei jedem gespeicherten Stand hoch – die Miniaturen holen sich dann den neuen. Beginnt bei jedem Aufbau der
 * Liste mit einem frischen Wert: Nach „Mit KI übersetzen“ oder dem Neuladen zeigt die Vorschau sonst den alten Stand.
 */
const revision = ref(Date.now());
const thumb = computed(() => (props.previewPath ? { path: props.previewPath, revision: revision.value } : null));
const thumbsOn = computed({ get: () => thumbs.enabled, set: setThumbnails });

function replace(el: Element) {
  emit('update:elements', props.elements.map((e) => (e.id === el.id ? el : e)));
  revision.value++;
  emit('changed');
}

async function add(type: ContentType) {
  const index = picker.value.index;
  picker.value.open = false;
  try {
    const el = await http.post<Element>(`/api/admin/pages/${props.pageId}/elements`, { type: type.key, index, placeholders: props.placeholders || undefined });
    const next = [...props.elements];
    next.splice(index, 0, el);
    justCreated.value = el.id;
    emit('update:elements', next);
    emit('changed');
    emit('created', el.id);
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

// ---------------------------------------------------------------- Vorlagen & globale Blöcke
onMounted(() => loadLibrary().catch(() => null));

async function addTemplate(template: Template) {
  const index = picker.value.index;
  picker.value.open = false;
  try {
    const res = await http.post<{ elements: Element[]; skipped: number }>(`/api/admin/pages/${props.pageId}/elements/from-template`, { templateId: template.id, index });
    const next = [...props.elements];
    next.splice(index, 0, ...res.elements);
    emit('update:elements', next);
    emit('changed');
    if (res.elements[0]) emit('created', res.elements[0].id);
    toast.success(res.skipped ? `Vorlage eingefügt – ${res.skipped} Element(e) übersprungen, weil es ihren Inhaltstyp nicht mehr gibt` : 'Vorlage eingefügt');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function addBlock(block: GlobalBlock) {
  const index = picker.value.index;
  picker.value.open = false;
  try {
    const el = await http.post<Element>(`/api/admin/pages/${props.pageId}/elements/from-block`, { blockId: block.id, index });
    const next = [...props.elements];
    next.splice(index, 0, el);
    emit('update:elements', next);
    emit('changed');
    emit('created', el.id);
    void loadLibrary(true).catch(() => null);
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

/** Ein Element als Vorlage speichern oder zu einem globalen Block machen – beides fragt nur nach einem Namen */
const naming = ref<{ kind: 'template' | 'block'; el: Element } | null>(null);
const namingBusy = ref(false);
function askName(kind: 'template' | 'block', el: Element) {
  if (dirtySet.has(el.id)) return toast.error('Speichere das Element zuerst – übernommen wird der gespeicherte Stand.');
  naming.value = { kind, el };
}
async function saveNamed(name: string) {
  if (!naming.value) return;
  const { kind, el } = naming.value;
  namingBusy.value = true;
  try {
    if (kind === 'template') {
      await http.post('/api/admin/templates', { name, pageId: props.pageId, elementIds: [el.id] });
      toast.success('Als Vorlage gespeichert – einfügbar überall, wo du Elemente hinzufügst');
    } else {
      const block = await http.post<GlobalBlock>('/api/admin/blocks', { name, elementId: el.id });
      emit('update:elements', props.elements.map((e) => (e.id === el.id ? { ...e, settings: { ...e.settings, blockId: block.id } } : e)));
      emit('changed');
      toast.success('Globaler Block angelegt – füge ihn auf weiteren Seiten über „Element hinzufügen“ ein');
    }
    naming.value = null;
    await loadLibrary(true).catch(() => null);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    namingBusy.value = false;
  }
}

// ---------------------------------------------------------------- Kopieren & Einfügen

/** Kurzer Name für die Zwischenablage: Typ + erster Text */
function labelOf(el: Element) {
  const type = typeByKey(el.type);
  const text = type?.fields.map((f) => (f.type === 'text' ? el.data[f.key] : null)).find((v) => typeof v === 'string' && v.trim()) as string | undefined;
  return text ? `${type?.name ?? el.type} · ${text.trim().slice(0, 60)}` : (type?.name ?? el.type);
}

function copy(el: Element) {
  copyElements([{ id: el.id, type: el.type, label: labelOf(el), pageId: props.pageId }]);
  toast.success(
    dirtySet.has(el.id)
      ? 'Kopiert (gespeicherter Stand) – über „Einfügen“ auf jeder Seite einfügbar'
      : 'Kopiert – über „Einfügen“ auf dieser oder jeder anderen Seite einfügbar',
  );
}

const pasting = ref(false);
async function insertCopies(ids: number[], index: number) {
  pasting.value = true;
  try {
    const created = await http.post<Element[]>(`/api/admin/pages/${props.pageId}/elements/copy`, { elementIds: ids, index });
    const next = [...props.elements];
    next.splice(index, 0, ...created);
    emit('update:elements', next);
    emit('changed');
    return created;
  } catch (err) {
    toast.error(errorMessage(err));
    return null;
  } finally {
    pasting.value = false;
  }
}

async function duplicate(el: Element, i: number) {
  if (await insertCopies([el.id], i + 1)) toast.success('Dupliziert');
}

async function paste(index: number) {
  const created = await insertCopies(clipboard.items.map((c) => c.id), index);
  if (created) toast.success(created.length === 1 ? 'Eingefügt' : `${created.length} Elemente eingefügt`);
}

const clipLabel = computed(() => (clipboard.items.length === 1 ? clipboard.items[0]!.label : `${clipboard.items.length} Elemente`));

async function remove(el: Element) {
  const ok = await confirmDialog({
    title: 'Element löschen?',
    message: `„${typeByKey(el.type)?.name ?? el.type}“ wird von dieser Seite entfernt.`,
    confirmLabel: 'Löschen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.del(`/api/admin/elements/${el.id}`);
    onDirty(el.id, false);
    forgetElements([el.id]);
    emit('update:elements', props.elements.filter((e) => e.id !== el.id));
    emit('changed');
    toast.success('Element gelöscht');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function moveTo(el: Element, index: number) {
  const before = props.elements;
  const next = before.filter((e) => e.id !== el.id);
  next.splice(index, 0, el);
  emit('update:elements', next); // optimistisch
  try {
    await http.post(`/api/admin/elements/${el.id}/move`, { index });
    emit('changed');
  } catch (err) {
    emit('update:elements', before);
    toast.error(errorMessage(err));
  }
}

// Drag & Drop zum Sortieren
const drag = reactive({ id: null as number | null, over: null as number | null, after: false });

function onDragStart(el: Element, e: DragEvent) {
  drag.id = el.id;
  e.dataTransfer!.effectAllowed = 'move';
  e.dataTransfer!.setData('text/plain', String(el.id));
  const card = (e.target as HTMLElement).closest('article');
  if (card) e.dataTransfer!.setDragImage(card, 24, 24);
}

function onDragOver(el: Element, e: DragEvent) {
  if (drag.id === null) return;
  e.preventDefault();
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  drag.over = el.id;
  drag.after = e.clientY > rect.top + rect.height / 2;
}

function onDrop() {
  const dragged = props.elements.find((e) => e.id === drag.id);
  if (dragged && drag.over !== null && drag.over !== dragged.id) {
    const rest = props.elements.filter((e) => e.id !== dragged.id);
    const target = rest.findIndex((e) => e.id === drag.over);
    moveTo(dragged, target + (drag.after ? 1 : 0));
  }
  drag.id = drag.over = null;
}
</script>

<template>
  <div>
    <EmptyState
      v-if="elements.length === 0"
      :icon="PhStack"
      title="Diese Seite hat noch keine Inhalte"
      text="Content-Elemente sind die Bausteine einer Seite – z. B. Hero, Text oder FAQ. Die Typen definierst du unter „Typen“."
    >
      <div v-if="structural" class="flex flex-wrap justify-center gap-2">
        <button class="btn btn-primary" @click="picker = { open: true, index: 0 }">
          <PhPlus :size="15" weight="bold" /> Erstes Element hinzufügen
        </button>
        <button v-if="clipboard.items.length" class="btn" :disabled="pasting" :title="clipLabel" @click="paste(0)">
          <PhClipboardText :size="15" /> Einfügen
        </button>
      </div>
    </EmptyState>

    <!-- Seitenansicht: Miniaturen aus dem Frontend ein- und ausschalten -->
    <div v-if="previewPath && elements.length" class="flex items-center justify-end gap-3 pt-1 pb-2 text-[13.5px] text-ink-3">
      <span v-if="thumbs.enabled && thumbs.unavailable">„{{ thumbFrontend.name }}“ antwortet nicht – ohne Vorschau.</span>
      <ToggleSwitch v-model="thumbsOn" :label="`Vorschau aus dem Frontend „${thumbFrontend.name}“`" />
    </div>
    <ol v-if="elements.length" class="flex flex-col" @dragend="drag.id = drag.over = null">
      <li v-for="(el, i) in elements" :key="el.id" class="relative" @dragover="onDragOver(el, $event)" @drop.prevent="onDrop">
        <!-- Einfügen zwischen Elementen (derselbe gestrichelte Button steht auch nach dem letzten Element) -->
        <InsertRail
          v-if="structural"
          :clip-label="clipboard.items.length ? clipLabel : null"
          :pasting="pasting"
          @add="picker = { open: true, index: i }"
          @paste="paste(i)"
        />
        <div v-else class="h-4" />

        <span
          v-if="drag.over === el.id && drag.id !== el.id"
          class="pointer-events-none absolute inset-x-0 z-10 h-[3px] rounded-full bg-brand"
          :class="drag.after ? '-bottom-2' : 'top-[61px]'"
        />
        <ElementCard
          :ref="(c) => setCard(el.id, c as ComponentPublicInstance | null)"
          :element="el"
          :type="typeByKey(el.type)"
          :editable="editable"
          :lang="lang"
          :lang-name="langName"
          :translation="lang ? (translations?.[el.id] ?? null) : null"
          :outdated="!!lang && !!outdated?.includes(el.id)"
          :focused="focusId === el.id"
          :first="i === 0"
          :last="i === elements.length - 1"
          :start-open="el.id === justCreated"
          :preview="thumb"
          :class="drag.id === el.id && 'opacity-40'"
          @saved="replace"
          @remove="remove(el)"
          @move="moveTo(el, i + $event)"
          @copy="copy(el)"
          @duplicate="duplicate(el, i)"
          @template="askName('template', el)"
          @block="askName('block', el)"
          @dirty="onDirty(el.id, $event)"
          @draft="onDraft(el.id, $event)"
          @translated="onTranslated(el.id, $event)"
          @dragstart="onDragStart(el, $event)"
        />
      </li>
    </ol>

    <!-- Am Ende: derselbe Button wie zwischen den Elementen (hier lässt sich auch die Zwischenablage leeren) -->
    <InsertRail
      v-if="structural && elements.length"
      :clip-label="clipboard.items.length ? clipLabel : null"
      :pasting="pasting"
      clearable
      @add="picker = { open: true, index: elements.length }"
      @paste="paste(elements.length)"
      @clear="clearClipboard"
    />

    <TypePicker :open="picker.open" library @close="picker.open = false" @pick="add" @template="addTemplate" @block="addBlock" />
    <NameModal
      :open="!!naming"
      :title="naming?.kind === 'block' ? 'Als globalen Block speichern' : 'Als Vorlage speichern'"
      :subtitle="naming?.kind === 'block' ? 'Der Inhalt wird danach an einer Stelle gepflegt und lässt sich auf weiteren Seiten einfügen.' : 'Eine Vorlage fügt später eigenständige Kopien ein.'"
      :initial="naming ? labelOf(naming.el).slice(0, 120) : ''"
      :busy="namingBusy"
      @close="naming = null"
      @submit="saveNamed"
    />
  </div>
</template>
