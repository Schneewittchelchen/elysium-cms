<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { PhArrowsClockwise, PhTrash } from '@phosphor-icons/vue';
import FieldWrap from '../FieldWrap.vue';
import ToggleSwitch from '../ToggleSwitch.vue';
import { errorMessage, fieldErrors, http } from '../../lib/api';
import { can } from '../../lib/session';
import { confirmDialog, slugify, toast } from '../../lib/ui';
import type { Page, PageTranslation } from '../../lib/types';

const props = defineProps<{ page: Page; lang: string; langName: string; translation: PageTranslation | null; path: string | null }>();
const emit = defineEmits<{ saved: [t: PageTranslation | null] }>();

const form = reactive({ title: '', slug: '', navTitle: '', seoTitle: '', seoDescription: '', published: false });
function reset() {
  const t = props.translation;
  Object.assign(form, {
    title: t?.title ?? props.page.title,
    slug: t?.slug ?? props.page.slug,
    navTitle: t?.meta.navTitle ?? '',
    seoTitle: t?.meta.seoTitle ?? '',
    seoDescription: t?.meta.seoDescription ?? '',
    published: t?.status === 'published',
  });
}
watch(() => [props.translation, props.lang], reset, { immediate: true });

const errors = ref<Record<string, string>>({});
const saving = ref(false);
const isNew = computed(() => !props.translation);

async function save() {
  saving.value = true;
  errors.value = {};
  try {
    const t = await http.put<PageTranslation>(`/api/admin/pages/${props.page.id}/translations/${props.lang}`, {
      title: form.title,
      slug: form.slug,
      status: form.published ? 'published' : 'draft',
      meta: { navTitle: form.navTitle || undefined, seoTitle: form.seoTitle || undefined, seoDescription: form.seoDescription || undefined },
    });
    emit('saved', t);
    toast.success(`Übersetzung (${props.langName}) gespeichert`);
  } catch (err) {
    errors.value = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    saving.value = false;
  }
}

async function remove() {
  const ok = await confirmDialog({
    title: 'Übersetzung entfernen?',
    message: `Titel, Slug und alle übersetzten Inhalte (${props.langName}) dieser Seite werden gelöscht. Danach gilt wieder die Standardsprache.`,
    confirmLabel: 'Entfernen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.del(`/api/admin/pages/${props.page.id}/translations/${props.lang}`);
    emit('saved', null);
    toast.success('Übersetzung entfernt');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
</script>

<template>
  <form class="flex flex-col gap-6" @submit.prevent="save">
    <div v-if="isNew" class="rounded-[12px] bg-brand-softer px-5 py-4 text-[14px] text-ink-2">
      Diese Seite ist noch nicht ins <strong>{{ langName }}</strong> übersetzt. Die Felder sind mit dem Original vorausgefüllt – ändere, was du
      brauchst, und speichere.
    </div>

    <section class="card flex flex-col gap-5 p-6">
      <FieldWrap :label="`Titel (${langName})`" required :error="errors.title">
        <input v-model="form.title" class="input min-h-11 text-[16px]" maxlength="200" />
      </FieldWrap>
      <FieldWrap label="URL-Segment" :error="errors.slug" :hint="path ? `Aktueller Pfad: ${path}` : undefined">
        <template #aside>
          <button type="button" class="inline-flex items-center gap-1 text-[13px] font-medium text-brand hover:underline" @click="form.slug = slugify(form.title)">
            <PhArrowsClockwise :size="12" /> aus Titel
          </button>
        </template>
        <div class="flex">
          <span class="addon">/{{ lang }}/…/</span>
          <input v-model="form.slug" class="input input-mono rounded-l-none" :disabled="page.isHome" />
        </div>
      </FieldWrap>
      <FieldWrap label="Navigationstitel">
        <input v-model="form.navTitle" class="input" :placeholder="form.title" maxlength="200" />
      </FieldWrap>
    </section>

    <section class="card flex flex-col gap-5 p-6">
      <FieldWrap label="SEO-Titel">
        <input v-model="form.seoTitle" class="input" :placeholder="form.title" maxlength="200" />
      </FieldWrap>
      <FieldWrap label="SEO-Beschreibung">
        <textarea v-model="form.seoDescription" class="textarea" rows="3" maxlength="500" />
      </FieldWrap>
    </section>

    <section class="card p-6">
      <ToggleSwitch
        v-model="form.published"
        :disabled="!can('pages.publish')"
        :label="`${langName} veröffentlichen`"
        description="Solange die Übersetzung nicht veröffentlicht ist, wird (je nach Einstellung) die Standardsprache ausgeliefert."
      />
    </section>

    <div class="flex items-center gap-2">
      <button v-if="!isNew && can('pages.publish')" type="button" class="btn btn-danger" @click="remove"><PhTrash :size="15" /> Übersetzung entfernen</button>
      <span class="flex-1" />
      <button class="btn btn-primary" :disabled="saving || !can('pages.edit')">{{ isNew ? 'Übersetzung anlegen' : 'Speichern' }}</button>
    </div>
  </form>
</template>
