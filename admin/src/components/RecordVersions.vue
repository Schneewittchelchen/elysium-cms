<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { PhArrowCounterClockwise, PhCaretDown, PhLifebuoy, PhRocketLaunch } from '@phosphor-icons/vue';
import ElementPreview from './editor/ElementPreview.vue';
import { errorMessage, http } from '../lib/api';
import { can } from '../lib/session';
import { confirmDialog, formatDate, relativeTime, toast } from '../lib/ui';
import type { FieldDef, RecordItem } from '../lib/types';

/**
 * Versionen eines Datensatzes – wie bei Seiten: jede Veröffentlichung, dazu Sicherungen des Arbeitsstands.
 * „Wiederherstellen“ macht eine Version zum Arbeitsstand; live geht sie erst mit „Veröffentlichen“.
 */
interface Version {
  id: number;
  number: number;
  kind: 'publish' | 'backup';
  createdAt: string;
  createdBy: { id: number; name: string } | null;
  live: boolean;
}
const props = defineProps<{ recordId: number; fields: FieldDef[]; /** ändert sich nach Speichern/Veröffentlichen → neu laden */ revision?: unknown; /** Ungespeicherte Änderungen im Formular */ unsaved?: boolean }>();
const emit = defineEmits<{ restored: [record: RecordItem] }>();

const versions = ref<Version[]>([]);
const open = ref<number | null>(null);
const contents = ref<Record<number, Record<string, unknown>>>({});
const busy = ref(false);

async function load() {
  try {
    versions.value = (await http.get<{ versions: Version[] }>(`/api/admin/records/${props.recordId}/versions`)).versions;
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
onMounted(load);
watch(() => props.revision, load);

async function toggle(v: Version) {
  open.value = open.value === v.id ? null : v.id;
  if (open.value && !contents.value[v.id]) {
    try {
      contents.value[v.id] = (await http.get<{ data: Record<string, unknown> }>(`/api/admin/records/${props.recordId}/versions/${v.id}`)).data;
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
}

async function restore(v: Version) {
  const ok = await confirmDialog({
    title: `${v.kind === 'backup' ? 'Sicherung' : `Version ${v.number}`} wiederherstellen?`,
    message: `Der Inhalt vom ${formatDate(v.createdAt)} wird dein Arbeitsstand. Live ändert sich erst, wenn du veröffentlichst.${props.unsaved ? ' Ungespeicherte Änderungen im Formular gehen dabei verloren.' : ' Dein jetziger Arbeitsstand wird vorher als Sicherung abgelegt.'}`,
    confirmLabel: 'Wiederherstellen',
  });
  if (!ok) return;
  busy.value = true;
  try {
    const record = await http.post<RecordItem>(`/api/admin/records/${props.recordId}/versions/${v.id}/restore`, {});
    toast.success('Wiederhergestellt – noch nicht live');
    emit('restored', record);
    await load();
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section v-if="versions.length" class="mt-10">
    <h2 class="text-[17px] font-semibold tracking-[-0.01em]">Versionen</h2>
    <p class="mt-1 mb-4 text-[14px] text-ink-3">Jede Veröffentlichung wird festgehalten. Beim Verwerfen oder Wiederherstellen sichert Elysium CMS deinen Arbeitsstand – es geht nichts verloren.</p>
    <ol class="flex flex-col gap-2">
      <li v-for="v in versions" :key="v.id" class="overflow-hidden rounded-[14px] border bg-surface" :class="v.live ? 'border-brand/40' : 'border-line'">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
          <span class="grid size-9 shrink-0 place-items-center rounded-[10px]" :class="v.kind === 'backup' ? 'bg-sunk text-ink-3' : 'bg-brand-soft text-brand'">
            <PhLifebuoy v-if="v.kind === 'backup'" :size="17" />
            <PhRocketLaunch v-else :size="17" weight="fill" />
          </span>
          <div class="min-w-[min(calc(100%-52px),200px)] flex-1">
            <p class="flex items-center gap-2 text-[14.5px] font-medium">
              {{ v.kind === 'backup' ? 'Sicherung' : `Version ${v.number}` }}
              <span v-if="v.live" class="badge badge-live h-[22px]"><span class="size-1.5 rounded-full bg-published" /> Live</span>
            </p>
            <p class="text-[13px] break-words text-ink-3" :title="formatDate(v.createdAt)">{{ relativeTime(v.createdAt) }} · {{ v.createdBy?.name ?? 'System' }}</p>
          </div>
          <div class="ml-auto flex flex-wrap justify-end gap-2">
            <button type="button" class="btn btn-ghost btn-sm" @click="toggle(v)">
              Ansehen <PhCaretDown :size="12" class="transition-transform" :class="open === v.id && 'rotate-180'" />
            </button>
            <button v-if="can('records.edit') && !v.live" type="button" class="btn btn-sm" :disabled="busy" @click="restore(v)">
              <PhArrowCounterClockwise :size="14" /> Wiederherstellen
            </button>
          </div>
        </div>
        <div v-if="open === v.id" class="border-t border-line bg-surface-2 px-5 py-4">
          <p v-if="!contents[v.id]" class="text-[13.5px] text-ink-3">Lädt …</p>
          <ElementPreview v-else :fields="fields" :data="contents[v.id]!" />
        </div>
      </li>
    </ol>
  </section>
</template>
