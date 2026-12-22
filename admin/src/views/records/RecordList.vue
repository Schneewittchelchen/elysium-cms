<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhMagnifyingGlass, PhPlus } from '@phosphor-icons/vue';
import { errorMessage, http } from '../../lib/api';
import { invalidateRecords, loadTypes, typeByKey } from '../../lib/stores';
import { can } from '../../lib/session';
import { relativeTime, toast } from '../../lib/ui';
import type { RecordItem } from '../../lib/types';

const route = useRoute();
const router = useRouter();
const typeKey = computed(() => route.params.type as string);
const type = computed(() => typeByKey(typeKey.value));

type Summary = Omit<RecordItem, 'data'>;
const items = ref<Summary[]>([]);
const loading = ref(true);
const query = ref('');

onMounted(async () => {
  try {
    await loadTypes();
    items.value = await http.get<Summary[]>(`/api/admin/records?type=${encodeURIComponent(typeKey.value)}`);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
});

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return q ? items.value.filter((i) => i.title.toLowerCase().includes(q)) : items.value;
});

const creating = ref(false);
async function create() {
  creating.value = true;
  try {
    const rec = await http.post<RecordItem>('/api/admin/records', { type: typeKey.value });
    invalidateRecords(typeKey.value);
    router.push(`/records/${typeKey.value}/${rec.id}`);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    creating.value = false;
  }
}

const statusOf = (r: Summary) => (r.status !== 'published' ? 'draft' : r.contentChanged ? 'changed' : 'live');
</script>

<template>
  <div class="relative h-full overflow-y-auto">
    <div class="mx-auto max-w-[1000px] px-4 pt-6 pb-24 sm:px-12 sm:pt-10">
      <div class="flex items-center gap-3">
        <h1 class="min-w-0 flex-1 truncate">{{ type?.name ?? typeKey }}</h1>
        <button v-if="can('records.edit')" data-tour="records-new" class="btn btn-primary" :disabled="creating" @click="create">
          <PhPlus :size="15" weight="bold" /> Neu
        </button>
      </div>
      <p v-if="type?.description" class="mt-1.5 text-[14.5px] text-ink-3">{{ type.description }}</p>

      <label v-if="items.length > 5" class="relative mt-7 block max-w-[360px]">
        <PhMagnifyingGlass :size="16" class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3" />
        <input v-model="query" class="input pl-10" placeholder="Suchen …" />
      </label>

      <div v-if="loading" class="mt-7 flex flex-col gap-2">
        <div v-for="i in 4" :key="i" class="h-14 animate-pulse rounded-[12px] bg-sunk" />
      </div>

      <div v-else-if="!items.length" class="mt-10 rounded-[16px] border border-dashed border-line-strong px-5 py-10 sm:px-8 sm:py-14 text-center">
        <p class="text-[16px] font-semibold">Noch keine Einträge</p>
        <p class="mt-1 text-[14px] text-ink-3">Lege den ersten Eintrag an – veröffentlicht erscheint er in der Delivery-API und überall, wo darauf verwiesen wird.</p>
        <button v-if="can('records.edit')" class="btn btn-primary mt-5" :disabled="creating" @click="create"><PhPlus :size="15" weight="bold" /> Eintrag anlegen</button>
      </div>

      <ul v-else class="mt-7 flex flex-col gap-2">
        <li v-for="r in filtered" :key="r.id">
          <RouterLink
            :to="`/records/${typeKey}/${r.id}`"
            class="flex h-14 items-center gap-3 rounded-[12px] border border-line bg-surface px-4 sm:gap-4 sm:px-5 text-ink no-underline shadow-card transition-colors hover:border-line-strong hover:no-underline"
          >
            <span
              class="size-2 shrink-0 rounded-full"
              :class="{
                'bg-published': statusOf(r) === 'live',
                'shadow-[inset_0_0_0_1.5px_var(--draft)]': statusOf(r) === 'draft',
                'bg-published shadow-[0_0_0_2px_var(--surface),0_0_0_3.5px_var(--draft)]': statusOf(r) === 'changed',
              }"
              :title="{ live: 'Live', draft: 'Entwurf', changed: 'Live – mit unveröffentlichten Änderungen' }[statusOf(r)]"
            />
            <span class="min-w-0 flex-1 truncate text-[15px] font-medium">{{ r.title }}</span>
            <span class="shrink-0 text-[13px] text-ink-3">{{ relativeTime(r.updatedAt) }}<span v-if="r.updatedBy" class="max-sm:hidden"> · {{ r.updatedBy.name }}</span></span>
          </RouterLink>
        </li>
        <li v-if="!filtered.length" class="px-1 text-[14px] text-ink-3">Nichts gefunden.</li>
      </ul>
    </div>
  </div>
</template>
