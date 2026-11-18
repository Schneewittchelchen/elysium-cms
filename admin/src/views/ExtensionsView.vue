<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { PhCaretDown, PhPlugs, PhPuzzlePiece, PhWarningCircle } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import ToggleSwitch from '../components/ToggleSwitch.vue';
import EmptyState from '../components/EmptyState.vue';
import FieldForm from '../components/fields/FieldForm.vue';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { loadTypes } from '../lib/stores';
import { clone, toast } from '../lib/ui';
import type { Extension } from '../lib/types';

const extensions = ref<Extension[]>([]);
const loading = ref(true);
const open = ref<string | null>(null);
const drafts = reactive<Record<string, Record<string, unknown>>>({});
const errors = reactive<Record<string, Record<string, string>>>({});

async function load() {
  try {
    extensions.value = await http.get<Extension[]>('/api/admin/extensions');
    for (const e of extensions.value) drafts[e.name] = clone(e.settings);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

async function toggle(ext: Extension, enabled: boolean) {
  try {
    await http.post(`/api/admin/extensions/${ext.name}/${enabled ? 'enable' : 'disable'}`);
    ext.enabled = enabled;
    await loadTypes(true);
    toast.success(`${ext.title} ${enabled ? 'aktiviert' : 'deaktiviert'}`);
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function saveSettings(ext: Extension) {
  errors[ext.name] = {};
  try {
    const saved = await http.put<Record<string, unknown>>(`/api/admin/extensions/${ext.name}/settings`, drafts[ext.name]);
    ext.settings = saved;
    drafts[ext.name] = clone(saved);
    toast.success('Einstellungen gespeichert');
  } catch (err) {
    errors[ext.name] = fieldErrors(err);
    toast.error(errorMessage(err));
  }
}

const EVENT_LABELS: Record<string, string> = {
  'page:afterCreate': 'Seite angelegt',
  'page:afterUpdate': 'Seite geändert',
  'page:afterPublish': 'Veröffentlicht',
  'page:afterUnpublish': 'Zurückgezogen',
  'page:afterMove': 'Verschoben',
  'page:afterDelete': 'Gelöscht',
  'element:afterSave': 'Element gespeichert',
  'element:afterDelete': 'Element gelöscht',
  'media:afterUpload': 'Upload',
  'delivery:page': 'Erweitert JSON-Ausgabe',
};
</script>

<template>
  <ViewFrame>
    <PageHeader
      title="Extensions"
      description="Erweiterungen liegen als TypeScript-Module im Ordner extensions/ und werden beim Serverstart gefunden. Ein- und Ausschalten wirkt sofort."
    />

    <div v-if="loading" class="flex flex-col gap-3"><div v-for="i in 2" :key="i" class="h-24 animate-pulse rounded-md bg-sunk" /></div>

    <EmptyState
      v-else-if="extensions.length === 0"
      :icon="PhPuzzlePiece"
      title="Keine Extensions gefunden"
      text="Lege einen Ordner unter extensions/ mit einer index.ts an und starte den Server neu. Ein Beispiel steht in der README."
    />

    <ul v-else class="flex flex-col gap-3">
      <li v-for="ext in extensions" :key="ext.name" class="card overflow-hidden">
        <div class="flex items-start gap-4 p-5">
          <span class="grid size-10 shrink-0 place-items-center rounded-sm" :class="ext.enabled ? 'bg-brand-soft text-brand' : 'bg-sunk text-ink-3'">
            <PhPlugs :size="20" :weight="ext.enabled ? 'fill' : 'regular'" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-baseline gap-x-2">
              <h2 class="text-[16px]">{{ ext.title }}</h2>
              <span class="font-mono text-[13px] text-ink-3">{{ ext.name }} · v{{ ext.version }}</span>
              <span v-if="ext.author" class="text-[13px] text-ink-3">von {{ ext.author }}</span>
            </div>
            <p class="mt-1 text-[14.5px] text-ink-2">{{ ext.description }}</p>

            <div v-if="ext.error" class="mt-3 flex gap-2 rounded-sm bg-danger-soft px-3 py-2.5 text-[14px] text-danger">
              <PhWarningCircle :size="17" class="shrink-0" /> {{ ext.error }}
            </div>

            <div class="mt-3 flex flex-wrap gap-1.5">
              <span v-for="t in ext.contentTypes" :key="t.key" class="badge">Inhaltstyp: {{ t.name }}</span>
              <span v-for="e in ext.events" :key="e" class="badge">{{ EVENT_LABELS[e] ?? e }}</span>
              <span v-if="ext.hasRoutes" class="badge font-mono">/api/ext/{{ ext.name }}</span>
              <span v-for="p in ext.permissions" :key="p" class="badge">Recht: {{ p }}</span>
            </div>
          </div>
          <ToggleSwitch :model-value="ext.enabled" :disabled="!!ext.error" @update:model-value="toggle(ext, $event)" />
        </div>

        <template v-if="ext.settingsFields.length">
          <button
            class="flex w-full items-center gap-2 border-t border-line bg-surface-2 px-5 py-2.5 text-left text-[14px] font-medium text-ink-2 hover:text-ink"
            @click="open = open === ext.name ? null : ext.name"
          >
            Einstellungen
            <PhCaretDown :size="13" class="transition-transform" :class="open === ext.name && 'rotate-180'" />
          </button>
          <div v-if="open === ext.name" class="border-t border-line px-5 py-5">
            <FieldForm v-model="drafts[ext.name]!" :fields="ext.settingsFields" :errors="errors[ext.name] ?? {}" />
            <div class="mt-5 flex justify-end">
              <button class="btn btn-primary" @click="saveSettings(ext)">Speichern</button>
            </div>
          </div>
        </template>
      </li>
    </ul>
  </ViewFrame>
</template>
