<script setup lang="ts">
import { computed, ref } from 'vue';
import { PhArrowCounterClockwise, PhCaretDown, PhCheck, PhCloudSlash, PhCalendarCheck, PhRocketLaunch } from '@phosphor-icons/vue';
import PopMenu from '../PopMenu.vue';
import Modal from '../Modal.vue';
import { errorMessage, http } from '../../lib/api';
import { loadPages, patchPageInStore } from '../../lib/stores';
import { can } from '../../lib/session';
import { confirmDialog, relativeTime, toast } from '../../lib/ui';
import type { Page, Release } from '../../lib/types';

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
    message: props.unsaved
      ? 'Der Inhalt wird auf den Live-Stand zurückgesetzt. Der gespeicherte Stand wird als Sicherung unter „Versionen“ abgelegt – was du noch nicht gespeichert hast, geht verloren.'
      : 'Der Inhalt wird auf den Live-Stand zurückgesetzt. Dein bisheriger Arbeitsstand wird als Sicherung unter „Versionen“ abgelegt.',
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

// ---------------------------------------------------------------- Veröffentlichungen: mit anderen Seiten gemeinsam veröffentlichen
const releases = ref<{ open: boolean; list: Release[]; name: string }>({ open: false, list: [], name: '' });
const openReleases = computed(() => releases.value.list.filter((r) => r.status === 'open'));
const inRelease = (r: Release) => r.items.some((i) => i.kind === 'page' && i.id === props.page.id);
async function showReleases() {
  releases.value = { open: true, list: [], name: '' };
  try {
    releases.value.list = await http.get<Release[]>('/api/admin/releases');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
async function toggleRelease(r: Release) {
  const item = { kind: 'page', id: props.page.id };
  const updated = await run(
    () => http.post<Release>(`/api/admin/releases/${r.id}/items${inRelease(r) ? '/remove' : ''}`, item),
    inRelease(r) ? `Aus „${r.name}“ genommen` : `Zu „${r.name}“ hinzugefügt`,
  );
  if (updated) releases.value.list = releases.value.list.map((x) => (x.id === updated.id ? updated : x));
}
async function createRelease() {
  const name = releases.value.name.trim();
  if (!name) return;
  const created = await run(async () => {
    const r = await http.post<Release>('/api/admin/releases', { name });
    return http.post<Release>(`/api/admin/releases/${r.id}/items`, { kind: 'page', id: props.page.id });
  }, `Veröffentlichung „${name}“ angelegt – diese Seite ist dabei`);
  if (created) releases.value = { ...releases.value, list: [created, ...releases.value.list], name: '' };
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
  <div v-if="page.kind === 'page'" class="flex flex-wrap items-center gap-2" data-tour="page-status">
    <PopMenu :width="250">
      <template #trigger>
        <button
          type="button"
          class="status-chip"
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
      <template v-if="canEdit && !translating">
        <div class="mx-1 mb-[5px] h-px bg-line" />
        <button class="menu-item" title="Mit anderen Seiten gemeinsam veröffentlichen – sofort oder zum Termin" @click="showReleases"><PhCalendarCheck :size="17" /> Gemeinsam veröffentlichen</button>
      </template>
      <template v-if="live">
        <div class="mx-1 my-[5px] h-px bg-line" />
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

    <Modal :open="releases.open" title="Gemeinsam veröffentlichen" subtitle="Diese Seite zusammen mit anderen online stellen – sofort oder zum Termin. Wähle, wozu sie gehört." :width="480" @close="releases.open = false">
      <ul v-if="openReleases.length" class="mb-4 flex flex-col gap-1.5">
        <li v-for="r in openReleases" :key="r.id">
          <button
            type="button"
            class="flex w-full items-center gap-3 rounded-[10px] border px-3.5 py-2.5 text-left transition-colors"
            :class="inRelease(r) ? 'border-brand bg-brand-softer' : 'border-line hover:border-line-strong'"
            :disabled="busy"
            :aria-pressed="inRelease(r)"
            @click="toggleRelease(r)"
          >
            <span class="grid size-5 shrink-0 place-items-center rounded-full border" :class="inRelease(r) ? 'border-brand bg-brand text-on-brand' : 'border-line-strong'"><PhCheck v-if="inRelease(r)" :size="12" weight="bold" /></span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-[14.5px] font-medium">{{ r.name }}</span>
              <span class="block text-[12.5px] text-ink-3">{{ r.items.length === 1 ? '1 Eintrag' : `${r.items.length} Einträge` }}<template v-if="r.publishAt"> · geplant für {{ new Date(r.publishAt).toLocaleString('de-DE', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) }}</template></span>
            </span>
          </button>
        </li>
      </ul>
      <form class="flex gap-2" @submit.prevent="createRelease">
        <input v-model="releases.name" class="input flex-1" placeholder="Name, z. B. „Frühjahrskampagne“" maxlength="120" />
        <button class="btn" :disabled="busy || !releases.name.trim()">Neu anlegen</button>
      </form>
      <template #footer>
        <RouterLink to="/releases" class="mr-auto text-[14px] text-ink-3 hover:text-ink">Alle Veröffentlichungen</RouterLink>
        <button class="btn btn-primary" @click="releases.open = false">Fertig</button>
      </template>
    </Modal>
  </div>
</template>
