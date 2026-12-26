<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhArrowLeft, PhCode, PhCopy, PhEye, PhLockSimple, PhTrash } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import FieldWrap from '../components/FieldWrap.vue';
import Modal from '../components/Modal.vue';
import FieldBuilder from '../components/builder/FieldBuilder.vue';
import FieldForm from '../components/fields/FieldForm.vue';
import { guardLeave } from '../lib/leave';
import { TYPE_ICONS, typeIcon } from '../lib/icons';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { loadTypes, typeStore } from '../lib/stores';
import { can } from '../lib/session';
import { confirmDialog, slugify, toast } from '../lib/ui';
import { registerUnsaved } from '../lib/unsaved';
import { FRONTEND_FRAMEWORKS, type ContentType, type FieldDef, type FrontendFramework } from '../lib/types';

const route = useRoute();
const router = useRouter();
const isNew = computed(() => route.name === 'content-type-new');

const form = ref({
  key: '',
  name: '',
  description: '',
  icon: 'Square',
  group: '',
  kind: (route.query.kind === 'record' ? 'record' : 'element') as 'element' | 'record',
  fields: [] as FieldDef[],
});
const original = ref('');

// Gerüst für die Frontend-Komponente dieses Typs – für das Framework aus den Einstellungen, im Fenster umstellbar
interface Scaffold {
  file: string;
  code: string;
  framework: FrontendFramework;
  folder: string;
}
const scaffold = ref<Scaffold | null>(null);
async function openScaffold(framework?: FrontendFramework, select?: HTMLSelectElement) {
  try {
    scaffold.value = await http.get<Scaffold>(`/api/admin/content-types/${form.value.key}/component${framework ? `?framework=${framework}` : ''}`);
  } catch (err) {
    // Auswahl zurück auf das Framework, zu dem Code und Ordner gehören – sonst kopierte man das falsche Gerüst
    if (select && scaffold.value) select.value = scaffold.value.framework;
    toast.error(errorMessage(err));
  }
}
const copyScaffold = () => scaffold.value && navigator.clipboard.writeText(scaffold.value.code).then(() => toast.success('Kopiert'));
const meta = ref<{ readOnly: boolean; source: string; usage: number }>({ readOnly: false, source: 'user', usage: 0 });
const keyTouched = ref(false);
const errors = ref<Record<string, string>>({});
const saving = ref(false);
const loading = ref(!isNew.value);
const preview = ref<Record<string, unknown>>({});

const readOnly = computed(() => meta.value.readOnly || !can('contentTypes.manage'));
const dirty = computed(() => JSON.stringify(form.value) !== original.value);

onMounted(async () => {
  loadTypes().catch(() => null); // für Gruppen-Vorschläge
  if (isNew.value) {
    original.value = JSON.stringify(form.value);
    return;
  }
  try {
    const t = await http.get<ContentType & { usage: number }>(`/api/admin/content-types/${encodeURIComponent(String(route.params.key))}`);
    form.value = { key: t.key, name: t.name, description: t.description, icon: t.icon, group: t.group ?? '', kind: t.kind ?? 'element', fields: t.fields };
    meta.value = { readOnly: t.readOnly, source: t.source, usage: t.usage };
    original.value = JSON.stringify(form.value);
  } catch (err) {
    toast.error(errorMessage(err));
    router.replace('/content-types');
  } finally {
    loading.value = false;
  }
});

// Ungespeichertes zählt auch für die Warnung beim Schließen des Tabs und bei abgelaufener Anmeldung
onBeforeUnmount(registerUnsaved(() => dirty.value && !saving.value));
guardLeave(() =>
  !dirty.value || saving.value
    ? true
    : confirmDialog({ title: 'Änderungen verwerfen?', message: 'Der Inhaltstyp hat ungespeicherte Änderungen.', confirmLabel: 'Verwerfen', danger: true }),
);

function onName(name: string) {
  form.value.name = name;
  if (isNew.value && !keyTouched.value) form.value.key = slugify(name).slice(0, 50);
}

async function save() {
  saving.value = true;
  errors.value = {};
  try {
    const body = { name: form.value.name, description: form.value.description, icon: form.value.icon, group: form.value.group, kind: form.value.kind, fields: form.value.fields };
    if (isNew.value) await http.post('/api/admin/content-types', { ...body, key: form.value.key });
    else await http.put(`/api/admin/content-types/${form.value.key}`, body);
    original.value = JSON.stringify(form.value);
    await loadTypes(true);
    toast.success('Inhaltstyp gespeichert');
    // Neue Sammlung → direkt Einträge anlegen können
    if (isNew.value) router.replace(form.value.kind === 'record' ? `/records/${form.value.key}` : `/content-types/${form.value.key}`);
  } catch (err) {
    errors.value = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    saving.value = false;
  }
}

async function remove() {
  const ok = await confirmDialog({
    title: 'Inhaltstyp löschen?',
    message: `„${form.value.name}“ wird gelöscht. Das geht nur, wenn er auf keiner Seite mehr verwendet wird.`,
    confirmLabel: 'Löschen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.del(`/api/admin/content-types/${form.value.key}`);
    original.value = JSON.stringify(form.value);
    await loadTypes(true);
    toast.success('Inhaltstyp gelöscht');
    router.push('/content-types');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
</script>

<template>
  <ViewFrame width="wide">
    <RouterLink to="/content-types" class="mb-4 inline-flex items-center gap-1.5 text-[14px] text-ink-3 hover:text-ink">
      <PhArrowLeft :size="14" /> Alle Inhaltstypen
    </RouterLink>

    <div v-if="loading" class="h-40 animate-pulse rounded-md bg-sunk" />

    <template v-else>
      <header class="mb-7 flex flex-wrap items-center gap-4">
        <span class="grid size-12 place-items-center rounded-md bg-brand-soft text-brand">
          <component :is="typeIcon(form.icon)" :size="24" weight="duotone" />
        </span>
        <div class="min-w-[min(100%,200px)] flex-1">
          <p class="eyebrow">{{ isNew ? 'Neuer Inhaltstyp' : `Inhaltstyp · ${form.key}` }}</p>
          <h1 class="truncate">{{ form.name || 'Ohne Namen' }}</h1>
        </div>
        <button
          v-if="!isNew && form.kind === 'element'"
          class="btn"
          :disabled="dirty"
          :title="dirty ? 'Bitte erst speichern' : 'Startpunkt für die Komponente im Frontend – alle Felder sind schon angebunden'"
          @click="openScaffold()"
        >
          <PhCode :size="16" /> Frontend-Gerüst
        </button>
        <template v-if="!readOnly">
          <button v-if="!isNew" class="btn btn-danger" :disabled="meta.usage > 0" :title="meta.usage ? `Wird ${meta.usage}× verwendet` : ''" @click="remove">
            <PhTrash :size="15" /> Löschen
          </button>
          <button class="btn btn-primary" data-tour="ct-save" :disabled="saving || !dirty || !form.name || !form.key" @click="save">Speichern</button>
        </template>
      </header>

      <div v-if="meta.readOnly" class="mb-6 flex gap-2.5 rounded-md border border-brand-soft bg-brand-softer px-4 py-3 text-[14px] text-ink-2">
        <PhLockSimple :size="18" class="shrink-0 text-brand" />
        Dieser Typ kommt aus der Extension „{{ meta.source }}“ und ist im Code definiert – hier nur lesbar.
      </div>

      <div class="grid items-start gap-6 grid-cols-1 @5xl:grid-cols-[minmax(0,1fr)_420px]">
        <div class="flex flex-col gap-6">
          <section class="card flex flex-col gap-5 p-6">
            <!-- Art: Baustein für Seiten oder eigenständige Sammlung -->
            <FieldWrap label="Art" :hint="!isNew && meta.usage ? 'Lässt sich nur ändern, solange der Typ nirgends verwendet wird.' : undefined">
              <div class="grid gap-2 grid-cols-1 sm:grid-cols-2" data-tour="ct-kind">
                <button
                  v-for="k in (['element', 'record'] as const)"
                  :key="k"
                  type="button"
                  class="flex flex-col items-start gap-0.5 rounded-[12px] border px-4 py-3 text-left transition-colors"
                  :class="form.kind === k ? 'border-brand bg-brand-softer shadow-[inset_0_0_0_1px_var(--brand)]' : 'border-line hover:border-line-strong'"
                  :disabled="readOnly || (!isNew && meta.usage > 0)"
                  @click="form.kind = k"
                >
                  <span class="text-[14.5px] font-semibold">{{ k === 'element' ? 'Element' : 'Datensatz (Sammlung)' }}</span>
                  <span class="text-[13px] text-ink-3">{{ k === 'element' ? 'Baustein auf Seiten – Hero, Text, FAQ …' : 'Eigenständige Einträge – News, Produkte, Team …' }}</span>
                </button>
              </div>
            </FieldWrap>
            <div class="grid gap-5 grid-cols-1 sm:grid-cols-2" data-tour="ct-name">
              <FieldWrap label="Name" required :error="errors.name">
                <input class="input" :value="form.name" :disabled="readOnly" maxlength="80" @input="onName(($event.target as HTMLInputElement).value)" />
              </FieldWrap>
              <FieldWrap label="Schlüssel" :error="errors.key" :hint="isNew ? 'Wird im JSON als „type“ ausgegeben. Später nicht mehr änderbar.' : 'Nicht änderbar.'">
                <input
                  v-model="form.key"
                  class="input input-mono"
                  :disabled="!isNew || readOnly"
                  maxlength="50"
                  @input="keyTouched = true"
                />
              </FieldWrap>
            </div>
            <div class="grid gap-5" :class="form.kind === 'element' && 'sm:grid-cols-[1fr_240px]'">
              <FieldWrap label="Beschreibung" hint="Hilft Redakteuren bei der Auswahl.">
                <input v-model="form.description" class="input" :disabled="readOnly" maxlength="300" />
              </FieldWrap>
              <FieldWrap v-if="form.kind === 'element'" label="Gruppe" hint="Bestehende wählen oder neue eintippen.">
                <input v-model="form.group" class="input" list="type-groups" placeholder="z. B. Text, Medien, Slider" :disabled="readOnly" maxlength="40" />
                <datalist id="type-groups">
                  <option v-for="g in [...new Set(typeStore.types.map((t) => t.group).filter(Boolean))]" :key="g" :value="g" />
                </datalist>
              </FieldWrap>
            </div>
            <FieldWrap label="Icon">
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="(icon, name) in TYPE_ICONS"
                  :key="name"
                  type="button"
                  class="grid size-9 place-items-center rounded-sm border transition-colors"
                  :class="form.icon === name ? 'border-brand bg-brand-soft text-brand' : 'border-line text-ink-2 hover:border-line-strong hover:text-ink'"
                  :title="String(name)"
                  :disabled="readOnly"
                  @click="form.icon = String(name)"
                >
                  <component :is="icon" :size="18" :weight="form.icon === name ? 'duotone' : 'regular'" />
                </button>
              </div>
            </FieldWrap>
          </section>

          <section data-tour="ct-fields">
            <div class="mb-3 flex items-baseline gap-2">
              <h2>Felder</h2>
              <span class="font-mono text-[13px] text-ink-3">{{ form.fields.length }}</span>
            </div>
            <FieldBuilder v-model="form.fields" :read-only="readOnly" :errors="errors" />
          </section>
        </div>

        <!-- Live-Vorschau -->
        <aside class="card sticky top-6 overflow-hidden" data-tour="ct-preview">
          <header class="flex items-center gap-2 border-b border-line bg-surface-2 px-4 py-3">
            <PhEye :size="16" class="text-ink-3" />
            <span class="text-[14px] font-semibold">So sieht es für Redakteure aus</span>
          </header>
          <div class="max-h-[70vh] overflow-y-auto p-5">
            <FieldForm v-model="preview" :fields="form.fields" />
          </div>
        </aside>
      </div>
    </template>

    <Modal :open="!!scaffold" :title="scaffold?.file ?? ''" subtitle="Gerüst für die Frontend-Komponente: alle Felder sind angebunden, Aufbau und Gestaltung machst du selbst." :width="820" @close="scaffold = null">
      <div v-if="scaffold" class="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <label class="flex items-center gap-2 text-[14px] text-ink-2">
          Framework
          <select :value="scaffold.framework" class="select h-9 min-h-9 w-auto py-1 text-[14px]" @change="openScaffold(($event.target as HTMLSelectElement).value as FrontendFramework, $event.target as HTMLSelectElement)">
            <option v-for="f in FRONTEND_FRAMEWORKS" :key="f.key" :value="f.key">{{ f.label }}</option>
          </select>
        </label>
        <p class="min-w-0 text-[13.5px] text-ink-3">Gehört in den Ordner <code>{{ scaffold.folder }}</code></p>
      </div>
      <pre class="max-h-[54vh] overflow-auto rounded-sm border border-line bg-surface-2 p-4 font-mono text-[12.5px] leading-relaxed">{{ scaffold?.code }}</pre>
      <template #footer>
        <button class="btn" @click="scaffold = null">Schließen</button>
        <button class="btn btn-primary" @click="copyScaffold"><PhCopy :size="15" /> Kopieren</button>
      </template>
    </Modal>
  </ViewFrame>
</template>
