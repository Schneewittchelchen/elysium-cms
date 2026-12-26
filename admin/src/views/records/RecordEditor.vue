<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhArrowCounterClockwise, PhArrowLeft, PhCaretDown, PhCloudSlash, PhRocketLaunch, PhTrash, PhWarning } from '@phosphor-icons/vue';
import FieldForm from '../../components/fields/FieldForm.vue';
import PopMenu from '../../components/PopMenu.vue';
import RecordVersions from '../../components/RecordVersions.vue';
import ScheduledLock from '../../components/ScheduledLock.vue';
import { guardLeave } from '../../lib/leave';
import { ApiError, errorMessage, fieldErrors, http } from '../../lib/api';
import { invalidateRecords, loadTypes, typeByKey } from '../../lib/stores';
import { can } from '../../lib/session';
import { clone, confirmDialog, relativeTime, toast } from '../../lib/ui';
import { registerUnsaved } from '../../lib/unsaved';
import type { RecordItem } from '../../lib/types';

/** Einen Datensatz bearbeiten: Formular aus dem Inhaltstyp, Speichern = Arbeitsstand, Veröffentlichen = live. */
const route = useRoute();
const router = useRouter();
const typeKey = computed(() => route.params.type as string);
const id = computed(() => Number(route.params.id));
const type = computed(() => typeByKey(typeKey.value));
/**
 * Wohin „Zurück“ führt: zur Liste – bei Einträgen, die eine Extension in ihrem eigenen Bereich zeigt (z. B. Formulare),
 * dorthin, woher man kam
 */
const back = computed(() => {
  const from = (window.history.state as { back?: unknown } | null)?.back;
  return type.value?.menu === false && typeof from === 'string' && from.startsWith('/') && !from.startsWith(`/records/${typeKey.value}/`) ? from : `/records/${typeKey.value}`;
});

const record = ref<RecordItem | null>(null);
const draft = ref<Record<string, unknown>>({});
const errors = ref<Record<string, string>>({});
const loading = ref(true);
const busy = ref(false);
const conflict = ref<{ record: RecordItem; editor: string | null; self: boolean } | null>(null);

const dirty = computed(() => !!record.value && JSON.stringify(draft.value) !== JSON.stringify(record.value.data));
const live = computed(() => record.value?.status === 'published');
const canEdit = can('records.edit');
const canPublish = can('records.publish');

/** `sent`: der abgeschickte Stand – was seitdem getippt wurde, bleibt stehen */
function apply(rec: RecordItem, sent?: string) {
  const keep = sent !== undefined && JSON.stringify(draft.value) !== sent;
  record.value = rec;
  if (!keep) draft.value = clone(rec.data);
  invalidateRecords(rec.type);
}

onMounted(async () => {
  try {
    await loadTypes();
    apply(await http.get<RecordItem>(`/api/admin/records/${id.value}`));
  } catch (err) {
    toast.error(errorMessage(err));
    router.replace(back.value);
  } finally {
    loading.value = false;
  }
});

async function save(force = false, quiet = false): Promise<boolean> {
  if (!record.value) return false;
  busy.value = true;
  errors.value = {};
  const sent = JSON.stringify(draft.value);
  try {
    apply(
      await http.patch<RecordItem>(`/api/admin/records/${record.value.id}`, {
        data: draft.value,
        ...(force ? {} : { baseUpdatedAt: record.value.updatedAt }),
      }),
      sent,
    );
    conflict.value = null;
    if (!quiet) toast.success(live.value ? 'Gespeichert – noch nicht live' : 'Gespeichert');
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      const d = err.details as { record?: RecordItem; editor?: string | null; self?: boolean } | undefined;
      if (d?.record) conflict.value = { record: d.record, editor: d.editor ?? null, self: !!d.self };
    } else errors.value = fieldErrors(err);
    toast.error(errorMessage(err));
    return false;
  } finally {
    busy.value = false;
  }
}

function takeTheirs() {
  if (!conflict.value) return;
  apply(conflict.value.record);
  conflict.value = null;
}

async function action(path: 'publish' | 'unpublish' | 'discard', success: string) {
  if (!record.value) return;
  if (path === 'publish' && dirty.value && !(await save(false, true))) return;
  busy.value = true;
  // Zurückziehen und Veröffentlichen ändern nur den Status – Ungespeichertes bleibt im Formular
  const stored = path === 'discard' ? undefined : JSON.stringify(record.value.data);
  try {
    apply(await http.post<RecordItem>(`/api/admin/records/${record.value.id}/${path}`, {}), stored);
    toast.success(success);
  } catch (err) {
    errors.value = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    busy.value = false;
  }
}

async function discard() {
  const ok = await confirmDialog({ title: 'Änderungen verwerfen?', message: 'Der Eintrag wird auf den Live-Stand zurückgesetzt.', confirmLabel: 'Verwerfen', danger: true });
  if (ok) await action('discard', 'Auf Live-Stand zurückgesetzt');
}

async function remove() {
  if (!record.value) return;
  const ok = await confirmDialog({
    title: 'Eintrag löschen?',
    message: `„${record.value.title}“ wandert in den Papierkorb und lässt sich dort 30 Tage lang wiederherstellen. Verweise darauf zeigen so lange ins Leere.`,
    confirmLabel: 'Löschen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.del(`/api/admin/records/${record.value.id}`);
    invalidateRecords(typeKey.value);
    record.value = null;
    toast.success('Gelöscht');
    router.push(back.value);
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

function onKey(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (dirty.value && !busy.value) save();
  }
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
// Ungespeichertes zählt auch für die Warnung beim Schließen des Tabs und bei abgelaufener Anmeldung
onBeforeUnmount(registerUnsaved(() => dirty.value));
guardLeave(async () =>
  !dirty.value ? true : confirmDialog({ title: 'Ungespeicherte Änderungen', message: 'Trotzdem verlassen?', confirmLabel: 'Verlassen', danger: true }),
);

/** Titel live aus dem Formular (erstes Textfeld), sonst „Neuer Eintrag“ */
/** Das erste ausgefüllte Textfeld gibt dem Eintrag seinen Titel */
const titleField = computed(() => type.value?.fields.find((x) => (x.type === 'text' || x.type === 'textarea') && String(draft.value[x.key] ?? '').trim()));
const displayTitle = computed(() => (titleField.value ? String(draft.value[titleField.value.key]).trim() : 'Neuer Eintrag'));

const status = computed(() => (!live.value ? 'draft' : record.value?.contentChanged ? 'changed' : 'live'));
</script>

<template>
  <div class="relative h-full overflow-y-auto [scrollbar-gutter:stable]">
    <div v-if="loading" class="mx-auto max-w-[860px] px-4 pt-6 sm:px-12 sm:pt-12">
      <div class="h-9 w-80 animate-pulse rounded-sm bg-sunk" />
      <div class="mt-8 h-60 animate-pulse rounded-md bg-sunk" />
    </div>

    <template v-else-if="record && type">
      <header class="sticky top-0 z-20 max-lg:static border-b border-line bg-paper/85 backdrop-blur-xl">
        <div class="mx-auto flex max-w-[860px] flex-wrap items-center gap-3 px-4 pt-4 pb-4 sm:px-12 sm:pt-8 sm:pb-5">
          <RouterLink :to="back" class="icon-btn" :title="type.menu === false ? 'Zurück' : `Zurück zu ${type.name}`"><PhArrowLeft :size="17" /></RouterLink>
          <div class="min-w-[min(calc(100%-48px),220px)] flex-1">
            <p class="text-[13px] text-ink-3">{{ type.name }}</p>
            <h1 class="truncate text-[22px] sm:text-[26px]" :class="!titleField && 'text-ink-3'">{{ displayTitle }}</h1>
          </div>

          <!-- Status: ein Chip mit Menü + die Aktion, die gerade dran ist -->
          <PopMenu :width="250">
            <template #trigger>
              <button
                type="button"
                class="status-chip"
                :class="{
                  'border-line text-ink-2 hover:border-line-strong': status === 'draft',
                  'border-draft/40 bg-draft-soft hover:border-draft/70': status === 'changed',
                  'border-published/30 bg-published/[0.07] hover:border-published/60': status === 'live',
                }"
              >
                <span
                  class="size-2 rounded-full"
                  :class="{ 'shadow-[inset_0_0_0_1.5px_var(--draft)]': status === 'draft', 'bg-draft': status === 'changed', 'bg-published': status === 'live' }"
                />
                {{ { draft: 'Entwurf', changed: 'Änderungen offen', live: 'Live' }[status] }}
                <PhCaretDown :size="11" class="text-ink-3" />
              </button>
            </template>
            <div class="px-3 pt-2 pb-2.5 text-[13px] text-ink-3">
              <template v-if="!live">Noch nicht öffentlich.</template>
              <template v-else>Live seit {{ relativeTime(record.publishedAt) }}.</template>
              <br />Zuletzt gespeichert {{ relativeTime(record.updatedAt) }}<template v-if="record.updatedBy"> von {{ record.updatedBy.name }}</template>.
            </div>
            <div class="mx-1 mb-[5px] h-px bg-line" />
            <button v-if="status === 'changed' && canEdit" class="menu-item" :disabled="busy" @click="discard">
              <PhArrowCounterClockwise :size="17" /> Änderungen verwerfen
            </button>
            <button v-if="live && canPublish" class="menu-item" :disabled="busy" @click="action('unpublish', 'Zurückgezogen')">
              <PhCloudSlash :size="17" /> Zurückziehen
            </button>
            <button v-if="canEdit" class="menu-item menu-item-danger" @click="remove"><PhTrash :size="17" /> Löschen</button>
          </PopMenu>

          <button v-if="canEdit && dirty" class="btn" :class="!canPublish && 'btn-primary'" :disabled="busy" title="Speichern (⌘S)" @click="save()">Speichern</button>
          <button
            v-if="canPublish && (status !== 'live' || dirty)"
            class="btn btn-primary"
            :disabled="busy"
            @click="action('publish', live ? 'Änderungen sind jetzt live' : 'Veröffentlicht')"
          >
            <PhRocketLaunch :size="15" weight="fill" /> {{ dirty ? 'Speichern & veröffentlichen' : 'Veröffentlichen' }}
          </button>
        </div>
      </header>

      <div class="mx-auto max-w-[860px] px-4 pt-5 pb-24 sm:px-12 sm:pt-8">
        <ScheduledLock v-if="canEdit" kind="record" :id="record.id" class="mb-6" />
        <div v-if="conflict" class="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[12px] bg-draft-soft px-5 py-3.5 text-[14px]">
          <PhWarning :size="18" class="shrink-0 text-draft" />
          <span v-if="conflict.self" class="min-w-[min(100%,200px)] flex-1">Du hast diesen Eintrag an anderer Stelle gespeichert (z. B. in einem anderen Tab), während er hier offen war.</span>
          <span v-else class="min-w-[min(100%,200px)] flex-1"><strong>{{ conflict.editor ?? 'Jemand anderes' }}</strong> hat diesen Eintrag gespeichert, während du ihn bearbeitet hast.</span>
          <button type="button" class="btn btn-sm" @click="takeTheirs">{{ conflict.self ? 'Gespeicherte Fassung laden' : 'Deren Fassung laden' }}</button>
          <button type="button" class="btn btn-sm btn-danger" :disabled="busy" @click="save(true)">Meine trotzdem speichern</button>
        </div>
        <fieldset :disabled="!canEdit" class="rounded-[16px] border border-line bg-surface px-4 py-5 sm:px-7 sm:py-7 shadow-card">
          <FieldForm v-model="draft" :fields="type.fields" :errors="errors" />
        </fieldset>
        <p class="mt-4 font-mono text-[12px] text-ink-3">
          #{{ record.id }} · GET /api/delivery/records/{{ record.type }}/{{ record.id }}
        </p>
        <RecordVersions :record-id="record.id" :fields="type.fields" :revision="`${record.updatedAt}|${record.publishedAt}|${record.status}`" :unsaved="dirty" @restored="apply" />
      </div>
    </template>
  </div>
</template>
