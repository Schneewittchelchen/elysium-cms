<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { EditorContent, useEditor } from '@tiptap/vue-3';
import StarterKit from '@tiptap/starter-kit';
import { Placeholder } from '@tiptap/extensions';
import {
  PhArrowClockwise,
  PhArrowCounterClockwise,
  PhLinkSimple,
  PhListBullets,
  PhListNumbers,
  PhQuotes,
  PhTextB,
  PhTextHTwo,
  PhTextHThree,
  PhTextItalic,
  PhTextStrikethrough,
  PhTextUnderline,
  PhCheck,
  PhLinkBreak,
} from '@phosphor-icons/vue';

const props = defineProps<{ modelValue: unknown; invalid?: boolean; placeholder?: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>();

let lastEmitted = JSON.stringify(props.modelValue ?? null);

const editor = useEditor({
  content: (props.modelValue as object) ?? '',
  extensions: [
    StarterKit.configure({
      heading: { levels: [2, 3, 4] },
      link: { openOnClick: false, autolink: true, protocols: ['mailto', 'tel'] },
    }),
    Placeholder.configure({ placeholder: props.placeholder || 'Text eingeben …' }),
  ],
  editorProps: { attributes: { class: 'prose-editor' } },
  onUpdate: ({ editor }) => {
    const value = editor.isEmpty ? null : editor.getJSON();
    lastEmitted = JSON.stringify(value);
    emit('update:modelValue', value);
  },
});

// Externe Änderungen (z. B. „Verwerfen“) übernehmen
watch(
  () => props.modelValue,
  (value) => {
    const json = JSON.stringify(value ?? null);
    if (json !== lastEmitted && editor.value) {
      lastEmitted = json;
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
  let scroller = root.value?.parentElement ?? null;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  const header = scroller?.querySelector<HTMLElement>(':scope > header.sticky');
  if (!header) return;
  headerObserver = new ResizeObserver(() => (stickyTop.value = header.offsetHeight));
  headerObserver.observe(header);
});
onBeforeUnmount(() => headerObserver?.disconnect());

// Link-Eingabe inline statt Browser-Prompt
const linkOpen = ref(false);
const linkUrl = ref('');
function openLink() {
  linkUrl.value = (editor.value?.getAttributes('link').href as string) ?? '';
  linkOpen.value = true;
}
function applyLink() {
  const url = linkUrl.value.trim();
  const chain = editor.value!.chain().focus().extendMarkRange('link');
  if (!url) chain.unsetLink().run();
  else if (/^(https?:\/\/|mailto:|tel:|\/|#)/i.test(url)) chain.setLink({ href: url }).run();
  else chain.setLink({ href: `https://${url}` }).run();
  linkOpen.value = false;
}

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
            class="grid size-7 place-items-center rounded-xs transition-colors"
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
      <div v-if="linkOpen" class="flex items-center gap-1.5 border-b border-line bg-brand-softer px-2 py-1.5">
        <input
          v-model="linkUrl"
          class="input input-mono min-h-8 py-1"
          placeholder="https://… oder /pfad"
          autofocus
          @keydown.enter.prevent="applyLink"
          @keydown.esc="linkOpen = false"
        />
        <button type="button" class="icon-btn" title="Übernehmen" @click="applyLink"><PhCheck :size="16" /></button>
        <button type="button" class="icon-btn" title="Link entfernen" @click="(linkUrl = ''), applyLink()"><PhLinkBreak :size="16" /></button>
      </div>
    </div>
    <EditorContent :editor="editor" />
  </div>
</template>
