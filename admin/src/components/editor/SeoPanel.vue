<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import FieldWrap from '../FieldWrap.vue';
import ToggleSwitch from '../ToggleSwitch.vue';
import MediaInput from '../fields/MediaInput.vue';
import { errorMessage, fieldErrors, http } from '../../lib/api';
import { session, can } from '../../lib/session';
import { useSavedForm } from '../../lib/savedForm';
import { toast } from '../../lib/ui';
import type { Page } from '../../lib/types';

const props = defineProps<{ page: Page }>();
const emit = defineEmits<{ saved: [page: Page] }>();

const form = reactive({ seoTitle: '', seoDescription: '', noIndex: false, ogImage: null as number | null });
const { reset, saving: whileSaving } = useSavedForm(
  form,
  () => ({
    seoTitle: props.page.meta.seoTitle ?? '',
    seoDescription: props.page.meta.seoDescription ?? '',
    noIndex: props.page.meta.noIndex ?? false,
    ogImage: props.page.meta.ogImage ?? null,
  }),
  () => dirty.value,
);

const errors = ref<Record<string, string>>({});
const saving = ref(false);
const dirty = computed(
  () =>
    form.seoTitle !== (props.page.meta.seoTitle ?? '') ||
    form.seoDescription !== (props.page.meta.seoDescription ?? '') ||
    form.noIndex !== (props.page.meta.noIndex ?? false) ||
    form.ogImage !== (props.page.meta.ogImage ?? null),
);

const previewTitle = computed(() => form.seoTitle || props.page.title);
const previewDesc = computed(() => form.seoDescription || 'Keine Beschreibung hinterlegt – Suchmaschinen wählen dann selbst einen Ausschnitt.');

async function save() {
  saving.value = true;
  errors.value = {};
  try {
    const saved = props.page.meta;
    // Nur, was hier geändert wurde – alles andere hat vielleicht inzwischen jemand anderes gespeichert
    const meta = {
      ...(form.seoTitle !== (saved.seoTitle ?? '') ? { seoTitle: form.seoTitle } : {}),
      ...(form.seoDescription !== (saved.seoDescription ?? '') ? { seoDescription: form.seoDescription } : {}),
      ...(form.noIndex !== (saved.noIndex ?? false) ? { noIndex: form.noIndex } : {}),
      ...(form.ogImage !== (saved.ogImage ?? null) ? { ogImage: form.ogImage } : {}),
    };
    await whileSaving(async () => emit('saved', await http.patch<Page>(`/api/admin/pages/${props.page.id}`, { meta })));
    toast.success('SEO gespeichert');
  } catch (err) {
    errors.value = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    saving.value = false;
  }
}
defineExpose({ save, dirty });
</script>

<template>
  <form class="flex flex-col gap-6" @submit.prevent="save">
    <section class="card p-6">
      <p class="eyebrow mb-3">Vorschau in Suchergebnissen</p>
      <div class="max-w-[600px] rounded-md border border-line bg-surface-2 px-4 py-3.5">
        <p class="truncate text-[13.5px] text-ink-3">{{ session.siteName }} › {{ page.path === '/' ? '' : page.path.slice(1).replaceAll('/', ' › ') }}</p>
        <p class="mt-0.5 truncate text-[19px] leading-snug text-[#1a4fbf] dark:text-[#8ab4f8]">{{ previewTitle }}</p>
        <p class="mt-1 line-clamp-2 text-[14.5px] text-ink-2">{{ previewDesc }}</p>
      </div>
    </section>

    <section class="card flex flex-col gap-5 p-6">
      <FieldWrap label="SEO-Titel" for="seo-title" :error="errors['meta.seoTitle']" hint="Leer = Seitentitel. Ideal: 50–60 Zeichen.">
        <template #aside>
          <span class="font-mono text-[12px]" :class="form.seoTitle.length > 60 ? 'text-draft' : 'text-ink-3'">{{ form.seoTitle.length }}/60</span>
        </template>
        <input id="seo-title" v-model="form.seoTitle" class="input" :placeholder="page.title" maxlength="200" />
      </FieldWrap>
      <FieldWrap label="Beschreibung" for="seo-desc" :error="errors['meta.seoDescription']" hint="Ideal: 120–160 Zeichen.">
        <template #aside>
          <span class="font-mono text-[12px]" :class="form.seoDescription.length > 160 ? 'text-draft' : 'text-ink-3'">{{ form.seoDescription.length }}/160</span>
        </template>
        <textarea id="seo-desc" v-model="form.seoDescription" class="textarea" rows="3" maxlength="500" />
      </FieldWrap>
      <FieldWrap label="Social-Media-Bild" hint="Wird beim Teilen (Open Graph) angezeigt. Empfohlen: 1200×630.">
        <MediaInput v-model="form.ogImage" />
      </FieldWrap>
      <ToggleSwitch v-model="form.noIndex" label="Nicht indexieren" description="Gibt noIndex: true aus – dein Frontend setzt dann robots=noindex." />
    </section>

    <div class="flex flex-wrap justify-end gap-2">
      <button type="button" class="btn btn-ghost" :disabled="!dirty || saving" @click="reset">Verwerfen</button>
      <button class="btn btn-primary" :disabled="!dirty || saving || !can('pages.edit')">Speichern</button>
    </div>
  </form>
</template>
