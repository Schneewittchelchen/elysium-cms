<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { PhBracketsCurly, PhPlus, PhPuzzlePiece, PhShapes } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { SECTIONS } from '../lib/sections';
import PageHeader from '../components/PageHeader.vue';
import EmptyState from '../components/EmptyState.vue';
import { typeIcon, FIELD_TYPE_META } from '../lib/icons';
import { deliveryOrigin, errorMessage } from '../lib/api';
import { groupTypes, loadTypes, typeStore } from '../lib/stores';
import { can } from '../lib/session';
import { toast } from '../lib/ui';

const loading = ref(true);
onMounted(async () => {
  try {
    await loadTypes(true);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <ViewFrame>
    <SectionTabs :tabs="SECTIONS.kit" />
    <PageHeader
      title="Inhaltstypen"
      eyebrow="Bausteine"
      description="Inhaltstypen legen fest, welche Felder ein Content-Element hat. Redakteure setzen daraus ihre Seiten zusammen."
    >
      <a :href="`${deliveryOrigin}/api/delivery/types.ts`" target="_blank" rel="noopener" class="btn hover:no-underline" title="Typen für alles, was die Delivery-API liefert – als types/elysium.ts ins Frontend legen">
        <PhBracketsCurly :size="16" /> TypeScript-Typen
      </a>
      <RouterLink v-if="can('contentTypes.manage')" to="/content-types/new" data-tour="ct-new" class="btn btn-primary hover:no-underline">
        <PhPlus :size="15" weight="bold" /> Neuer Typ
      </RouterLink>
    </PageHeader>

    <div v-if="loading" class="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
      <div v-for="i in 6" :key="i" class="h-[150px] animate-pulse rounded-md bg-sunk" />
    </div>

    <EmptyState v-else-if="typeStore.types.length === 0" :icon="PhShapes" title="Noch keine Inhaltstypen" text="Lege deinen ersten Typ an, z. B. „Text“ mit Überschrift und Richtext." />

    <section v-for="(g, gi) in groupTypes(typeStore.types)" v-else :key="g.name" :data-tour="gi === 0 ? 'ct-list' : undefined" class="mb-10 last:mb-0">
    <div class="mb-3 flex items-baseline gap-2">
      <h2 class="text-[17px]">{{ g.name }}</h2>
      <span class="text-[13px] text-ink-3">{{ g.types.length }}</span>
    </div>
    <ul class="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
      <li v-for="t in g.types" :key="t.key">
        <RouterLink
          :to="`/content-types/${t.key}`"
          class="group card flex h-full flex-col p-5 text-ink no-underline transition hover:-translate-y-0.5 hover:border-line-strong hover:no-underline hover:shadow-float"
        >
          <div class="flex items-start gap-3">
            <span class="grid size-11 shrink-0 place-items-center rounded-md bg-brand-soft text-brand transition-colors group-hover:bg-brand group-hover:text-on-brand">
              <component :is="typeIcon(t.icon)" :size="22" weight="duotone" />
            </span>
            <div class="min-w-0 flex-1">
              <p class="truncate text-[16px] font-semibold">{{ t.name }}</p>
              <code class="text-[12.5px] text-ink-3">{{ t.key }}</code>
            </div>
            <span v-if="t.kind === 'record'" class="badge badge-brand" title="Eigenständige Einträge unter „Datensätze“">Sammlung</span>
            <span v-if="t.readOnly" class="badge" :title="`Aus Extension ${t.source}`"><PhPuzzlePiece :size="12" /> {{ t.source }}</span>
          </div>
          <p class="mt-3 line-clamp-2 min-h-[2.6em] text-[14px] text-ink-3">{{ t.description || 'Keine Beschreibung' }}</p>
          <div class="mt-4 flex items-center gap-1 border-t border-line pt-3">
            <span
              v-for="f in t.fields.slice(0, 6)"
              :key="f.key"
              class="grid size-6 place-items-center rounded-xs bg-sunk text-ink-3"
              :title="`${f.label} (${FIELD_TYPE_META[f.type].label})`"
            >
              <component :is="FIELD_TYPE_META[f.type].icon" :size="13" />
            </span>
            <span v-if="t.fields.length > 6" class="font-mono text-[12px] text-ink-3">+{{ t.fields.length - 6 }}</span>
            <span class="flex-1" />
            <span class="font-mono text-[12px] text-ink-3">{{ t.usage ?? 0 }}× verwendet</span>
          </div>
        </RouterLink>
      </li>
    </ul>
    </section>
  </ViewFrame>
</template>
