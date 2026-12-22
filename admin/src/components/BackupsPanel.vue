<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { PhArchive, PhShieldCheck, PhTrash, PhWarning } from '@phosphor-icons/vue';
import ToggleSwitch from './ToggleSwitch.vue';
import { errorMessage, http } from '../lib/api';
import { confirmDialog, formatBytes, formatDate, relativeTime, toast } from '../lib/ui';

/** Sicherungen der ganzen Installation (Datenbank + Dateien): täglich von selbst, auf Knopfdruck, mit Aufräumen. */
interface Backup {
  name: string;
  createdAt: string;
  kind: 'auto' | 'manual' | 'update';
  label?: string;
  dbBytes: number;
  files: number;
  fileBytes: number;
  pages: number;
  /** Dateien, die schon vor der Sicherung fehlten (nicht enthalten) */
  missing?: { filename: string; name: string }[];
}
interface View {
  settings: { auto: boolean; keep: number };
  backups: Backup[];
  dir: string;
}

const view = ref<View | null>(null);
const busy = ref(false);

async function call(run: () => Promise<View>, done?: string) {
  busy.value = true;
  try {
    view.value = await run();
    if (done) toast.success(done);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    busy.value = false;
  }
}
onMounted(() => call(() => http.get<View>('/api/admin/backups')));

const create = () => call(() => http.post<View>('/api/admin/backups'), 'Sicherung angelegt und geprüft');
const save = (patch: Partial<View['settings']>) => view.value && call(() => http.put<View>('/api/admin/backups/settings', { ...view.value!.settings, ...patch }));
async function remove(b: Backup) {
  const ok = await confirmDialog({ title: 'Sicherung löschen?', message: `Die Sicherung vom ${formatDate(b.createdAt)} wird endgültig gelöscht.`, confirmLabel: 'Löschen', danger: true });
  if (ok) await call(() => http.del<View>(`/api/admin/backups/${b.name}`), 'Sicherung gelöscht');
}
</script>

<template>
  <section v-if="view" class="grid gap-6 border-b border-line py-10 grid-cols-1 @2xl:grid-cols-[220px_minmax(0,1fr)]">
    <div>
      <h2>Sicherungen</h2>
      <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">Die ganze Installation – Datenbank und hochgeladene Dateien. Jede Sicherung wird nach dem Anlegen geprüft.</p>
    </div>
    <div class="flex flex-col gap-5">
      <div class="flex flex-wrap items-center gap-x-6 gap-y-3">
        <ToggleSwitch :model-value="view.settings.auto" label="Täglich von selbst sichern" :disabled="busy" @update:model-value="save({ auto: $event })" />
        <label class="flex items-center gap-2 text-[14.5px] text-ink-2">
          Aufbewahren
          <select class="select h-9 min-h-9 w-auto py-1 text-[14px]" :value="view.settings.keep" :disabled="busy" @change="save({ keep: Number(($event.target as HTMLSelectElement).value) })">
            <option v-for="n in [3, 7, 14, 30, 60]" :key="n" :value="n">die letzten {{ n }}</option>
          </select>
        </label>
        <span class="flex-1" />
        <button type="button" class="btn" :disabled="busy" @click="create">
          <span v-if="busy" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
          <PhArchive v-else :size="16" /> Jetzt sichern
        </button>
      </div>

      <div class="overflow-hidden rounded-[12px] border border-line bg-surface">
        <p v-if="!view.backups.length" class="px-4 py-6 text-center text-[14px] text-ink-3">
          Noch keine Sicherung.{{ view.settings.auto ? ' Die erste entsteht kurz nach dem Start des Servers von selbst.' : '' }}
        </p>
        <ul v-else>
          <li v-for="b in view.backups" :key="b.name" class="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
            <PhWarning v-if="b.missing?.length" :size="18" class="shrink-0 text-draft" title="Geprüft – aber nicht alle Dateien waren vorhanden" />
            <PhShieldCheck v-else :size="18" class="shrink-0 text-published" title="Geprüft: Datenbank vollständig, alle Dateien vorhanden" />
            <div class="min-w-0 flex-1">
              <p class="text-[14.5px] font-medium">{{ formatDate(b.createdAt) }} <span class="font-normal text-ink-3">· {{ relativeTime(b.createdAt) }}</span></p>
              <p class="text-[13px] text-ink-3 sm:truncate">
                {{ b.kind === 'auto' ? 'automatisch' : b.kind === 'update' ? 'vor einem Update' : 'von Hand' }} · {{ b.pages }} Seiten · {{ b.files }} {{ b.files === 1 ? 'Datei' : 'Dateien' }} · {{ formatBytes(b.dbBytes + b.fileBytes) }} ·
                <code class="text-[12px] break-all">{{ b.name }}</code>
              </p>
              <p v-if="b.missing?.length" class="text-[13px] text-ink-2" :title="b.missing.map((m) => m.name).join(', ')">
                {{ b.missing.length === 1 ? 'Eine Datei fehlte schon vorher auf dem Server und ist nicht in der Sicherung:' : `${b.missing.length} Dateien fehlten schon vorher auf dem Server und sind nicht in der Sicherung:` }}
                {{ b.missing.slice(0, 3).map((m) => m.name).join(', ') }}{{ b.missing.length > 3 ? ' …' : '' }}
              </p>
            </div>
            <button type="button" class="icon-btn icon-btn-danger" title="Sicherung löschen" :disabled="busy" @click="remove(b)"><PhTrash :size="16" /></button>
          </li>
        </ul>
      </div>

      <p class="text-[13.5px] leading-relaxed break-words text-ink-3">
        Die Sicherungen liegen auf dem Server unter <code class="text-[12.5px]">{{ view.dir }}</code>. Zurückgespielt wird bei gestopptem Server im Terminal:
        <code class="text-[12.5px]">npm run cli -- restore &lt;name&gt;</code>. Für den Ernstfall gehört der Ordner zusätzlich auf einen anderen Rechner.
      </p>
    </div>
  </section>
</template>
