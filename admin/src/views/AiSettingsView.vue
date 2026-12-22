<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { PhSparkle } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { SECTIONS } from '../lib/sections';
import PageHeader from '../components/PageHeader.vue';
import ToggleSwitch from '../components/ToggleSwitch.vue';
import EmptyState from '../components/EmptyState.vue';
import FieldForm from '../components/fields/FieldForm.vue';
import FieldWrap from '../components/FieldWrap.vue';
import { AI_EXTENSION } from '../lib/ai';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { loadTypes } from '../lib/stores';
import { loadModules } from '../lib/session';
import { clone, toast } from '../lib/ui';
import type { Extension } from '../lib/types';

/**
 * Einstellungen → KI: alles, was die KI-Funktionen betrifft, an einem Ort – ein/aus, worüber die KI erreicht wird
 * (Claude Code oder API-Schlüssel), Modell und Ablauf. Die Werte gehören der Extension „Seiten-Assistent“.
 */
const ext = ref<Extension | null>(null);
const loading = ref(true);
const draft = ref<Record<string, unknown>>({});
/** Stand, mit dem der Entwurf verglichen wird (für „Speichern“) */
const baseline = ref('{}');
/** Zeigt, was wirklich gilt: Ohne gespeicherten Wert ist „Vor dem Ausführen zeigen“ an */
function adopt(settings: Record<string, unknown>) {
  draft.value = { ...clone(settings), confirm: settings.confirm !== false };
  baseline.value = JSON.stringify(draft.value);
}
const errors = ref<Record<string, string>>({});
const saving = ref(false);
/** Worüber die KI gerade läuft – oder warum nicht (gespeicherter Stand) */
type Status = { available: boolean; via: string | null; reason: string | null; unavailable?: string[] };
const status = ref<Status | null>(null);

async function loadStatus() {
  status.value = ext.value?.enabled ? await http.get<Status>(`/api/ext/${AI_EXTENSION}/help`).catch(() => null) : null;
}

onMounted(async () => {
  try {
    ext.value = (await http.get<Extension[]>('/api/admin/extensions')).find((e) => e.name === AI_EXTENSION) ?? null;
    adopt(ext.value?.settings ?? {});
    await Promise.all([loadStatus(), loadModels()]);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
});

const GROUPS = [
  { id: 'access', title: 'Zugang', text: 'Welcher Anbieter die KI liefert: Claude, Codex, OpenAI, Gemini oder ein anderer.', keys: ['via', 'apiKey', 'baseUrl'] },
  { id: 'model', title: 'Modell', text: 'Welches Modell die Texte schreibt – die Liste kommt direkt vom Anbieter.', keys: ['model'] },
];
/** Felder, die beim gewählten Zugang nichts zu sagen haben, bleiben weg (z. B. der Schlüssel bei Claude Code) */
const HIDDEN: Record<string, (via: string) => boolean> = {
  apiKey: (via) => via === 'claude-code' || via === 'codex',
  baseUrl: (via) => via !== 'compatible',
};
const via = computed(() => (typeof draft.value.via === 'string' ? draft.value.via : ''));
const model = computed({
  get: () => (typeof draft.value.model === 'string' ? draft.value.model : ''),
  set: (value: string) => (draft.value = { ...draft.value, model: value }),
});

// ---------------------------------------------------------------- Modelle des Anbieters
type Kind = 'api' | 'claude-code' | 'codex' | 'openai' | 'gemini' | 'compatible' | null;
const models = ref<{ kind: Kind; models: { value: string; label: string }[]; error: string | null } | null>(null);
const modelsLoading = ref(false);
/** Diese Zugänge haben ein eigenes Standardmodell – dort darf die Auswahl leer bleiben */
const hasDefault = computed(() => ['api', 'claude-code', 'codex'].includes(models.value?.kind ?? ''));
/** Die Auswahl: Liste des Anbieters, dazu das eingetragene Modell, falls es (noch) nicht darin steht */
const modelOptions = computed(() => {
  const list = models.value?.models ?? [];
  return model.value && !list.some((m) => m.value === model.value) ? [{ value: model.value, label: model.value }, ...list] : list;
});
/** Der Anbieter ist vollständig eingerichtet, hat aber keine Liste geliefert (nicht erreichbar, kennt die Abfrage nicht) */
const listFailed = computed(() => !modelsLoading.value && !!models.value?.kind && !!models.value.error);
const typed = ref(false);
const byHand = computed(() => typed.value && listFailed.value);
const modelHint = computed(() => {
  if (modelsLoading.value) return 'Die Liste wird beim Anbieter abgefragt …';
  if (models.value && !models.value.kind) return 'Sobald der Zugang oben vollständig ist (Schlüssel bzw. Adresse), stehen hier die Modelle des Anbieters zur Auswahl.';
  if (listFailed.value) return `Die Liste ließ sich nicht holen: ${models.value?.error ?? ''}`;
  return hasDefault.value ? undefined : 'Die Liste kommt direkt vom Anbieter.';
});
let seq = 0;
async function loadModels() {
  if (!ext.value?.enabled) return void (models.value = null);
  const mine = ++seq;
  modelsLoading.value = true;
  try {
    const res = await http.post<NonNullable<typeof models.value>>(`/api/ext/${AI_EXTENSION}/models`, { via: via.value, apiKey: draft.value.apiKey ?? '', baseUrl: draft.value.baseUrl ?? '' });
    if (mine === seq) models.value = res;
  } catch (err) {
    if (mine === seq) models.value = { kind: null, models: [], error: errorMessage(err) };
  } finally {
    if (mine === seq) modelsLoading.value = false;
  }
}
// Anderer Anbieter → dessen Modelle; das bisher gewählte Modell gehört zum alten Anbieter
watch(via, (now, before) => {
  if (before !== undefined && now !== before) model.value = '';
  void loadModels();
});
// Schlüssel oder Adresse getippt → kurz warten, dann die Liste neu holen
let typing: ReturnType<typeof setTimeout> | undefined;
watch(
  () => [draft.value.apiKey, draft.value.baseUrl],
  () => {
    clearTimeout(typing);
    typing = setTimeout(() => void loadModels(), 700);
  },
);
onBeforeUnmount(() => clearTimeout(typing));
/** Die Felder in Gruppen; was keiner Gruppe zugeordnet ist, steht unter „Ablauf“ */
const groups = computed(() => {
  // Zugänge, die auf diesem Server nicht gehen (Claude Code und Codex in Docker), stehen nicht zur Wahl –
  // außer sie sind schon gespeichert: Dann bleibt die Wahl lesbar, und oben steht, was zu tun ist
  const saved = (JSON.parse(baseline.value) as Record<string, unknown>).via;
  const off = new Set((status.value?.unavailable ?? []).filter((v) => v !== saved));
  const fields = (ext.value?.settingsFields ?? [])
    .filter((f) => !HIDDEN[f.key]?.(via.value))
    .map((f) => (f.key === 'via' && off.size && f.options ? { ...f, options: f.options.filter((o) => !off.has(o.value)) } : f));
  const known = new Set(GROUPS.flatMap((g) => g.keys));
  return [
    ...GROUPS.map((g) => ({ id: g.id, title: g.title, text: g.text, fields: g.keys.flatMap((k) => fields.filter((f) => f.key === k)) })),
    { id: 'flow', title: 'Ablauf', text: 'Wie der Seiten-Assistent Aufträge ausführt.', fields: fields.filter((f) => !known.has(f.key)) },
  ].filter((g) => g.fields.length);
});
const dirty = computed(() => JSON.stringify(draft.value) !== baseline.value);

async function save() {
  if (!ext.value) return;
  saving.value = true;
  errors.value = {};
  try {
    const saved = await http.put<Record<string, unknown>>(`/api/admin/extensions/${AI_EXTENSION}/settings`, draft.value);
    ext.value.settings = saved;
    adopt(saved);
    await loadStatus();
    toast.success('Einstellungen gespeichert');
  } catch (err) {
    errors.value = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    saving.value = false;
  }
}

async function toggle(enabled: boolean) {
  if (!ext.value) return;
  try {
    await http.post(`/api/admin/extensions/${AI_EXTENSION}/${enabled ? 'enable' : 'disable'}`);
    ext.value.enabled = enabled;
    await Promise.all([loadTypes(true), loadModules(), loadStatus(), loadModels()]);
    toast.success(enabled ? 'KI-Funktionen eingeschaltet' : 'KI-Funktionen ausgeschaltet');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
</script>

<template>
  <ViewFrame width="narrow">
    <SectionTabs :tabs="SECTIONS.settings" />
    <PageHeader title="KI" description="Zugang, Modell und Ablauf der KI-Funktionen.">
      <button v-if="ext" class="btn btn-primary" :disabled="!dirty || saving" @click="save">Speichern</button>
    </PageHeader>

    <div v-if="loading" class="h-64 animate-pulse rounded-md bg-sunk" />

    <EmptyState
      v-else-if="!ext"
      :icon="PhSparkle"
      title="Die KI-Funktionen sind nicht installiert"
      text="Sie kommen von der Extension „Seiten-Assistent“. Liegt ihr Ordner unter „extensions“, erscheinen hier ihre Einstellungen."
    />

    <form v-else class="divide-y divide-line border-y border-line" @submit.prevent="save">
      <section class="grid gap-6 py-10 grid-cols-1 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <h2>KI-Funktionen</h2>
          <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">Ein Schalter für alles, was mit KI arbeitet.</p>
        </div>
        <div class="flex flex-col gap-4">
          <ToggleSwitch
            :model-value="ext.enabled"
            label="KI-Funktionen einschalten"
            description="Seiten-Assistent, Hilfs-Assistent sowie „Mit KI füllen“ und „Mit KI übersetzen“ im Editor."
            @update:model-value="toggle($event)"
          />
          <p v-if="ext.error" class="rounded-[10px] bg-danger-soft px-4 py-3 text-[14px] text-danger">{{ ext.error }}</p>
        </div>
      </section>

      <section v-for="g in groups" :key="g.id" class="grid gap-6 py-10 grid-cols-1 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <h2>{{ g.title }}</h2>
          <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">{{ g.text }}</p>
        </div>
        <div class="flex flex-col gap-5">
          <template v-if="g.id === 'access' && status">
            <p v-if="status.available" class="rounded-[10px] bg-brand-softer px-4 py-3 text-[14px] text-ink-2">
              Die KI läuft gerade über <strong>{{ status.via }}</strong>.
            </p>
            <p v-else class="rounded-[10px] bg-draft-soft px-4 py-3 text-[14px] text-ink-2">{{ status.reason ?? 'Es ist kein Zugang zur KI eingerichtet.' }}</p>
          </template>
          <!-- Modell: immer eine Auswahl aus der Liste des Anbieters – getippt wird nur im Notfall (Liste nicht erreichbar) -->
          <FieldWrap v-if="g.id === 'model'" label="Modell" :error="errors.model" for="ai-model" :hint="modelHint">
            <input v-if="byHand" id="ai-model" v-model="model" class="input" maxlength="120" autocomplete="off" placeholder="Name des Modells, wie ihn der Anbieter nennt" />
            <select v-else id="ai-model" v-model="model" class="select" :disabled="modelsLoading || (!modelOptions.length && !hasDefault)">
              <option value="">{{ modelsLoading ? 'Liste wird geladen …' : hasDefault ? 'Standard des Anbieters' : modelOptions.length ? '– Modell wählen –' : 'Noch keine Liste' }}</option>
              <option v-for="m in modelOptions" :key="m.value" :value="m.value">{{ m.label }}</option>
            </select>
            <button v-if="listFailed" type="button" class="mt-2 self-start text-[13.5px] font-medium text-brand hover:underline" @click="typed = !typed">
              {{ byHand ? 'Zurück zur Auswahl' : 'Namen ausnahmsweise von Hand eintragen' }}
            </button>
          </FieldWrap>
          <FieldForm v-else v-model="draft" :fields="g.fields" :errors="errors" />
        </div>
      </section>
    </form>
  </ViewFrame>
</template>
