<script setup lang="ts">
import { computed, reactive } from 'vue';
import { PhDotsThree, PhRocketLaunch, PhSparkle } from '@phosphor-icons/vue';
import Modal from '../Modal.vue';
import PopMenu from '../PopMenu.vue';
import FieldWrap from '../FieldWrap.vue';
import ToggleSwitch from '../ToggleSwitch.vue';
import { AI_EXTENSION } from '../../lib/ai';
import { errorMessage, http } from '../../lib/api';
import { can, session } from '../../lib/session';
import { loadEditorActions, loadPages } from '../../lib/stores';
import { translateAction } from '../../lib/translate';
import { toast } from '../../lib/ui';

/**
 * Punkte-Menü im Kopf des Seitenbaums – Aktionen für alle Seiten auf einmal:
 *  - „Alle veröffentlichen“: jede Seite mit offenen Änderungen online stellen (auf Wunsch auch Übersetzungs-Entwürfe)
 *  - „Alle Seiten übersetzen“: derselbe Auftrag wie „Website übersetzen“ im Seiten-Assistenten (bei mehreren Sprachen und KI)
 */
void loadEditorActions();
const foreign = computed(() => session.languages.slice(1));
const canTranslate = computed(
  () => foreign.value.length > 0 && can('pages.edit') && !!translateAction.value && session.modules.some((m) => m.extension === AI_EXTENSION && m.key === 'assistent'),
);
const canPublish = computed(() => can('pages.publish'));

// ---------------------------------------------------------------- Alle veröffentlichen

interface OpenPage {
  id: number;
  title: string;
  path: string;
  status: 'draft' | 'published';
}
const publish = reactive({ open: false, loading: false, busy: false, pages: [] as OpenPage[], translations: 0, withTranslations: false });
const SHOWN = 8;

async function openPublish() {
  Object.assign(publish, { open: true, loading: true, pages: [], translations: 0, withTranslations: false });
  try {
    const res = await http.get<{ pages: OpenPage[]; translations: number }>('/api/admin/pages/publish-all');
    Object.assign(publish, { pages: res.pages, translations: res.translations });
  } catch (err) {
    toast.error(errorMessage(err));
    publish.open = false;
  } finally {
    publish.loading = false;
  }
}

async function publishAll() {
  publish.busy = true;
  try {
    const res = await http.post<{ published: number; translations: number; failed: { title: string; message: string }[] }>('/api/admin/pages/publish-all', {
      translations: publish.withTranslations,
    });
    publish.open = false;
    await loadPages().catch(() => undefined);
    const what = [
      res.published ? (res.published === 1 ? '1 Seite' : `${res.published} Seiten`) : '',
      res.translations ? (res.translations === 1 ? '1 Übersetzung' : `${res.translations} Übersetzungen`) : '',
    ].filter(Boolean);
    if (what.length) toast.success(`Veröffentlicht: ${what.join(' und ')}`);
    for (const f of res.failed) toast.error(`„${f.title}“ nicht veröffentlicht: ${f.message}`);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    publish.busy = false;
  }
}

// ---------------------------------------------------------------- Alle Seiten übersetzen

const ALL = '*';
const translate = reactive({ open: false, lang: ALL, scope: 'missing', busy: false });
function openTranslate() {
  Object.assign(translate, { open: true, lang: foreign.value.length > 1 ? ALL : foreign.value[0]!.code, scope: 'missing' });
}

async function startTranslate() {
  translate.busy = true;
  try {
    const res = await http.post<{ message: string | null }>(`/api/admin/modules/${AI_EXTENSION}/assistent/actions/uebersetzen`, { values: { lang: translate.lang, scope: translate.scope } });
    translate.open = false;
    toast.success(res.message ?? 'Gestartet');
    // Neue Übersetzungen zeigen sich im Baum, sobald der Auftrag durch ist
    setTimeout(() => void loadPages().catch(() => undefined), 20_000);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    translate.busy = false;
  }
}
</script>

<template>
  <template v-if="canPublish || canTranslate">
    <!-- So groß wie „Neu“ daneben; das Menü ist so breit wie der Baum und bündig mit der Suche -->
    <PopMenu anchor="[data-tree-head]" :anchor-inset="16">
      <template #trigger>
        <button class="btn btn-sm w-8 px-0" aria-label="Weitere Aktionen" title="Weitere Aktionen"><PhDotsThree :size="17" weight="bold" /></button>
      </template>
      <button v-if="canPublish" class="menu-item" @click="openPublish"><PhRocketLaunch :size="16" /> Alle veröffentlichen</button>
      <button v-if="canTranslate" class="menu-item" @click="openTranslate"><PhSparkle :size="16" weight="fill" class="ai-icon" /> Alle Seiten übersetzen</button>
    </PopMenu>

    <Modal :open="publish.open" title="Alle veröffentlichen" subtitle="Stellt jede Seite mit offenen Änderungen online – auch Entwürfe." :width="520" @close="publish.open = false">
      <div v-if="publish.loading" class="h-24 animate-pulse rounded-md bg-sunk" />
      <div v-else class="flex flex-col gap-4">
        <p v-if="!publish.pages.length" class="text-[14.5px] text-ink-2">Alle Seiten sind auf dem neuesten Stand – es gibt nichts zu veröffentlichen.</p>
        <template v-else>
          <p class="text-[14.5px] text-ink-2">{{ publish.pages.length === 1 ? 'Diese Seite geht online:' : `Diese ${publish.pages.length} Seiten gehen online:` }}</p>
          <ul class="flex flex-col divide-y divide-line rounded-[12px] border border-line">
            <li v-for="p in publish.pages.slice(0, SHOWN)" :key="p.id" class="flex items-center gap-3 px-4 py-2.5">
              <span class="min-w-0 flex-1">
                <span class="block truncate text-[14.5px] font-medium">{{ p.title }}</span>
                <span class="block truncate font-mono text-[12px] text-ink-3">{{ p.path }}</span>
              </span>
              <span class="badge shrink-0" :class="p.status === 'draft' ? 'badge-draft' : ''">{{ p.status === 'draft' ? 'Entwurf' : 'Änderungen' }}</span>
            </li>
            <li v-if="publish.pages.length > SHOWN" class="px-4 py-2.5 text-[13.5px] text-ink-3">und {{ publish.pages.length - SHOWN }} weitere</li>
          </ul>
        </template>
        <ToggleSwitch
          v-if="publish.translations"
          v-model="publish.withTranslations"
          :label="publish.translations === 1 ? 'Auch 1 Übersetzung veröffentlichen' : `Auch ${publish.translations} Übersetzungen veröffentlichen`"
          description="Übersetzungen, die noch Entwurf sind, gehen in ihrer Sprache online."
        />
        <p class="text-[13.5px] text-ink-3">Seiten mit festem Termin („online ab“ oder in einer geplanten Veröffentlichung) bleiben, wie sie sind.</p>
      </div>
      <template #footer>
        <button type="button" class="btn" @click="publish.open = false">Abbrechen</button>
        <button
          type="button"
          class="btn btn-primary"
          :disabled="publish.busy || publish.loading || (!publish.pages.length && !publish.withTranslations)"
          @click="publishAll"
        >
          <PhRocketLaunch :size="15" /> Alle veröffentlichen
        </button>
      </template>
    </Modal>

    <Modal :open="translate.open" title="Alle Seiten übersetzen" subtitle="Die KI übersetzt Seite für Seite: Titel, Adresse, SEO-Angaben und alle Elemente." :width="480" @close="translate.open = false">
      <form id="translate-all-form" class="flex flex-col gap-5" @submit.prevent="startTranslate">
        <FieldWrap label="In welche Sprache?" for="translate-all-lang">
          <select id="translate-all-lang" v-model="translate.lang" class="select">
            <option v-if="foreign.length > 1" :value="ALL">Alle Sprachen</option>
            <option v-for="l in foreign" :key="l.code" :value="l.code" translate="no">{{ l.name }}</option>
          </select>
        </FieldWrap>
        <FieldWrap label="Welche Seiten?" for="translate-all-scope">
          <select id="translate-all-scope" v-model="translate.scope" class="select">
            <option value="missing">Nur Seiten ohne Übersetzung</option>
            <option value="outdated">Fehlende und veraltete Übersetzungen</option>
            <option value="all">Alle Seiten neu übersetzen</option>
          </select>
        </FieldWrap>
        <p class="rounded-[10px] bg-brand-softer px-4 py-3 text-[14px] leading-relaxed text-ink-2">
          Läuft im Hintergrund, höchstens 40 Übersetzungen je Auftrag – für den Rest startest du ihn noch einmal. Alles bleibt Entwurf, bis du es veröffentlichst. Den Stand zeigt der Seiten-Assistent.
        </p>
      </form>
      <template #footer>
        <button type="button" class="btn" @click="translate.open = false">Abbrechen</button>
        <button type="submit" form="translate-all-form" class="btn btn-ai" :disabled="translate.busy"><PhSparkle :size="15" weight="fill" class="ai-icon" /> Loslegen</button>
      </template>
    </Modal>
  </template>
</template>
