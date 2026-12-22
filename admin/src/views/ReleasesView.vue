<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhArrowLeft, PhCalendarBlank, PhDatabase, PhFileText, PhCalendarCheck, PhPlus, PhRocketLaunch, PhTrash, PhWarning, PhX } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import Modal from '../components/Modal.vue';
import NameModal from '../components/NameModal.vue';
import FieldWrap from '../components/FieldWrap.vue';
import EmptyState from '../components/EmptyState.vue';
import PageSelect from '../components/PageSelect.vue';
import { errorMessage, http } from '../lib/api';
import { getRecords, loadPages, loadTypes, recordTypes } from '../lib/stores';
import { can } from '../lib/session';
import { confirmDialog, formatDate, relativeTime, toast } from '../lib/ui';
import type { Release, ReleaseItem } from '../lib/types';

const route = useRoute();
const router = useRouter();
const mayEdit = can('pages.edit');
const mayPublish = can('pages.publish');

const list = ref<Release[]>([]);
const loading = ref(true);
const busy = ref(false);
const id = computed(() => Number(route.params.id) || null);
const release = computed(() => list.value.find((r) => r.id === id.value) ?? null);

async function load() {
  try {
    list.value = await http.get<Release[]>('/api/admin/releases');
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(() => {
  void load();
  void loadTypes().catch(() => null);
});
// Beim Öffnen einer Veröffentlichung den aktuellen Zustand seiner Einträge holen (Seiten ändern sich inzwischen)
watch(id, (v) => v && load());

const put = (r: Release) => (list.value = list.value.some((x) => x.id === r.id) ? list.value.map((x) => (x.id === r.id ? r : x)) : [r, ...list.value]);
async function call(fn: () => Promise<Release>, success?: string) {
  busy.value = true;
  try {
    put(await fn());
    if (success) toast.success(success);
    return true;
  } catch (err) {
    toast.error(errorMessage(err));
    return false;
  } finally {
    busy.value = false;
  }
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '');
const count = (r: Release, kind: 'page' | 'record') => r.items.filter((i) => i.kind === kind).length;
const contents = (r: Release) => {
  const p = count(r, 'page');
  const d = count(r, 'record');
  const parts = [p ? (p === 1 ? '1 Seite' : `${p} Seiten`) : '', d ? (d === 1 ? '1 Datensatz' : `${d} Datensätze`) : ''].filter(Boolean);
  return parts.join(', ') || 'noch leer';
};
const CHANGE: Record<string, { label: string; tone: string }> = {
  new: { label: 'geht online', tone: 'badge-live' },
  changed: { label: 'wird aktualisiert', tone: 'badge-draft' },
  none: { label: 'keine Änderung', tone: '' },
};
/** Was beim Veröffentlichen wirklich etwas ändert */
const effective = computed(() => release.value?.items.filter((i) => i.change === 'new' || i.change === 'changed').length ?? 0);
const blocked = computed(() => release.value?.items.find((i) => i.missing || i.hidden) ?? null);
const linkTo = (i: ReleaseItem) => (i.kind === 'page' ? `/pages/${i.id}` : `/records/${i.type}/${i.id}`);

// ---------------------------------------------------------------- Anlegen, umbenennen, löschen
const creating = ref(false);
async function create(name: string) {
  busy.value = true;
  try {
    const r = await http.post<Release>('/api/admin/releases', { name });
    put(r);
    creating.value = false;
    void router.push(`/releases/${r.id}`);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    busy.value = false;
  }
}
const renaming = ref(false);
async function rename(name: string) {
  if (release.value && (await call(() => http.patch<Release>(`/api/admin/releases/${release.value!.id}`, { name })))) renaming.value = false;
}
async function remove(r: Release) {
  const ok = await confirmDialog({
    title: 'Veröffentlichung löschen?',
    message: r.status === 'published' ? `„${r.name}“ verschwindet aus der Liste. Was damit veröffentlicht wurde, bleibt online.` : `„${r.name}“ wird entfernt. An den Seiten und Datensätzen ändert das nichts.`,
    confirmLabel: 'Löschen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.del(`/api/admin/releases/${r.id}`);
    list.value = list.value.filter((x) => x.id !== r.id);
    if (id.value === r.id) void router.push('/releases');
    toast.success('Veröffentlichung gelöscht');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

// ---------------------------------------------------------------- Einträge
const add = reactive({ pageId: null as number | null, type: '', recordId: 0, records: [] as { id: number; title: string }[] });
watch(
  () => add.type,
  async (type) => {
    add.recordId = 0;
    add.records = type ? (await getRecords(type, true)).map((r) => ({ id: r.id, title: r.title })) : [];
  },
);
const addItem = (kind: 'page' | 'record', itemId: number) => call(() => http.post<Release>(`/api/admin/releases/${release.value!.id}/items`, { kind, id: itemId }));
watch(
  () => add.pageId,
  async (pageId) => {
    if (!pageId || !release.value) return;
    await addItem('page', pageId);
    add.pageId = null;
  },
);
async function addRecord() {
  if (add.recordId && (await addItem('record', add.recordId))) add.recordId = 0;
}
const removeItem = (i: ReleaseItem) => call(() => http.post<Release>(`/api/admin/releases/${release.value!.id}/items/remove`, { kind: i.kind, id: i.id }));

// ---------------------------------------------------------------- Veröffentlichen & Termin
async function publish() {
  const r = release.value;
  if (!r) return;
  const ok = await confirmDialog({
    title: `„${r.name}“ jetzt veröffentlichen?`,
    message: `${contents(r)} – ${effective.value === 0 ? 'davon ändert sich für Besucher nichts' : effective.value === 1 ? 'ein Eintrag ändert sich für Besucher' : `${effective.value} Einträge ändern sich für Besucher`}. Alles geht gemeinsam online; scheitert ein Eintrag, bleibt alles, wie es ist.`,
    confirmLabel: 'Veröffentlichen',
  });
  if (!ok) return;
  if (await call(() => http.post<Release>(`/api/admin/releases/${r.id}/publish`, {}), 'Alles ist live')) void loadPages().catch(() => null);
}
const schedule = reactive({ open: false, value: '' });
function openSchedule() {
  const base = release.value?.publishAt ? new Date(release.value.publishAt) : new Date(Date.now() + 24 * 60 * 60 * 1000);
  if (!release.value?.publishAt) base.setHours(9, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  schedule.value = `${base.getFullYear()}-${pad(base.getMonth() + 1)}-${pad(base.getDate())}T${pad(base.getHours())}:${pad(base.getMinutes())}`;
  schedule.open = true;
}
async function saveSchedule(publishAt: string | null) {
  const r = release.value;
  if (!r) return;
  if (await call(() => http.post<Release>(`/api/admin/releases/${r.id}/schedule`, { publishAt }), publishAt ? `Geplant für ${when(publishAt)}` : 'Termin entfernt')) schedule.open = false;
}
</script>

<template>
  <ViewFrame>
    <!-- Eine Veröffentlichung -->
    <template v-if="id">
      <RouterLink to="/releases" class="mb-3 inline-flex items-center gap-1.5 text-[14px] text-ink-3 hover:text-ink hover:no-underline"><PhArrowLeft :size="14" /> Alle Veröffentlichungen</RouterLink>
      <div v-if="loading" class="card h-40 animate-pulse bg-sunk" />
      <EmptyState v-else-if="!release" :icon="PhCalendarCheck" title="Veröffentlichung nicht gefunden" text="Vielleicht wurde sie inzwischen gelöscht." />
      <template v-else>
        <PageHeader
          :title="release.name"
          :description="
            release.status === 'published'
              ? `Veröffentlicht ${formatDate(release.publishedAt)}${release.publishedBy ? ` von ${release.publishedBy.name}` : ''}.`
              : 'Veröffentlicht wird der Stand, den die Einträge in dem Moment haben – bis dahin kannst du an ihnen weiterarbeiten.'
          "
        >
          <template v-if="release.status === 'open'">
            <button v-if="mayEdit" class="btn btn-ghost" @click="renaming = true">Umbenennen</button>
            <button v-if="mayPublish" class="btn" :disabled="busy || release.items.length === 0" @click="openSchedule"><PhCalendarBlank :size="15" /> {{ release.publishAt ? 'Termin ändern' : 'Termin' }}</button>
            <button v-if="mayPublish" class="btn btn-primary" :disabled="busy || release.items.length === 0" @click="publish"><PhRocketLaunch :size="15" weight="fill" /> Jetzt veröffentlichen</button>
          </template>
        </PageHeader>

        <div v-if="release.publishAt" class="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[12px] border border-line bg-brand-softer px-4 py-3 text-[14.5px]">
          <PhCalendarBlank :size="17" class="text-brand" />
          <span class="min-w-[min(100%,200px)] flex-1">Geht automatisch live am <strong>{{ when(release.publishAt) }}</strong><template v-if="release.scheduledBy"> · geplant von {{ release.scheduledBy.name }}</template></span>
          <button v-if="mayPublish" class="font-medium text-ink-2 hover:text-ink hover:underline" :disabled="busy" @click="saveSchedule(null)">Termin entfernen</button>
        </div>
        <div v-if="release.error" class="mb-4 flex gap-2.5 rounded-[12px] bg-draft-soft px-4 py-3 text-[14.5px] text-ink-2">
          <PhWarning :size="18" class="mt-0.5 shrink-0 text-draft" />
          <span><strong class="text-ink">Zum Termin nicht veröffentlicht.</strong> {{ release.error }}</span>
        </div>
        <div v-if="release.status === 'open' && blocked" class="mb-4 flex gap-2.5 rounded-[12px] bg-draft-soft px-4 py-3 text-[14.5px] text-ink-2">
          <PhWarning :size="18" class="mt-0.5 shrink-0 text-draft" />
          <span v-if="blocked.hidden">Diese Veröffentlichung enthält Seiten außerhalb deines Bereichs – online stellen kann sie nur, wer auf alle davon zugreifen darf.</span>
          <span v-else>Ein Eintrag wurde inzwischen gelöscht. Er wird beim Veröffentlichen übersprungen.</span>
        </div>

        <div class="card overflow-hidden">
          <EmptyState
            v-if="release.items.length === 0"
            :icon="PhCalendarCheck"
            title="Noch leer"
            text="Füge unten Seiten und Datensätze hinzu – oder direkt im Editor über den Status einer Seite („Gemeinsam veröffentlichen“)."
          />
          <table v-else class="table table-stack">
            <thead>
              <tr>
                <th>Eintrag</th>
                <th>Wo</th>
                <th>{{ release.status === 'open' ? 'Beim Veröffentlichen' : 'Stand jetzt' }}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              <tr v-for="i in release.items" :key="`${i.kind}:${i.id}`">
                <td>
                  <span class="inline-flex items-center gap-2.5">
                    <component :is="i.kind === 'page' ? PhFileText : PhDatabase" :size="16" class="shrink-0 text-ink-3" />
                    <span v-if="i.missing || i.hidden" class="text-ink-3">{{ i.title }}</span>
                    <RouterLink v-else :to="linkTo(i)" class="font-medium text-ink">{{ i.title }}</RouterLink>
                  </span>
                </td>
                <td class="text-[13.5px] text-ink-3">
                  <code v-if="i.path" class="text-[13px]">{{ i.path }}</code>
                  <template v-else-if="i.typeName">{{ i.typeName }}</template>
                </td>
                <td>
                  <span v-if="i.change" class="badge" :class="CHANGE[i.change]?.tone">{{ release.status === 'open' ? CHANGE[i.change]?.label : i.change === 'none' ? 'live' : i.change === 'changed' ? 'seitdem geändert' : 'zurückgezogen' }}</span>
                  <span v-else-if="i.missing" class="badge badge-danger">gelöscht</span>
                </td>
                <td class="text-right">
                  <button v-if="release.status === 'open' && mayEdit && !i.hidden" class="icon-btn" title="Aus der Veröffentlichung nehmen" :disabled="busy" @click="removeItem(i)"><PhX :size="16" /></button>
                </td>
              </tr>
            </tbody>
          </table>

          <!-- Hinzufügen: eine Zeile, zwei Wege -->
          <div v-if="release.status === 'open' && mayEdit" class="flex flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-surface-2 px-5 py-4">
            <FieldWrap label="Seite hinzufügen" class="w-full sm:w-[300px]">
              <PageSelect v-model="add.pageId" placeholder="Seite wählen …" title="Seite zur Veröffentlichung hinzufügen" :disabled="busy" />
            </FieldWrap>
            <FieldWrap v-if="recordTypes().length && can('records.edit')" label="Datensatz hinzufügen" class="max-w-full max-sm:w-full">
              <div class="flex flex-wrap gap-2">
                <select v-model="add.type" class="select sm:w-[170px]">
                  <option value="">Art wählen …</option>
                  <option v-for="t in recordTypes()" :key="t.key" :value="t.key">{{ t.name }}</option>
                </select>
                <select v-model="add.recordId" class="select sm:w-[230px]" :disabled="!add.type">
                  <option :value="0">{{ add.type ? (add.records.length ? 'Datensatz wählen …' : 'Keine Datensätze') : '–' }}</option>
                  <option v-for="r in add.records" :key="r.id" :value="r.id">{{ r.title }}</option>
                </select>
                <button class="btn" :disabled="!add.recordId || busy" @click="addRecord"><PhPlus :size="15" weight="bold" /> Hinzufügen</button>
              </div>
            </FieldWrap>
          </div>
        </div>
      </template>
    </template>

    <!-- Alle Veröffentlichungen -->
    <template v-else>
      <PageHeader title="Veröffentlichungen" description="Mehrere Seiten und Datensätze sammeln und gemeinsam online stellen – sofort oder zu einem Termin.">
        <button v-if="mayEdit" class="btn btn-primary" @click="creating = true"><PhPlus :size="15" weight="bold" /> Veröffentlichung</button>
      </PageHeader>
      <div class="card overflow-hidden">
        <div v-if="loading" class="h-40 animate-pulse bg-sunk" />
        <EmptyState
          v-else-if="list.length === 0"
          :icon="PhCalendarCheck"
          title="Noch keine Veröffentlichung"
          text="Eine Veröffentlichung bündelt, was zusammen online gehen soll – etwa alle Seiten einer Kampagne. Bis dahin arbeitest du wie gewohnt an den Entwürfen."
        />
        <table v-else class="table table-stack">
          <thead>
            <tr>
              <th>Name</th>
              <th>Inhalt</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in list" :key="r.id" class="cursor-pointer" @click="router.push(`/releases/${r.id}`)">
              <td><RouterLink :to="`/releases/${r.id}`" class="font-medium text-ink" @click.stop>{{ r.name }}</RouterLink></td>
              <td class="text-[13.5px] text-ink-2">{{ contents(r) }}</td>
              <td>
                <span v-if="r.status === 'published'" class="badge badge-live">veröffentlicht · {{ relativeTime(r.publishedAt) }}</span>
                <span v-else-if="r.error" class="badge badge-danger"><PhWarning :size="12" /> Termin gescheitert</span>
                <span v-else-if="r.publishAt" class="badge badge-brand"><PhCalendarBlank :size="12" /> {{ when(r.publishAt) }}</span>
                <span v-else class="badge">offen</span>
              </td>
              <td class="text-right">
                <button v-if="mayEdit" class="icon-btn icon-btn-danger" title="Löschen" @click.stop="remove(r)"><PhTrash :size="16" /></button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <NameModal :open="creating" title="Neue Veröffentlichung" subtitle="Zum Beispiel „Frühjahrskampagne“ oder „Relaunch Produkte“." confirm-label="Anlegen" :busy="busy" @close="creating = false" @submit="create" />
    <NameModal :open="renaming" title="Veröffentlichung umbenennen" :initial="release?.name" :busy="busy" @close="renaming = false" @submit="rename" />
    <Modal :open="schedule.open" title="Termin" subtitle="Zu diesem Zeitpunkt geht alles darin gemeinsam live." :width="440" @close="schedule.open = false">
      <form id="release-schedule" @submit.prevent="schedule.value && saveSchedule(new Date(schedule.value).toISOString())">
        <FieldWrap label="Veröffentlichen am" hint="Es gilt, was du zu diesem Zeitpunkt veröffentlichen darfst.">
          <input v-model="schedule.value" type="datetime-local" class="input" required />
        </FieldWrap>
      </form>
      <template #footer>
        <button class="btn" @click="schedule.open = false">Abbrechen</button>
        <button class="btn btn-primary" form="release-schedule" :disabled="busy || !schedule.value">Planen</button>
      </template>
    </Modal>
  </ViewFrame>
</template>
