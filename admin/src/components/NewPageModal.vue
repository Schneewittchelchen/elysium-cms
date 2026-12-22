<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { PhFileText, PhFolderSimple, PhLinkSimple } from '@phosphor-icons/vue';
import Modal from './Modal.vue';
import FieldWrap from './FieldWrap.vue';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { pageStore } from '../lib/stores';
import { library, loadLibrary } from '../lib/library';
import { slugify, toast } from '../lib/ui';
import type { Page, PageKind } from '../lib/types';

const props = defineProps<{ open: boolean; parentId: number | null; index?: number }>();
const emit = defineEmits<{ close: []; created: [page: Page] }>();

const title = ref('');
const kind = ref<PageKind>('page');
const busy = ref(false);
const errors = ref<Record<string, string>>({});
/** Vorlage, deren Inhalt die neue Seite gleich bekommt (0 = leer anfangen) */
const templateId = ref(0);
const pageTemplates = computed(() => library.templates.filter((t) => t.kind === 'page'));

watch(
  () => props.open,
  (open) => {
    if (open) {
      title.value = '';
      kind.value = 'page';
      errors.value = {};
      templateId.value = 0;
      loadLibrary(true).catch(() => null);
    }
  },
);

const parent = computed(() => pageStore.pages.find((p) => p.id === props.parentId) ?? null);
const previewPath = computed(() => {
  const base = parent.value ? (parent.value.path === '/' ? '' : parent.value.path) : '';
  return `${base}/${slugify(title.value || 'neue-seite')}`;
});

const kinds = [
  { value: 'page' as const, label: 'Seite', icon: PhFileText, text: 'Normale Seite mit Inhalten' },
  { value: 'folder' as const, label: 'Ordner', icon: PhFolderSimple, text: 'Nur zum Gruppieren, nicht abrufbar' },
  { value: 'link' as const, label: 'Link', icon: PhLinkSimple, text: 'Verweist auf eine andere URL' },
];

async function create() {
  busy.value = true;
  errors.value = {};
  try {
    const page = await http.post<Page>('/api/admin/pages', {
      title: title.value,
      parentId: props.parentId,
      kind: kind.value,
      index: props.index,
    });
    if (kind.value === 'page' && templateId.value) {
      // Die Seite steht schon – scheitert nur die Vorlage, bleibt sie leer und sagt es
      await http.post(`/api/admin/pages/${page.id}/elements/from-template`, { templateId: templateId.value }).catch((err) => toast.error(`Vorlage nicht eingefügt: ${errorMessage(err)}`));
    }
    emit('created', page);
  } catch (err) {
    errors.value = fieldErrors(err);
    if (!Object.keys(errors.value).length) toast.error(errorMessage(err));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Modal :open="open" title="Neue Seite" :subtitle="parent ? `unter „${parent.title}“` : 'auf oberster Ebene'" @close="emit('close')">
    <form id="new-page" class="flex flex-col gap-5" @submit.prevent="create">
      <FieldWrap label="Titel" for="np-title" required :error="errors.title">
        <input id="np-title" v-model="title" class="input min-h-11 text-[16px]" autofocus required maxlength="200" />
      </FieldWrap>

      <div class="grid gap-2 sm:grid-cols-3">
        <button
          v-for="k in kinds"
          :key="k.value"
          type="button"
          class="flex items-start gap-x-3 gap-y-1.5 rounded-md sm:flex-col border p-3 text-left transition-colors"
          :class="kind === k.value ? 'border-brand bg-brand-softer ring-1 ring-brand' : 'border-line hover:border-line-strong'"
          :aria-pressed="kind === k.value"
          @click="kind = k.value"
        >
          <component :is="k.icon" :size="20" :weight="kind === k.value ? 'fill' : 'regular'"  class="shrink-0" :class="kind === k.value ? 'text-brand' : 'text-ink-2'" />
          <span class="min-w-0">
            <span class="block text-[14.5px] font-semibold">{{ k.label }}</span>
            <span class="mt-0.5 block text-[12.5px] leading-snug text-ink-3">{{ k.text }}</span>
          </span>
        </button>
      </div>

      <FieldWrap v-if="kind === 'page' && pageTemplates.length" label="Inhalt" for="np-template">
        <select id="np-template" v-model="templateId" class="select">
          <option :value="0">Leer anfangen</option>
          <option v-for="t in pageTemplates" :key="t.id" :value="t.id">Vorlage: {{ t.name }}</option>
        </select>
      </FieldWrap>

      <p class="rounded-sm bg-sunk px-3 py-2 font-mono text-[13px] text-ink-2">
        <span class="text-ink-3">Pfad&nbsp;</span>{{ previewPath }}
      </p>
      <p v-if="errors.slug || errors._" class="text-xs text-danger">{{ errors.slug || errors._ }}</p>
    </form>
    <template #footer>
      <button class="btn" @click="emit('close')">Abbrechen</button>
      <button class="btn btn-primary" form="new-page" :disabled="busy || !title.trim()">Anlegen</button>
    </template>
  </Modal>
</template>
