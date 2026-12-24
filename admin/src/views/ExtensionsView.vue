<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhCaretDown, PhDotsThree, PhHammer, PhPlugs, PhPuzzlePiece, PhTrash, PhWarningCircle } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { SECTIONS } from '../lib/sections';
import PageHeader from '../components/PageHeader.vue';
import ToggleSwitch from '../components/ToggleSwitch.vue';
import PopMenu from '../components/PopMenu.vue';
import EmptyState from '../components/EmptyState.vue';
import FieldForm from '../components/fields/FieldForm.vue';
import ExtensionBuilder from '../components/extensions/ExtensionBuilder.vue';
import ExtensionWriter from '../components/extensions/ExtensionWriter.vue';
import { AI_EXTENSION } from '../lib/ai';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { loadTypes } from '../lib/stores';
import { loadModules } from '../lib/session';
import { clone, confirmDialog, relativeTime, toast } from '../lib/ui';
import type { Extension } from '../lib/types';

// Zwei Bereiche: installierte Extensions und der Baukasten für eine eigene (in der Adresse merkbar: ?tab=neu)
const route = useRoute();
const router = useRouter();
const tab = computed<'installed' | 'new'>(() => (route.query.tab === 'neu' ? 'new' : 'installed'));
const show = (t: 'installed' | 'new') => router.replace({ query: t === 'new' ? { tab: 'neu' } : {} });

/** Liegt ein Entwurf der KI auf dem Tisch? Dann tritt der Baukasten zurück */
const writing = ref(false);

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
    await Promise.all([loadTypes(true), loadModules()]); // Inhaltstypen und Menüpunkte der Extension erscheinen/verschwinden sofort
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

// Deinstallieren (Ordner wandert in den Papierkorb) – nur, wo der Server Dateiänderungen erlaubt
const canUninstall = ref(false);
onMounted(async () => {
  const s = await http.get<{ allowed: boolean; admin: boolean }>('/api/admin/extensions/scaffold').catch(() => null);
  canUninstall.value = !!s?.allowed && !!s.admin;
});
async function uninstall(ext: Extension) {
  const parts: string[] = [];
  // Ganze Wörter statt angeklebter Endungen – so lässt sich der Satz in jede Sprache der Oberfläche übersetzen
  if (ext.usage.elements) parts.push(ext.usage.elements === 1 ? '1 Element auf Seiten' : `${ext.usage.elements} Elemente auf Seiten`);
  if (ext.usage.records) parts.push(ext.usage.records === 1 ? '1 Datensatz' : `${ext.usage.records} Datensätze`);
  const used = parts.join(' und ');
  const ok = await confirmDialog({
    title: `„${ext.title}“ deinstallieren?`,
    message:
      `Die Extension wird sofort abgeschaltet, ihr Ordner wandert in den Papierkorb (extensions/.papierkorb) und ihre Einstellungen werden gelöscht.` +
      (parts.length
        ? ' ' +
          (ext.usage.elements + ext.usage.records === 1
            ? `${used} verwendet ihre Inhaltstypen – es bleibt gespeichert, wird aber nicht mehr angezeigt oder ausgeliefert.`
            : `${used} verwenden ihre Inhaltstypen – sie bleiben gespeichert, werden aber nicht mehr angezeigt oder ausgeliefert.`)
        : ''),
    confirmLabel: 'Deinstallieren',
    danger: true,
  });
  if (!ok) return;
  try {
    const res = await http.del<{ trash: string }>(`/api/admin/extensions/${ext.name}`);
    extensions.value = extensions.value.filter((e) => e.name !== ext.name);
    await Promise.all([loadTypes(true), loadModules()]);
    toast.success(`Deinstalliert – der Ordner liegt unter ${res.trash}`);
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

/** Regelmäßige Aufgabe sofort ausführen */
const running = ref<string | null>(null);
async function runTask(ext: Extension, key: string) {
  running.value = `${ext.name}:${key}`;
  try {
    const state = await http.post<Extension['tasks'][number]>(`/api/admin/extensions/${ext.name}/tasks/${key}/run`);
    ext.tasks = ext.tasks.map((t) => (t.key === key ? state : t));
    if (state.lastOk) toast.success(`„${state.label}“ ausgeführt`);
    else toast.error(`„${state.label}“ fehlgeschlagen: ${state.lastError ?? 'unbekannter Fehler'}`);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    running.value = null;
  }
}

/** Nach dem Anlegen im Baukasten: Liste und Menü neu laden */
async function onCreated() {
  await Promise.all([load(), loadTypes(true), loadModules()]);
}

const EVENT_LABELS: Record<string, string> = {
  'element:beforeSave': 'Prüft Elemente vor dem Speichern',
  'record:beforeSave': 'Prüft Datensätze vor dem Speichern',
  'page:beforePublish': 'Prüft vor dem Veröffentlichen',
  'page:beforeDelete': 'Prüft vor dem Löschen',
  'delivery:navigation': 'Erweitert die Navigation',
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
  <ViewFrame width="narrow">
    <SectionTabs :tabs="SECTIONS.settings" />
    <PageHeader
      title="Extensions"
      description="Erweiterungen liegen als TypeScript-Module im Ordner extensions/ und werden beim Serverstart gefunden. Ein- und Ausschalten wirkt sofort."
    />

    <nav class="-mt-6 mb-8 flex gap-2 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none] border-line" role="tablist">
      <button class="tab" role="tab" :aria-selected="tab === 'installed'" @click="show('installed')">
        <PhPlugs :size="17" /> Installiert
        <span v-if="!loading" class="rounded-full bg-ink/[0.06] px-1.5 text-[12px] leading-[18px] font-medium text-ink-3 tabular-nums">{{ extensions.length }}</span>
      </button>
      <button class="tab" role="tab" :aria-selected="tab === 'new'" @click="show('new')"><PhHammer :size="17" /> Eigene erstellen</button>
    </nav>

    <div v-if="tab === 'new'" class="flex flex-col gap-8">
      <ExtensionWriter v-model:busy="writing" @created="onCreated" @show-installed="show('installed')" />
      <ExtensionBuilder v-if="!writing" :existing="extensions.map((e) => e.name)" @created="onCreated" @show-installed="show('installed')" />
    </div>

    <div v-else-if="loading" class="flex flex-col gap-3"><div v-for="i in 2" :key="i" class="h-24 animate-pulse rounded-md bg-sunk" /></div>

    <EmptyState
      v-else-if="extensions.length === 0"
      :icon="PhPuzzlePiece"
      title="Keine Extensions gefunden"
      text="Unter „Eigene erstellen“ legst du in wenigen Klicks eine an – sie ist danach direkt installiert."
    >
      <button class="btn btn-primary" @click="show('new')"><PhHammer :size="15" /> Eigene Extension erstellen</button>
    </EmptyState>

    <ul v-else class="flex flex-col gap-3">
      <li v-for="ext in extensions" :key="ext.name" class="card overflow-hidden">
        <div class="flex items-start gap-4 p-4 sm:p-5">
          <span class="grid size-10 shrink-0 max-sm:hidden place-items-center rounded-sm" :class="ext.enabled ? 'bg-brand-soft text-brand' : 'bg-sunk text-ink-3'">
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

            <div class="mt-3 flex flex-wrap gap-1.5 max-sm:[&>.badge]:h-auto max-sm:[&>.badge]:min-h-6 max-sm:[&>.badge]:max-w-full max-sm:[&>.badge]:py-0.5 max-sm:[&>.badge]:break-all max-sm:[&>.badge]:whitespace-normal">
              <RouterLink
                v-for="m in ext.enabled ? ext.modules : []"
                :key="m.key"
                :to="`/ext/${ext.name}/${m.key}`"
                class="badge badge-brand no-underline hover:no-underline"
                title="Bereich öffnen"
              >
                Bereich: {{ m.label }}
              </RouterLink>
              <span v-for="m in ext.enabled ? [] : ext.modules" :key="m.key" class="badge">Bereich: {{ m.label }}</span>
              <span v-for="t in ext.contentTypes" :key="t.key" class="badge">Inhaltstyp: {{ t.name }}</span>
              <span v-for="e in ext.events" :key="e" class="badge">{{ EVENT_LABELS[e] ?? e }}</span>
              <span v-if="ext.hasRoutes" class="badge font-mono">/api/ext/{{ ext.name }}</span>
              <span v-for="p in ext.permissions" :key="p" class="badge">Recht: {{ p }}</span>
            </div>
          </div>
          <!-- Schalter + „…“-Menü wie im Seitenbaum: Deinstallieren liegt eine Ebene tiefer, nicht direkt neben dem Schalter -->
          <div class="-my-1 flex shrink-0 items-center gap-1.5" :class="canUninstall && '-mr-2'">
            <ToggleSwitch :model-value="ext.enabled" :disabled="!!ext.error" @update:model-value="toggle(ext, $event)" />
            <PopMenu v-if="canUninstall" :width="210">
              <template #trigger>
                <button class="icon-btn icon-btn-sm" :aria-label="`Weitere Aktionen für ${ext.title}`"><PhDotsThree :size="17" weight="bold" /></button>
              </template>
              <button class="menu-item menu-item-danger" @click="uninstall(ext)"><PhTrash :size="17" /> Deinstallieren</button>
            </PopMenu>
          </div>
        </div>

        <!-- Regelmäßige Aufgaben: wann zuletzt gelaufen, sofort starten -->
        <ul v-if="ext.tasks.length" class="border-t border-line">
          <li v-for="task in ext.tasks" :key="task.key" class="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-[14px]">
            <span
              class="size-2 shrink-0 rounded-full"
              :class="task.lastOk === null ? 'bg-line-strong' : task.lastOk ? 'bg-published' : 'bg-danger'"
              :title="task.lastOk === null ? 'Noch nicht gelaufen' : task.lastOk ? 'Letzter Lauf erfolgreich' : 'Letzter Lauf fehlgeschlagen'"
            />
            <span class="font-medium">{{ task.label }}</span>
            <span class="text-ink-3">
              alle {{ task.everyMinutes }} Min. ·
              <template v-if="task.lastRunAt">zuletzt {{ relativeTime(task.lastRunAt) }}</template>
              <template v-else>noch nicht gelaufen</template>
            </span>
            <span v-if="task.lastError" class="min-w-0 truncate text-danger" :title="task.lastError">{{ task.lastError }}</span>
            <span class="flex-1" />
            <button class="btn btn-sm btn-ghost" :disabled="!ext.enabled || running === `${ext.name}:${task.key}`" @click="runTask(ext, task.key)">
              {{ running === `${ext.name}:${task.key}` ? 'Läuft …' : 'Jetzt ausführen' }}
            </button>
          </li>
        </ul>

        <RouterLink
          v-if="ext.name === AI_EXTENSION"
          to="/ki"
          class="flex w-full items-center gap-2 border-t border-line bg-surface-2 px-5 py-2.5 text-[14px] font-medium text-ink-2 hover:text-ink hover:no-underline"
        >
          Einstellungen stehen unter „KI“
        </RouterLink>
        <!-- Einstellungen nur mit den eigenen Rechten der Extension (z. B. wohin Einsendungen gehen) -->
        <p v-else-if="ext.settingsFields.length && !ext.settingsAllowed" class="border-t border-line bg-surface-2 px-5 py-2.5 text-[14px] text-ink-3">
          Einstellungen: Dafür brauchst du auch die Rechte dieser Extension.
        </p>
        <template v-else-if="ext.settingsFields.length">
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
