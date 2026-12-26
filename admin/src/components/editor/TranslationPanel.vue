<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { PhArrowsClockwise, PhHouseLine, PhSparkle, PhTrash } from '@phosphor-icons/vue';
import FieldWrap from '../FieldWrap.vue';
import ToggleSwitch from '../ToggleSwitch.vue';
import { errorMessage, fieldErrors, http } from '../../lib/api';
import { can } from '../../lib/session';
import { AI_EXTENSION } from '../../lib/ai';
import { canAutoTranslate } from '../../lib/translate';
import { useSavedForm } from '../../lib/savedForm';
import { confirmDialog, slugify, toast } from '../../lib/ui';
import type { Page, PageTranslation } from '../../lib/types';

const props = defineProps<{ page: Page; lang: string; langName: string; translation: PageTranslation | null; path: string | null }>();
const emit = defineEmits<{ saved: [t: PageTranslation | null] }>();

const form = reactive({ title: '', slug: '', navTitle: '', seoTitle: '', seoDescription: '', published: false });
const stored = () => {
  const t = props.translation;
  return {
    title: t?.title ?? props.page.title,
    slug: t?.slug ?? props.page.slug,
    navTitle: t?.meta.navTitle ?? '',
    seoTitle: t?.meta.seoTitle ?? '',
    seoDescription: t?.meta.seoDescription ?? '',
    published: t?.status === 'published',
  };
};
const dirty = computed(() => JSON.stringify(form) !== JSON.stringify(stored()));
const { reset, saving: whileSaving } = useSavedForm(form, stored, () => dirty.value);

const errors = ref<Record<string, string>>({});
const saving = ref(false);
const isNew = computed(() => !props.translation);

// ---------------------------------------------------------------- Mit KI übersetzen
/** Die KI schlägt Titel, Adresse, Navigationstitel und SEO-Angaben vor – gespeichert wird erst mit dem Knopf unten */
const aiBusy = ref(false);
const aiAvailable = computed(() => can('pages.edit') && canAutoTranslate(props.lang));
async function translateWithAi() {
  if (aiBusy.value) return;
  aiBusy.value = true;
  try {
    const res = await http.post<{ title: string; slug: string; navTitle: string; seoTitle: string; seoDescription: string }>(`/api/ext/${AI_EXTENSION}/translate-properties`, {
      pageId: props.page.id,
      lang: props.lang,
    });
    if (res.title) form.title = res.title;
    // Sauber umgeschrieben wie beim Tippen; die Startseite hat keine eigene Adresse
    if (!props.page.isHome && res.slug && slugify(res.slug)) form.slug = slugify(res.slug);
    if (res.navTitle) form.navTitle = res.navTitle;
    if (res.seoTitle) form.seoTitle = res.seoTitle;
    if (res.seoDescription) form.seoDescription = res.seoDescription;
    toast.success('Von der KI ausgefüllt – bitte prüfen und speichern');
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    aiBusy.value = false;
  }
}

async function save() {
  saving.value = true;
  errors.value = {};
  const was = stored();
  try {
    await whileSaving(async () => {
      const t = await http.put<PageTranslation>(`/api/admin/pages/${props.page.id}/translations/${props.lang}`, {
        // Bei einer vorhandenen Übersetzung nur, was hier geändert wurde – der Rest bleibt, wie er inzwischen gespeichert ist
        ...(isNew.value || form.title !== was.title ? { title: form.title } : {}),
        ...(isNew.value || form.slug !== was.slug ? { slug: form.slug } : {}),
        ...(isNew.value || form.published !== was.published ? { status: form.published ? 'published' : 'draft' } : {}),
        meta: Object.fromEntries((['navTitle', 'seoTitle', 'seoDescription'] as const).filter((k) => form[k] !== was[k]).map((k) => [k, form[k]])),
      });
      emit('saved', t);
    });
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
    reset();
    emit('saved', null);
    toast.success('Übersetzung entfernt');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
defineExpose({ save, dirty });
</script>

<template>
  <form class="flex flex-col gap-6" @submit.prevent="save">
    <div v-if="isNew" class="rounded-[12px] bg-brand-softer px-5 py-4 text-[14px] text-ink-2">
      Diese Seite ist noch nicht ins <strong>{{ langName }}</strong> übersetzt. Die Felder sind mit dem Original vorausgefüllt – ändere, was du
      brauchst, und speichere.
    </div>

    <!-- Was hier geht, steht als Knopf über dem Formular – wie über den Inhalten -->
    <div v-if="aiAvailable" class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <button type="button" class="btn btn-sm btn-ai" :class="aiBusy && 'ai-working'" :disabled="aiBusy" @click="translateWithAi">
        <PhSparkle :size="15" weight="fill" class="ai-icon" /> {{ aiBusy ? 'Übersetzt …' : 'Mit KI übersetzen' }}
      </button>
      <span class="text-[13.5px] text-ink-3">Füllt Titel, Adresse, Navigationstitel und SEO-Angaben aus. Gespeichert wird erst mit dem Knopf unten.</span>
    </div>

    <section class="card flex flex-col gap-5 p-6">
      <FieldWrap :label="`Titel (${langName})`" required :error="errors.title">
        <input v-model="form.title" class="input min-h-11 text-[16px]" maxlength="200" />
      </FieldWrap>
      <!-- Die Startseite hat keine eigene Adresse – wie in der Standardsprache steht dort nur, wo sie liegt -->
      <FieldWrap v-if="page.isHome" label="URL-Segment">
        <div class="flex h-10 items-center gap-2 rounded-sm border border-brand/40 bg-brand-softer px-3.5 font-mono text-[14px] text-brand">
          <PhHouseLine :size="16" weight="fill" /> /{{ lang }}
        </div>
      </FieldWrap>
      <FieldWrap v-else label="URL-Segment" :error="errors.slug" :hint="path ? `Aktueller Pfad: ${path}` : undefined">
        <template #aside>
          <button type="button" class="inline-flex items-center gap-1 text-[13px] font-medium text-brand hover:underline" @click="form.slug = slugify(form.title)">
            <PhArrowsClockwise :size="12" /> aus Titel
          </button>
        </template>
        <div class="flex">
          <span class="addon">/{{ lang }}/…/</span>
          <input v-model="form.slug" class="input input-mono rounded-l-none" />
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

    <div class="flex flex-wrap items-center gap-2">
      <button v-if="!isNew && can('pages.publish')" type="button" class="btn btn-danger" @click="remove"><PhTrash :size="15" /> Übersetzung entfernen</button>
      <span class="flex-1" />
      <button class="btn btn-primary" :disabled="saving || !can('pages.edit')">{{ isNew ? 'Übersetzung anlegen' : 'Speichern' }}</button>
    </div>
  </form>
</template>
