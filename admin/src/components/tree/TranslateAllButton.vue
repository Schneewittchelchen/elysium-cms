<script setup lang="ts">
import { computed, reactive } from 'vue';
import { PhDotsThree, PhSparkle } from '@phosphor-icons/vue';
import Modal from '../Modal.vue';
import PopMenu from '../PopMenu.vue';
import FieldWrap from '../FieldWrap.vue';
import { AI_EXTENSION } from '../../lib/ai';
import { errorMessage, http } from '../../lib/api';
import { can, session } from '../../lib/session';
import { loadEditorActions, loadPages } from '../../lib/stores';
import { translateAction } from '../../lib/translate';
import { toast } from '../../lib/ui';

/**
 * „Alle Seiten übersetzen“ im Punkte-Menü des Seitenbaums: startet denselben Auftrag wie „Website übersetzen“ im
 * Seiten-Assistenten – dort, wo man die Seiten vor sich hat. Zu sehen nur bei mehreren Sprachen und eingeschalteter KI.
 */
void loadEditorActions();
const foreign = computed(() => session.languages.slice(1));
const available = computed(
  () => foreign.value.length > 0 && can('pages.edit') && !!translateAction.value && session.modules.some((m) => m.extension === AI_EXTENSION && m.key === 'assistent'),
);

const ALL = '*';
const dialog = reactive({ open: false, lang: ALL, scope: 'missing', busy: false });
function open() {
  Object.assign(dialog, { open: true, lang: foreign.value.length > 1 ? ALL : foreign.value[0]!.code, scope: 'missing' });
}

async function start() {
  dialog.busy = true;
  try {
    const res = await http.post<{ message: string | null }>(`/api/admin/modules/${AI_EXTENSION}/assistent/actions/uebersetzen`, { values: { lang: dialog.lang, scope: dialog.scope } });
    dialog.open = false;
    toast.success(res.message ?? 'Gestartet');
    // Neue Übersetzungen zeigen sich im Baum, sobald der Auftrag durch ist
    setTimeout(() => void loadPages().catch(() => undefined), 20_000);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    dialog.busy = false;
  }
}
</script>

<template>
  <template v-if="available">
  <!-- So breit wie der Baum und bündig mit der Suche – das Menü bleibt im Baum -->
  <PopMenu anchor="[data-tree-head]" :anchor-inset="16">
      <template #trigger>
        <button class="icon-btn icon-btn-sm" aria-label="Weitere Aktionen" title="Weitere Aktionen"><PhDotsThree :size="17" weight="bold" /></button>
      </template>
      <button class="menu-item" @click="open"><PhSparkle :size="16" weight="fill" class="ai-icon" /> Alle Seiten übersetzen</button>
  </PopMenu>

    <Modal :open="dialog.open" title="Alle Seiten übersetzen" subtitle="Die KI übersetzt Seite für Seite: Titel, Adresse, SEO-Angaben und alle Elemente." :width="480" @close="dialog.open = false">
      <form id="translate-all-form" class="flex flex-col gap-5" @submit.prevent="start">
        <FieldWrap label="In welche Sprache?" for="translate-all-lang">
          <select id="translate-all-lang" v-model="dialog.lang" class="select">
            <option v-if="foreign.length > 1" :value="ALL">Alle Sprachen</option>
            <option v-for="l in foreign" :key="l.code" :value="l.code" translate="no">{{ l.name }}</option>
          </select>
        </FieldWrap>
        <FieldWrap label="Welche Seiten?" for="translate-all-scope">
          <select id="translate-all-scope" v-model="dialog.scope" class="select">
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
        <button type="button" class="btn" @click="dialog.open = false">Abbrechen</button>
        <button type="submit" form="translate-all-form" class="btn btn-ai" :disabled="dialog.busy"><PhSparkle :size="15" weight="fill" class="ai-icon" /> Loslegen</button>
      </template>
    </Modal>
  </template>
</template>
