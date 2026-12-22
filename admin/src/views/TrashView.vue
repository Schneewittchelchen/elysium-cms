<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { PhArrowCounterClockwise, PhDatabase, PhFileText, PhTrash } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { errorMessage, http } from '../lib/api';
import { loadPages } from '../lib/stores';
import { confirmDialog, formatDate, toast } from '../lib/ui';

/** Papierkorb: gelöschte Seiten und Datensätze wiederherstellen oder endgültig löschen */
interface Entry {
  id: number;
  kind: 'page' | 'record';
  title: string;
  info: string;
  published: boolean;
  deletedAt: string;
  deletedBy: { id: number; name: string } | null;
  canRestore: boolean;
  canPurge: boolean;
}

const router = useRouter();
const entries = ref<Entry[]>([]);
const keepDays = ref(30);
const loading = ref(true);
const busy = ref<number | null>(null);

async function load() {
  try {
    const res = await http.get<{ keepDays: number; entries: Entry[] }>('/api/admin/trash');
    entries.value = res.entries;
    keepDays.value = res.keepDays;
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

async function restore(e: Entry) {
  busy.value = e.id;
  try {
    const res = await http.post<{ kind: 'page' | 'record'; id: number; path: string | null; moved: boolean; renamed: boolean; asDraft: boolean; translations?: { lang: string; slug: string }[] }>(`/api/admin/trash/${e.id}/restore`);
    entries.value = entries.value.filter((x) => x.id !== e.id);
    if (res.kind === 'page') await loadPages();
    const notes = [res.moved ? 'liegt jetzt auf oberster Ebene, weil es die frühere übergeordnete Seite nicht mehr gibt' : '', res.renamed ? `neue Adresse ${res.path}` : '', res.asDraft ? 'als Entwurf' : '', res.translations?.length ? `neue Adresse für die Übersetzung ${[...new Set(res.translations.map((t) => t.lang.toUpperCase()))].join(', ')} (jetzt Entwurf), weil ihre alte belegt ist` : ''].filter(Boolean);
    toast.success(`„${e.title}“ wiederhergestellt${notes.length ? ` – ${notes.join(', ')}` : ''}`);
    if (res.kind === 'page') router.push(`/pages/${res.id}`);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    busy.value = null;
  }
}

async function purge(e: Entry) {
  const ok = await confirmDialog({ title: 'Endgültig löschen?', message: `„${e.title}“ lässt sich danach nicht mehr wiederherstellen.`, confirmLabel: 'Endgültig löschen', danger: true });
  if (!ok) return;
  busy.value = e.id;
  try {
    await http.del(`/api/admin/trash/${e.id}`);
    entries.value = entries.value.filter((x) => x.id !== e.id);
    toast.success('Endgültig gelöscht');
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    busy.value = null;
  }
}

async function empty() {
  const count = entries.value.filter((e) => e.canPurge).length;
  const ok = await confirmDialog({ title: 'Papierkorb leeren?', message: `${count} ${count === 1 ? 'Eintrag wird' : 'Einträge werden'} endgültig gelöscht.`, confirmLabel: 'Papierkorb leeren', danger: true });
  if (!ok) return;
  try {
    await http.del('/api/admin/trash');
    await load();
    toast.success('Papierkorb geleert');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
</script>

<template>
  <ViewFrame>
    <PageHeader title="Papierkorb" :description="`Gelöschte Seiten und Datensätze bleiben ${keepDays} Tage hier und lassen sich vollständig wiederherstellen – Seiten samt Unterseiten, Inhalten und Versionen.`">
      <button v-if="entries.some((e) => e.canPurge)" class="btn" @click="empty"><PhTrash :size="16" /> Papierkorb leeren</button>
    </PageHeader>

    <div class="card overflow-hidden">
      <EmptyState v-if="!loading && entries.length === 0" :icon="PhTrash" title="Der Papierkorb ist leer" text="Was du löschst, landet zuerst hier." />
      <table v-else class="table table-stack">
        <thead>
          <tr>
            <th>Titel</th>
            <th class="w-[190px]">Gelöscht</th>
            <th class="w-[160px]">Von</th>
            <th class="w-[310px]" />
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in entries" :key="e.id">
            <td>
              <div class="flex items-center gap-3">
                <component :is="e.kind === 'page' ? PhFileText : PhDatabase" :size="18" class="shrink-0 text-ink-3" />
                <div class="min-w-0">
                  <div class="flex items-center gap-2 font-medium">
                    <span class="truncate">{{ e.title }}</span>
                    <span v-if="e.published" class="badge badge-live shrink-0" title="War veröffentlicht – wird beim Wiederherstellen wieder öffentlich, wenn du veröffentlichen darfst">war live</span>
                  </div>
                  <div class="truncate text-[13.5px] text-ink-3">{{ e.kind === 'page' ? e.info : `Datensatz · ${e.info}` }}</div>
                </div>
              </div>
            </td>
            <td class="text-[14px] whitespace-nowrap text-ink-2 tabular-nums">{{ formatDate(e.deletedAt) }}</td>
            <td class="text-[14px]">{{ e.deletedBy?.name ?? '–' }}</td>
            <td>
              <div class="flex justify-end gap-2">
                <button v-if="e.canRestore" class="btn btn-sm" :disabled="busy === e.id" @click="restore(e)"><PhArrowCounterClockwise :size="15" /> Wiederherstellen</button>
                <button v-if="e.canPurge" class="btn btn-sm btn-ghost" :disabled="busy === e.id" @click="purge(e)">Endgültig löschen</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </ViewFrame>
</template>
