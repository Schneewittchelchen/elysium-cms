<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhDatabase, PhPlus } from '@phosphor-icons/vue';
import { errorMessage, http } from '../../lib/api';
import { typeIcon } from '../../lib/icons';
import { loadTypes, typeByKey } from '../../lib/stores';
import { can } from '../../lib/session';
import { toast } from '../../lib/ui';
import type { RecordType } from '../../lib/types';

/** Datensätze: links die Sammlungen (Datensatz-Typen), rechts Liste bzw. Editor */
const route = useRoute();
const router = useRouter();
const types = ref<RecordType[]>([]);
const loading = ref(true);
const current = computed(() => (route.params.type as string | undefined) ?? null);
/** Einträge, die eine Extension in ihrem eigenen Bereich zeigt (z. B. Formulare): ohne die Liste der Sammlungen daneben */
const standalone = computed(() => !!current.value && typeByKey(current.value)?.menu === false);

async function load() {
  try {
    types.value = await http.get<RecordType[]>('/api/admin/record-types');
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(async () => {
  await Promise.all([load(), loadTypes()]);
  if (!current.value && types.value[0]) router.replace(`/records/${types.value[0].key}`);
});
// Anzahl aktuell halten, wenn Datensätze angelegt/gelöscht werden
watch(() => route.fullPath, load);
</script>

<template>
  <div class="flex h-full max-lg:flex-col">
    <!-- Schmal: die Sammlungen als Zeile über der Liste, im Eintrag selbst ausgeblendet -->
    <aside v-if="!standalone" class="flex shrink-0 flex-col border-line bg-surface-2/70 max-lg:border-b lg:w-[260px] lg:border-r" :class="route.name !== 'records' && current && 'max-lg:hidden'">
      <header class="flex items-center gap-2 px-4 pt-5 pb-3 lg:px-5 lg:pt-7 lg:pb-4">
        <h2 class="text-[22px] font-semibold tracking-[-0.03em]">Datensätze</h2>
      </header>
      <nav class="px-3 max-lg:flex max-lg:gap-1 max-lg:overflow-x-auto max-lg:pb-3 lg:flex-1 lg:overflow-y-auto lg:pb-6" data-tour="records-types">
        <div v-if="loading" class="flex flex-col gap-1.5 px-1">
          <div v-for="i in 3" :key="i" class="h-9 animate-pulse rounded-[10px] bg-sunk" />
        </div>
        <RouterLink
          v-for="t in types"
          :key="t.key"
          :to="`/records/${t.key}`"
          class="flex h-10 max-lg:shrink-0 lg:mb-1 items-center gap-2.5 rounded-[10px] px-3 text-[14.5px] text-ink no-underline transition-colors hover:no-underline"
          :class="current === t.key ? 'bg-ink/[0.07] font-medium' : 'hover:bg-ink/[0.045]'"
        >
          <component :is="typeIcon(t.icon)" :size="17" :class="current === t.key ? 'text-brand' : 'text-ink-3'" />
          <span class="min-w-0 flex-1 truncate">{{ t.name }}</span>
          <span class="font-mono text-[12px] text-ink-3 tabular-nums">{{ t.count }}</span>
        </RouterLink>
        <p v-if="!loading && !types.length" class="px-3 text-[13.5px] text-ink-3">Noch keine Sammlungen.</p>
        <RouterLink
          v-if="can('contentTypes.manage')"
          to="/content-types/new?kind=record"
          data-tour="records-add-type"
          class="flex h-10 max-lg:shrink-0 max-lg:whitespace-nowrap lg:mt-2 items-center gap-2.5 rounded-[10px] px-3 text-[14px] text-ink-3 no-underline transition-colors hover:bg-ink/[0.045] hover:text-ink hover:no-underline"
        >
          <PhPlus :size="15" /> Sammlung anlegen
        </RouterLink>
      </nav>
    </aside>
    <section class="min-h-0 min-w-0 flex-1">
      <RouterView v-if="current" :key="route.fullPath" />
      <div v-else-if="!loading" class="grid h-full place-items-center px-8">
        <div class="max-w-[440px] text-center">
          <span class="mx-auto grid size-12 place-items-center rounded-[14px] bg-brand-soft text-brand"><PhDatabase :size="24" /></span>
          <h2 class="mt-4 text-[20px] font-semibold tracking-[-0.02em]">Inhalte ohne eigene Seite</h2>
          <p class="mt-2 text-[14.5px] text-ink-3">
            News, Produkte, Teammitglieder oder Footer-Texte: Lege dafür eine Sammlung an. Einträge daraus bindest du per Verweis-Feld in Seiten ein oder
            holst sie direkt über <code class="font-mono text-[13px]">/api/delivery/records/&lt;typ&gt;</code>.
          </p>
          <RouterLink v-if="can('contentTypes.manage')" to="/content-types/new?kind=record" class="btn btn-primary mt-5 hover:no-underline">
            <PhPlus :size="15" weight="bold" /> Sammlung anlegen
          </RouterLink>
        </div>
      </div>
    </section>
  </div>
</template>
