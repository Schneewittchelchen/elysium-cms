<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { EditorContent, Extension, useEditor } from '@tiptap/vue-3';
import StarterKit from '@tiptap/starter-kit';
import { Placeholder } from '@tiptap/extensions';
import {
  PhArrowClockwise,
  PhArrowCounterClockwise,
  PhLinkSimple,
  PhListBullets,
  PhListNumbers,
  PhQuotes,
  PhTextAlignCenter,
  PhTextAlignLeft,
  PhTextAlignRight,
  PhTextB,
  PhTextHTwo,
  PhTextHThree,
  PhTextItalic,
  PhTextStrikethrough,
  PhTextUnderline,
  PhCheck,
  PhLinkBreak,
  PhFileText,
  PhGlobeSimple, PhEnvelopeSimple, PhPhone,
} from '@phosphor-icons/vue';
import { addressInput, isAddress, kindOf, shownAddress, toAddress, type AddressKind } from '../../lib/links';
import PageSelect from '../PageSelect.vue';
import { loadPages, pageStore } from '../../lib/stores';

const props = defineProps<{ modelValue: unknown; invalid?: boolean; placeholder?: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();

let lastEmitted = JSON.stringify(props.modelValue ?? null);

// Ausrichtung als Attribut von Absatz und Überschrift; der Server lässt nur „center“ und „end“ zu, Anfang ist der Standard
type Align = 'center' | 'end' | null;
const TextAlign = Extension.create({
  name: 'textAlign',
  addGlobalAttributes: () => [
    {
      types: ['paragraph', 'heading'],
      attributes: {
        textAlign: {
          default: null,
          parseHTML: (el) => ({ center: 'center', right: 'end', end: 'end' })[el.style.textAlign] ?? null,
          renderHTML: ({ textAlign }) => (textAlign === 'center' || textAlign === 'end' ? { style: `text-align: ${textAlign}` } : {}),
        },
      },
    },
  ],
});
const setAlign = (textAlign: Align) => editor.value?.chain().focus().updateAttributes('paragraph', { textAlign }).updateAttributes('heading', { textAlign }).run();
const isAlign = (textAlign: Align) => !!editor.value?.isActive({ textAlign });

const editor = useEditor({
  content: (props.modelValue as object) ?? '',
  extensions: [
    StarterKit.configure({
      heading: { levels: [2, 3, 4] },
      // Neuer Tab nur, wenn so gewählt (TipTap öffnet Links sonst immer in einem neuen Tab)
      link: { openOnClick: false, autolink: true, protocols: ['mailto', 'tel'], HTMLAttributes: { target: null } },
    }),
    TextAlign,
    Placeholder.configure({ placeholder: props.placeholder || 'Text eingeben …' }),
  ],
  editorProps: { attributes: { class: 'prose-editor' } },
  onUpdate: ({ editor }) => {
    if (onlyTrailingParagraph()) return;
    const value = editor.isEmpty ? null : editor.getJSON();
    lastEmitted = JSON.stringify(value);
    emit('update:modelValue', value);
  },
});

/**
 * Nach dem Speichern kommt derselbe Text in der Schreibweise des Servers zurück (ohne leere Attribute). Er wird nicht
 * neu geladen – sonst spränge der Cursor mitten im Schreiben ans Ende.
 */
function sameContent(value: unknown): boolean {
  try {
    return !!value && !!editor.value?.schema.nodeFromJSON(value).eq(editor.value.state.doc);
  } catch {
    return false; // enthält etwas, das der Editor nicht kennt – dann entscheidet setContent
  }
}

/** Endet ein Text mit Liste, Überschrift oder Zitat, hängt der Editor beim Hineinklicken einen leeren Absatz an – das ist keine Änderung */
function onlyTrailingParagraph(): boolean {
  const doc = editor.value?.state.doc;
  const last = doc?.lastChild;
  if (!doc || !last || doc.childCount < 2 || last.type.name !== 'paragraph' || last.childCount) return false;
  try {
    return !!props.modelValue && doc.type.schema.nodeFromJSON(props.modelValue).eq(doc.cut(0, doc.content.size - last.nodeSize));
  } catch {
    return false;
  }
}

// Externe Änderungen (z. B. „Verwerfen“) übernehmen
watch(
  () => props.modelValue,
  (value) => {
    const json = JSON.stringify(value ?? null);
    if (json !== lastEmitted && editor.value) {
      lastEmitted = json;
      if (sameContent(value)) return;
      editor.value.commands.setContent((value as object) ?? '', { emitUpdate: false });
    }
  },
);

onBeforeUnmount(() => editor.value?.destroy());

/*
 * Die Werkzeugleiste bleibt beim Scrollen oben stehen – unter der festen Kopfzeile des Editors (Seite, Eintrag),
 * falls es eine gibt. Deren Höhe ändert sich mit der Fensterbreite, deshalb wird sie beobachtet.
 */
const root = ref<HTMLElement>();
const stickyTop = ref(0);
let headerObserver: ResizeObserver | null = null;
onMounted(() => {
  // Ohne Bearbeitungsrecht ist das Formular gesperrt – ein `fieldset` allein sperrt den Editor nicht
  if (root.value?.closest('fieldset[disabled]')) editor.value?.setEditable(false);
  let scroller = root.value?.parentElement ?? null;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  const header = scroller?.querySelector<HTMLElement>(':scope > header.sticky');
  if (!header) return;
  headerObserver = new ResizeObserver(() => (stickyTop.value = getComputedStyle(header).position === 'sticky' ? header.offsetHeight : 0));
  headerObserver.observe(header);
});
onBeforeUnmount(() => headerObserver?.disconnect());

// Link-Eingabe inline statt Browser-Prompt: eine Seite aus dem Seitenbaum oder eine Adresse – wie beim Feld „Link“
const linkOpen = ref(false);
const linkMode = ref<'page' | AddressKind>('page');
const linkUrl = ref('');
const linkPageId = ref<number | null>(null);
const linkNewTab = ref(false);
const linkError = ref('');
watch([linkUrl, linkMode, linkOpen], () => (linkError.value = ''));
/**
 * Seite zu einer Adresse wie „/kitten“ – Links auf Seiten stehen im Text mit ihrem Pfad. Mit Sprungmarke oder Parametern
 * („/kontakt#anfahrt“) bleibt es eine Adresse: Die Auswahl einer Seite könnte sie nicht zeigen und verlöre sie.
 */
const pageOfPath = (href: string) => (href.startsWith('/') ? (pageStore.pages.find((p) => p.kind !== 'folder' && p.path === href) ?? null) : null);
async function openLink() {
  if (!pageStore.loaded) await loadPages().catch(() => undefined);
  const attrs = editor.value?.getAttributes('link') ?? {};
  const href = typeof attrs.href === 'string' ? attrs.href : '';
  const page = pageOfPath(href);
  linkMode.value = !href || page ? 'page' : kindOf(href);
  linkPageId.value = page?.id ?? null;
  linkUrl.value = page ? '' : shownAddress(href);
  linkNewTab.value = attrs.target === '_blank';
  linkOpen.value = true;
}
const linkTarget = computed(() => {
  if (linkMode.value === 'page') return pageStore.pages.find((p) => p.id === linkPageId.value)?.path ?? '';
  const url = linkUrl.value.trim();
  if (!url) return '';
  if (linkMode.value !== 'url') return toAddress(linkMode.value, url);
  return /^(https?:\/\/|mailto:|tel:|\/|#)/i.test(url) ? url : `https://${url}`;
});
function applyLink() {
  const href = linkTarget.value;
  if (href && !/^(mailto|tel):$/.test(href) && !isAddress(href)) {
    linkError.value = linkMode.value === 'phone' ? 'Telefonnummer: nur Ziffern, +, Leerzeichen, Klammern, / und -' : linkMode.value === 'email' ? 'E-Mail-Adresse ohne Leerzeichen angeben' : 'Diese Adresse ist ungültig.';
    return;
  }
  const chain = editor.value!.chain().focus().extendMarkRange('link');
  if (!href || /^(mailto|tel):$/.test(href)) chain.unsetLink().run();
  else chain.setLink({ href, target: linkNewTab.value && (linkMode.value === 'page' || linkMode.value === 'url') ? '_blank' : null }).run();
  linkOpen.value = false;
}
function removeLink() {
  editor.value!.chain().focus().extendMarkRange('link').unsetLink().run();
  linkOpen.value = false;
}
function selectPage(id: number | null) {
  linkPageId.value = id;
  if (id !== null) applyLink();
}
const linkModes = [
  { value: 'page' as const, label: 'Seite', icon: PhFileText },
  { value: 'url' as const, label: 'URL', icon: PhGlobeSimple },
  { value: 'email' as const, label: 'E-Mail', icon: PhEnvelopeSimple },
  { value: 'phone' as const, label: 'Telefon', icon: PhPhone },
];

type Btn = { icon: object; label: string; run: () => void; active?: () => boolean };
const groups: Btn[][] = [
  [
    { icon: PhTextB, label: 'Fett', run: () => editor.value?.chain().focus().toggleBold().run(), active: () => !!editor.value?.isActive('bold') },
    { icon: PhTextItalic, label: 'Kursiv', run: () => editor.value?.chain().focus().toggleItalic().run(), active: () => !!editor.value?.isActive('italic') },
    { icon: PhTextUnderline, label: 'Unterstrichen', run: () => editor.value?.chain().focus().toggleUnderline().run(), active: () => !!editor.value?.isActive('underline') },
    { icon: PhTextStrikethrough, label: 'Durchgestrichen', run: () => editor.value?.chain().focus().toggleStrike().run(), active: () => !!editor.value?.isActive('strike') },
  ],
  [
    { icon: PhTextHTwo, label: 'Überschrift 2', run: () => editor.value?.chain().focus().toggleHeading({ level: 2 }).run(), active: () => !!editor.value?.isActive('heading', { level: 2 }) },
    { icon: PhTextHThree, label: 'Überschrift 3', run: () => editor.value?.chain().focus().toggleHeading({ level: 3 }).run(), active: () => !!editor.value?.isActive('heading', { level: 3 }) },
    { icon: PhListBullets, label: 'Liste', run: () => editor.value?.chain().focus().toggleBulletList().run(), active: () => !!editor.value?.isActive('bulletList') },
    { icon: PhListNumbers, label: 'Nummerierte Liste', run: () => editor.value?.chain().focus().toggleOrderedList().run(), active: () => !!editor.value?.isActive('orderedList') },
    { icon: PhQuotes, label: 'Zitat', run: () => editor.value?.chain().focus().toggleBlockquote().run(), active: () => !!editor.value?.isActive('blockquote') },
  ],
  [
    { icon: PhTextAlignLeft, label: 'Linksbündig', run: () => setAlign(null), active: () => isAlign(null) },
    { icon: PhTextAlignCenter, label: 'Zentriert', run: () => setAlign('center'), active: () => isAlign('center') },
    { icon: PhTextAlignRight, label: 'Rechtsbündig', run: () => setAlign('end'), active: () => isAlign('end') },
  ],
  [{ icon: PhLinkSimple, label: 'Link', run: openLink, active: () => !!editor.value?.isActive('link') }],
  [
    { icon: PhArrowCounterClockwise, label: 'Rückgängig', run: () => editor.value?.chain().focus().undo().run() },
    { icon: PhArrowClockwise, label: 'Wiederholen', run: () => editor.value?.chain().focus().redo().run() },
  ],
];
</script>

<template>
  <div
    ref="root"
    class="rounded-sm border bg-surface transition-[border-color,box-shadow] focus-within:border-brand focus-within:ring-3 focus-within:ring-brand/25"
    :class="invalid ? 'border-danger' : 'border-line-strong hover:border-ink-3'"
  >
    <div class="sticky z-10 rounded-t-[inherit]" :style="{ top: `${stickyTop}px` }">
      <div class="flex flex-wrap items-center gap-0.5 rounded-t-[inherit] border-b border-line bg-surface-2 px-1.5 py-1">
        <template v-for="(group, gi) in groups" :key="gi">
          <span v-if="gi > 0" class="mx-1 h-4 w-px bg-line" />
          <button
            v-for="b in group"
            :key="b.label"
            type="button"
            class="grid size-7 place-items-center pointer-coarse:size-9 rounded-xs transition-colors"
            :class="b.active?.() ? 'bg-brand-soft text-brand' : 'text-ink-2 hover:bg-sunk hover:text-ink'"
            :title="b.label"
            :aria-label="b.label"
            :aria-pressed="b.active?.() ?? undefined"
            @mousedown.prevent
            @click="b.run"
          >
            <component :is="b.icon" :size="16" :weight="b.active?.() ? 'bold' : 'regular'" />
          </button>
        </template>
      </div>
      <div v-if="linkOpen" class="flex flex-wrap items-center gap-2 border-b border-line bg-brand-softer px-2 py-1.5">
        <div class="seg h-auto flex-wrap">
          <button v-for="m in linkModes" :key="m.value" type="button" class="seg-item h-8" :aria-pressed="linkMode === m.value" @click="linkMode = m.value">
            <component :is="m.icon" :size="14" /> {{ m.label }}
          </button>
        </div>
        <PageSelect v-if="linkMode === 'page'" class="min-w-[min(100%,220px)] flex-1" :model-value="linkPageId" title="Seite verlinken" @update:model-value="selectPage" />
        <input
          v-else
          v-model="linkUrl"
          class="input input-mono min-h-8 min-w-[min(100%,220px)] flex-1 py-1"
          :type="addressInput[linkMode].type"
          :placeholder="addressInput[linkMode].placeholder"
          autofocus
          @keydown.enter.prevent="applyLink"
          @keydown.esc="linkOpen = false"
        />
        <label v-if="linkMode === 'page' || linkMode === 'url'" class="inline-flex items-center gap-2 text-[13px] text-ink-2">
          <input v-model="linkNewTab" type="checkbox" class="size-[15px] accent-brand" />
          In neuem Tab
        </label>
        <button type="button" class="icon-btn" title="Übernehmen" @click="applyLink"><PhCheck :size="16" /></button>
        <button type="button" class="icon-btn" title="Link entfernen" @click="removeLink"><PhLinkBreak :size="16" /></button>
        <p v-if="linkError" class="w-full text-[13px] text-danger" role="alert">{{ linkError }}</p>
      </div>
    </div>
    <EditorContent :editor="editor" />
  </div>
</template>
