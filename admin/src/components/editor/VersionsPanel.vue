<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { PhArrowCounterClockwise, PhCaretDown, PhClockCounterClockwise, PhLifebuoy, PhRocketLaunch } from '@phosphor-icons/vue';
import ElementPreview from './ElementPreview.vue';
import EmptyState from '../EmptyState.vue';
import { errorMessage, http } from '../../lib/api';
import { patchPageInStore, typeByKey } from '../../lib/stores';
import { can } from '../../lib/session';
import { confirmDialog, formatDate, relativeTime, toast } from '../../lib/ui';
import type { Page, PageVersion } from '../../lib/types';

/**
 * Versionen einer Seite: jede Veröffentlichung + automatische Sicherungen.
 * „Wiederherstellen“ lädt eine Version in den Arbeitsstand – live geht sie erst mit „Veröffentlichen“.
 */
const props = defineProps<{ pageId: number; /** ändert sich nach Veröffentlichen → Liste neu laden */ revision?: unknown; /** Es gibt Ungespeichertes in den Elementen */ unsaved?: boolean }>();
const emit = defineEmits<{ restored: [page: Page] }>();

const versions = ref<PageVersion[]>([]);
const loading = ref(true);
const open = ref<number | null>(null);
const contents = ref<Record<number, { type: string; data: Record<string, unknown>; hidden: boolean }[]>>({});
const busy = ref(false);

async function load() {
  loading.value = true;
  try {
    versions.value = await http.get<PageVersion[]>(`/api/admin/pages/${props.pageId}/versions`);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(load);
watch(() => props.revision, load);

async function toggle(v: PageVersion) {
  open.value = open.value === v.id ? null : v.id;
  if (open.value && !contents.value[v.id]) {
    try {
      const res = await http.get<{ elements: { type: string; data: Record<string, unknown>; hidden: boolean }[] }>(`/api/admin/versions/${v.id}`);
      contents.value[v.id] = res.elements;
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
}

async function restore(v: PageVersion) {
  const ok = await confirmDialog({
    title: `Version ${v.number} wiederherstellen?`,
    message: props.unsaved
      ? 'Der Inhalt dieser Version wird dein Arbeitsstand. Live ändert sich erst, wenn du veröffentlichst. Der gespeicherte Stand wird vorher als Sicherung abgelegt – was du noch nicht gespeichert hast, geht verloren.'
      : 'Der Inhalt dieser Version wird dein Arbeitsstand. Live ändert sich erst, wenn du veröffentlichst. Ungesicherte Änderungen werden vorher automatisch als Sicherung abgelegt.',
    confirmLabel: 'Wiederherstellen',
  });
  if (!ok) return;
  busy.value = true;
  try {
    const page = await http.post<Page>(`/api/admin/versions/${v.id}/restore`, {});
    patchPageInStore(page);
    toast.success(`Version ${v.number} ist jetzt dein Arbeitsstand`);
    emit('restored', page);
    await load();
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div>
    <p class="mb-5 max-w-[640px] text-[14px] text-ink-3">
      Jede Veröffentlichung wird hier festgehalten. Beim Verwerfen oder Wiederherstellen sichert Elysium CMS deinen Arbeitsstand automatisch – es geht nichts verloren.
    </p>

    <div v-if="loading" class="flex flex-col gap-2">
      <div v-for="i in 3" :key="i" class="h-[68px] animate-pulse rounded-[14px] bg-sunk" />
    </div>

    <EmptyState
      v-else-if="!versions.length"
      :icon="PhClockCounterClockwise"
      title="Noch keine Versionen"
      text="Sobald du die Seite veröffentlichst, entsteht hier die erste Version."
    />

    <ol v-else class="flex flex-col gap-2">
      <li
        v-for="v in versions"
        :key="v.id"
        class="overflow-hidden rounded-[14px] border bg-surface transition-colors"
        :class="v.live ? 'border-brand/40' : 'border-line'"
      >
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 sm:px-5">
          <span
            class="grid size-9 shrink-0 place-items-center rounded-[10px]"
            :class="v.kind === 'backup' ? 'bg-sunk text-ink-3' : 'bg-brand-soft text-brand'"
          >
            <PhLifebuoy v-if="v.kind === 'backup'" :size="17" />
            <PhRocketLaunch v-else :size="17" weight="fill" />
          </span>
          <div class="min-w-[min(calc(100%-52px),200px)] flex-1">
            <p class="flex items-center gap-2 text-[14.5px] font-medium">
              {{ v.kind === 'backup' ? 'Sicherung' : `Version ${v.number}` }}
              <span v-if="v.live" class="badge badge-live h-[22px]"><span class="size-1.5 rounded-full bg-published" /> Live</span>
            </p>
            <p class="text-[13px] break-words text-ink-3" :title="formatDate(v.createdAt)">
              {{ relativeTime(v.createdAt) }} · {{ v.createdBy?.name ?? 'System' }} · {{ v.elementCount }} {{ v.elementCount === 1 ? 'Element' : 'Elemente' }}
              <template v-if="v.note"> · {{ v.note }}</template>
            </p>
          </div>
          <div class="ml-auto flex flex-wrap justify-end gap-2">
            <button class="btn btn-ghost btn-sm" @click="toggle(v)">
              Ansehen <PhCaretDown :size="12" class="transition-transform" :class="open === v.id && 'rotate-180'" />
            </button>
            <!-- Live-Version: zurück geht es über „Änderungen verwerfen“ -->
            <button v-if="can('pages.edit') && !v.live" class="btn btn-sm" :disabled="busy" @click="restore(v)">
              <PhArrowCounterClockwise :size="14" /> Wiederherstellen
            </button>
          </div>
        </div>
        <div v-if="open === v.id" class="flex flex-col gap-3 border-t border-line bg-surface-2 px-5 py-4">
          <p v-if="!contents[v.id]" class="text-[13.5px] text-ink-3">Lädt …</p>
          <p v-else-if="!contents[v.id]!.length" class="text-[13.5px] text-ink-3">Diese Version hat keine Elemente.</p>
          <div
            v-for="(el, i) in contents[v.id]"
            v-else
            :key="i"
            class="rounded-[12px] border border-line bg-surface px-5 py-4"
            :class="el.hidden && 'opacity-60'"
          >
            <p class="mb-2 text-[12.5px] font-medium text-ink-3">{{ typeByKey(el.type)?.name ?? el.type }}<template v-if="el.hidden"> · versteckt</template></p>
            <ElementPreview v-if="typeByKey(el.type)" :fields="typeByKey(el.type)!.fields" :data="el.data" />
          </div>
        </div>
      </li>
    </ol>
  </div>
</template>
