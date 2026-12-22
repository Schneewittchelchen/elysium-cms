<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { PhClockCounterClockwise } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { errorMessage, http } from '../lib/api';
import { formatDate, toast } from '../lib/ui';
import type { AuditEntry } from '../lib/types';

const PAGE = 50;
const entries = ref<AuditEntry[]>([]);
const loading = ref(true);
const more = ref(true);

async function load() {
  loading.value = true;
  try {
    const next = await http.get<AuditEntry[]>(`/api/admin/audit?limit=${PAGE}&offset=${entries.value.length}`);
    entries.value.push(...next);
    more.value = next.length === PAGE;
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const AREA: Record<string, string> = {
  page: 'Seite',
  user: 'Benutzer',
  role: 'Rolle',
  token: 'API',
  extension: 'Extension',
  media: 'Medien',
  contentType: 'Inhaltstyp',
  settings: 'System',
  system: 'System',
};
</script>

<template>
  <ViewFrame>
    <PageHeader title="Verlauf" description="Wer hat wann was geändert – inklusive Anmeldesperren und Rechteänderungen." />

    <div class="card overflow-hidden">
      <EmptyState v-if="!loading && entries.length === 0" :icon="PhClockCounterClockwise" title="Noch keine Einträge" />
      <table v-else class="table table-stack">
        <thead>
          <tr>
            <th class="w-[170px]">Zeitpunkt</th>
            <th class="w-[110px]">Bereich</th>
            <th>Ereignis</th>
            <th class="w-[160px]">Person</th>
            <th class="w-[130px]">IP</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in entries" :key="e.id">
            <td class="text-[14px] whitespace-nowrap text-ink-2 tabular-nums">{{ formatDate(e.createdAt) }}</td>
            <td><span class="badge">{{ AREA[e.entity] ?? e.entity }}</span></td>
            <td>{{ e.summary }}</td>
            <td class="text-[14px]">{{ e.user ?? 'System' }}</td>
            <td class="font-mono text-[13px] text-ink-3">{{ e.ip ?? '–' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="more && entries.length" class="mt-4 flex justify-center">
      <button class="btn" :disabled="loading" @click="load">Ältere laden</button>
    </div>
  </ViewFrame>
</template>
