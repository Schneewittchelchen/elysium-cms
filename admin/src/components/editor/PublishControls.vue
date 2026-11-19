<script setup lang="ts">
import { computed, ref } from 'vue';
import { PhArrowCounterClockwise, PhCaretDown, PhCloudSlash, PhRocketLaunch } from '@phosphor-icons/vue';
import PopMenu from '../PopMenu.vue';
import { errorMessage, http } from '../../lib/api';
import { loadPages, patchPageInStore } from '../../lib/stores';
import { can } from '../../lib/session';
import { confirmDialog, relativeTime, toast } from '../../lib/ui';
import type { Page } from '../../lib/types';

/**
 * Status & Veröffentlichen einer Seite.
 *
 * - Entwurf → „Veröffentlichen“ (Inhalt einfrieren, Seite geht online)
 * - Live mit Änderungen → „Verwerfen“ + „Änderungen veröffentlichen“
 * - Live ohne Änderungen → „Zurückziehen“
 *
 * Gespeicherte Änderungen an Live-Seiten sind erst nach „Veröffentlichen“ öffentlich.
 */
const props = defineProps<{
  page: Pick<Page, 'id' | 'kind' | 'status' | 'contentChanged' | 'liveVersionId' | 'publishedAt'>;
  /** Ungespeicherte Formular-Änderungen → Veröffentlichen sperren, damit nichts Halbes live geht */
  unsaved?: number;
  /** In Übersetzungen: nur Inhalt veröffentlichen, Seite nicht zurückziehen */
  translating?: boolean;
}>();
const emit = defineEmits<{ updated: [page: Page]; discarded: [] }>();

const busy = ref(false);
const canPublish = can('pages.publish');
const canEdit = can('pages.edit');
const live = computed(() => props.page.status === 'published');

async function run<T>(fn: () => Promise<T>, success: string) {
  busy.value = true;
  try {
    const res = await fn();
    toast.success(success);
    return res;
  } catch (err) {
    toast.error(errorMessage(err));
    return null;
  } finally {
    busy.value = false;
  }
}

async function publish() {
  const updated = await run(
    () => http.post<Page>(`/api/admin/pages/${props.page.id}/publish`, {}),
    live.value ? 'Änderungen sind jetzt live' : 'Seite ist live',
  );
  if (updated) {
    patchPageInStore(updated);
    emit('updated', updated);
  }
}

async function discard() {
  const ok = await confirmDialog({
    title: 'Änderungen verwerfen?',
    message: 'Der Inhalt wird auf den Live-Stand zurückgesetzt. Dein bisheriger Arbeitsstand wird als Sicherung unter „Versionen“ abgelegt.',
    confirmLabel: 'Verwerfen',
    danger: true,
  });
  if (!ok) return;
  const updated = await run(() => http.post<Page>(`/api/admin/pages/${props.page.id}/discard`, {}), 'Auf Live-Stand zurückgesetzt');
  if (updated) {
    patchPageInStore(updated);
    emit('updated', updated);
    emit('discarded');
  }
}

async function unpublish() {
  const updated = await run(() => http.patch<Page>(`/api/admin/pages/${props.page.id}`, { status: 'draft' }), 'Seite zurückgezogen');
  if (updated) {
    await loadPages();
    emit('updated', updated);
  }
}
</script>

<template>
  <!-- Einziger Ort für den Seitenstatus: Chip (mit Menü) + die eine Aktion, die gerade dran ist -->
  <div v-if="page.kind === 'page'" class="flex items-center gap-2">
    <PopMenu :width="250">
      <template #trigger>
        <button
          type="button"
          class="inline-flex h-9 items-center gap-2 rounded-[9px] border px-3 text-[13.5px] font-medium whitespace-nowrap transition-colors"
          :class="
            !live
              ? 'border-line text-ink-2 hover:border-line-strong'
              : page.contentChanged
                ? 'border-draft/40 bg-draft-soft text-ink hover:border-draft/70'
                : 'border-published/30 bg-published/[0.07] text-ink hover:border-published/60'
          "
        >
          <span
            class="size-2 rounded-full"
            :class="!live ? 'shadow-[inset_0_0_0_1.5px_var(--draft)]' : page.contentChanged ? 'bg-draft' : 'bg-published'"
          />
          {{ !live ? 'Entwurf' : page.contentChanged ? 'Änderungen offen' : 'Live' }}
          <PhCaretDown :size="11" class="text-ink-3" />
        </button>
      </template>
      <div class="px-3 pt-2 pb-2.5 text-[13px] text-ink-3">
        <template v-if="!live">Noch nicht öffentlich.</template>
        <template v-else>
          Live seit {{ relativeTime(page.publishedAt) }}.
          <template v-if="page.contentChanged"><br />Gespeicherte Änderungen sind noch nicht veröffentlicht.</template>
        </template>
      </div>
      <template v-if="live">
        <div class="mx-1 mb-[5px] h-px bg-line" />
        <button v-if="page.contentChanged && canEdit" class="menu-item" :disabled="busy" @click="discard">
          <PhArrowCounterClockwise :size="17" /> Änderungen verwerfen
        </button>
        <button v-if="canPublish && !translating" class="menu-item" :disabled="busy" @click="unpublish"><PhCloudSlash :size="17" /> Zurückziehen</button>
      </template>
    </PopMenu>

    <button
      v-if="canPublish && (!live || page.contentChanged)"
      class="btn"
      :class="!unsaved && 'btn-primary'"
      :disabled="busy || !!unsaved"
      :title="unsaved ? 'Erst die offenen Änderungen speichern' : live ? 'Gespeicherten Stand veröffentlichen' : ''"
      @click="publish"
    >
      <PhRocketLaunch :size="15" weight="fill" /> Veröffentlichen
    </button>
  </div>
</template>
