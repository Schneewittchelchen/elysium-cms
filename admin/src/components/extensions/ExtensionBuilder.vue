<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { PhArrowRight, PhCheckCircle, PhDownloadSimple, PhFolderPlus } from '@phosphor-icons/vue';
import FieldWrap from '../FieldWrap.vue';
import ToggleSwitch from '../ToggleSwitch.vue';
import { emptyDraft, generateExtension, validateDraft, type ExtensionDraft } from '../../lib/extensionTemplate';
import { errorMessage, fieldErrors, http } from '../../lib/api';
import { slugify, storage, toast } from '../../lib/ui';

/**
 * Eigene Extension anlegen – bewusst kurz: Titel, ein paar Schalter, ein Knopf.
 * Alles Weitere (Felder, Adressen, Namen) bekommt sinnvolle Startwerte und wird danach direkt im Code angepasst.
 * Der Server erzeugt die Datei selbst aus diesen Angaben; Code aus dem Browser nimmt er nicht an.
 */
const props = defineProps<{ existing: string[] }>();
const emit = defineEmits<{ created: []; 'show-installed': [] }>();

interface Choice {
  title: string;
  name: string;
  description: string;
  module: boolean;
  contentType: boolean;
  events: boolean;
  settings: boolean;
}
const blank = (): Choice => ({ title: '', name: '', description: '', module: true, contentType: false, events: false, settings: false });
const store = storage<Choice | null>('extension-setup', null);
const form = reactive<Choice>({ ...blank(), ...(store.get() ?? {}) });
watch(form, (v) => store.set({ ...v }), { deep: true });

/**
 * Nur die Startpunkte, die das Grundgerüst prägen. Alles andere (eigene API, JSON erweitern, regelmäßige Aufgaben,
 * eigene Backend-Seite …) geht per Code – der erzeugte Code listet es am Ende als Spickzettel auf.
 */
const PARTS: { key: 'module' | 'contentType' | 'events' | 'settings'; label: string; description: string }[] = [
  { key: 'module', label: 'Eigener Bereich im Backend mit eigenen Datensätzen', description: 'Ein Menüpunkt mit Übersicht, Tabelle und Formular – z. B. für News, Termine oder Abonnenten. Die Einträge sind auch über die API abrufbar.' },
  { key: 'contentType', label: 'Eigenes Content-Element', description: 'Ein Inhaltstyp, der im Dialog „Element hinzufügen“ erscheint.' },
  { key: 'events', label: 'Auf Ereignisse reagieren', description: 'Mitbekommen, wenn veröffentlicht oder gespeichert wird – und vor dem Speichern prüfen oder ablehnen.' },
  { key: 'settings', label: 'Einstellungen im Backend', description: 'Ein Formular unter „Installiert“ – z. B. für eine Adresse oder einen API-Schlüssel.' },
];

// Der Ordnername folgt dem Titel, bis man ihn selbst ändert
const editName = ref(false);
const nameTouched = ref(!!form.name && form.name !== slugify(form.title));
function onTitle(title: string) {
  form.title = title;
  if (!nameTouched.value) form.name = title.trim() ? slugify(title).slice(0, 41) : '';
}

/** Aus den wenigen Angaben wird die vollständige Beschreibung für die Vorlage – mit sinnvollen Startwerten */
const draft = computed<ExtensionDraft>(() => {
  const base = emptyDraft();
  const title = form.title.trim();
  return {
    ...base,
    name: form.name,
    title,
    description: form.description.trim(),
    // Eigener Bereich: Datensatz-Typ (Schlüssel = Ordnername) + Menüpunkt, der ihn verwaltet
    records: { ...base.records, enabled: form.module, key: form.name, name: title },
    module: { enabled: form.module, key: 'uebersicht', label: title },
    contentType: {
      ...base.contentType,
      enabled: form.contentType,
      // Datensatz-Typ und Content-Element brauchen verschiedene Schlüssel
      key: form.module ? `${form.name}-element` : form.name,
      name: title,
      fields: [
        { key: 'headline', label: 'Überschrift', type: 'text', required: true },
        { key: 'text', label: 'Text', type: 'textarea' },
      ],
    },
    events: form.events ? ['page:afterPublish', 'element:afterSave'] : [],
    guard: { enabled: form.events },
    settings: { ...base.settings, enabled: form.settings },
  };
});

const created = ref<{ name: string; path: string; found: boolean } | null>(null);
const serverErrors = ref<Record<string, string>>({});
watch(form, () => (serverErrors.value = {}), { deep: true });

const nameError = computed(() => {
  if (!form.name) return undefined;
  if (serverErrors.value.name) return serverErrors.value.name;
  if (props.existing.includes(form.name) && created.value?.name !== form.name) return 'Eine Extension mit diesem Namen gibt es schon – bitte einen anderen wählen.';
  return validateDraft(draft.value).name;
});
const valid = computed(() => !!form.title.trim() && !nameError.value && Object.keys(validateDraft(draft.value)).length === 0);
// Das Feld für den Ordnernamen klappt nur von selbst auf, wenn der Name schon vergeben ist (nicht beim Tippen des Titels)
const nameTaken = computed(() => !!serverErrors.value.name || (props.existing.includes(form.name) && created.value?.name !== form.name));
watch(nameTaken, (taken) => taken && (editName.value = true), { immediate: true });

// ---------------------------------------------------------------- Anlegen
const scaffold = ref<{ allowed: boolean; admin: boolean; reason?: string } | null>(null);
onMounted(async () => {
  scaffold.value = await http.get<{ allowed: boolean; admin: boolean; reason?: string }>('/api/admin/extensions/scaffold').catch(() => null);
});
const canCreate = computed(() => !!scaffold.value?.allowed && !!scaffold.value.admin);
const creating = ref(false);
let poll: ReturnType<typeof setInterval> | undefined;
onBeforeUnmount(() => clearInterval(poll));

async function createOnServer() {
  creating.value = true;
  try {
    const res = await http.post<{ path: string }>('/api/admin/extensions/scaffold', draft.value);
    created.value = { name: form.name, path: res.path, found: false };
    watchForRestart(form.name);
  } catch (err) {
    serverErrors.value = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    creating.value = false;
  }
}

/** Der Server findet Extensions beim Start. In der Entwicklung startet er von selbst neu – dann taucht sie hier auf. */
function watchForRestart(name: string) {
  clearInterval(poll);
  let tries = 0;
  poll = setInterval(async () => {
    const list = await http.get<{ name: string }[]>('/api/admin/extensions').catch(() => null); // während des Neustarts schlägt das kurz fehl
    if (list?.some((e) => e.name === name) && created.value?.name === name) {
      created.value.found = true;
      clearInterval(poll);
      emit('created');
    } else if (++tries > 40) clearInterval(poll);
  }, 1500);
}

function download() {
  const url = URL.createObjectURL(new Blob([generateExtension(draft.value)], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'index.ts';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast.success(`Heruntergeladen – ablegen unter extensions/${form.name}/index.ts`);
}

function startNext() {
  clearInterval(poll);
  created.value = null;
  Object.assign(form, blank());
  nameTouched.value = false;
  editName.value = false;
}
</script>

<template>
  <div class="max-w-[720px]">
    <!-- Angelegt -->
    <section v-if="created" class="card flex flex-col gap-4 p-7">
      <h2 class="flex items-center gap-2.5 text-[19px]"><PhCheckCircle :size="24" weight="fill" class="text-published" /> „{{ form.title }}“ ist angelegt</h2>
      <p class="text-[15px] leading-relaxed text-ink-2">
        Der Code liegt unter <code class="rounded-xs bg-sunk px-1.5 py-0.5 font-mono text-[13.5px]">{{ created.path }}</code> – dort passt du ihn an (die Stellen sind mit <code class="rounded-xs bg-sunk px-1 font-mono text-[13.5px]">TODO</code> markiert).
      </p>
      <p v-if="created.found" class="text-[15px] leading-relaxed text-ink-2">
        Sie ist installiert und eingeschaltet<template v-if="form.module"> – der neue Bereich steht links im Menü unter „Erweiterungen“</template>.
      </p>
      <p v-else class="flex items-center gap-2.5 text-[14.5px] text-ink-3">
        <span class="size-2 shrink-0 animate-pulse rounded-full bg-draft" />
        Warte auf den Neustart des Servers … (in der Entwicklung passiert das von selbst, sonst bitte einmal neu starten)
      </p>
      <div class="flex flex-wrap gap-2 pt-1">
        <RouterLink v-if="created.found && form.module" :to="`/ext/${created.name}/uebersicht`" class="btn btn-primary hover:no-underline">Bereich öffnen <PhArrowRight :size="15" /></RouterLink>
        <button v-if="created.found" type="button" class="btn" :class="!form.module && 'btn-primary'" @click="emit('show-installed')">Zu „Installiert“</button>
        <button type="button" class="btn" :class="!created.found && 'btn-ghost'" @click="startNext">Weitere anlegen</button>
      </div>
    </section>

    <form v-else class="flex flex-col gap-5" @submit.prevent="canCreate ? createOnServer() : download()">
      <section class="card flex flex-col gap-5 p-7">
        <FieldWrap label="Wie soll die Extension heißen?" required>
          <input :value="form.title" class="input min-h-11 text-[16px]" maxlength="80" placeholder="z. B. Newsletter-Sync" @input="onTitle(($event.target as HTMLInputElement).value)" />
        </FieldWrap>

        <!-- Ordnername: ergibt sich aus dem Titel, ändern nur bei Bedarf -->
        <FieldWrap v-if="editName" label="Ordnername" :error="nameError" hint="Kleinbuchstaben, Ziffern und Bindestriche.">
          <div class="flex">
            <span class="addon shrink-0">extensions/</span>
            <input v-model="form.name" class="input input-mono rounded-l-none" maxlength="41" @input="nameTouched = true" />
          </div>
        </FieldWrap>
        <p v-else-if="form.name" class="-mt-2 text-[13.5px] text-ink-3">
          Ordner: <span class="font-mono text-ink-2">extensions/{{ form.name }}</span>
          <button type="button" class="ml-2 font-medium text-brand hover:underline" @click="editName = true">ändern</button>
          <span v-if="nameError && form.title.trim().length > 2" class="mt-1 block text-xs font-medium text-danger">{{ nameError }}</span>
        </p>

        <FieldWrap label="Was macht sie? (optional)">
          <input v-model="form.description" class="input" maxlength="200" placeholder="Ein Satz genügt" />
        </FieldWrap>
      </section>

      <section class="card p-7">
        <h2 class="text-[17px]">Was soll sie können?</h2>
        <p class="mt-1 text-[14px] text-ink-3">
          Für das Gewählte steht ein lauffähiges Beispiel im Code. Alles Weitere – eigene API, JSON erweitern, regelmäßige Aufgaben, eigene Backend-Seiten –
          ergänzt du jederzeit per Code; am Ende der Datei steht dazu ein Spickzettel.
        </p>
        <div class="mt-5 flex flex-col gap-4">
          <ToggleSwitch v-for="p in PARTS" :key="p.key" v-model="form[p.key]" :label="p.label" :description="p.description" />
        </div>
      </section>

      <div class="flex flex-wrap items-center gap-3">
        <button v-if="canCreate" class="btn btn-primary h-11 px-5 text-[15px]" :disabled="!valid || creating">
          <PhFolderPlus :size="17" /> {{ creating ? 'Wird angelegt …' : 'Extension anlegen' }}
        </button>
        <button v-else class="btn btn-primary h-11 px-5 text-[15px]" :disabled="!valid"><PhDownloadSimple :size="17" /> Code herunterladen</button>
        <button v-if="canCreate" type="button" class="btn btn-ghost" :disabled="!valid" title="Statt anzulegen: index.ts herunterladen" @click="download">
          <PhDownloadSimple :size="15" /> Nur herunterladen
        </button>
      </div>

      <p class="text-[13.5px] leading-relaxed text-ink-3">
        <template v-if="canCreate">Ordner und Datei entstehen auf dem Server, die Extension ist danach direkt eingeschaltet. Vorhandene Extensions werden nie überschrieben.</template>
        <template v-else-if="scaffold && !scaffold.allowed">{{ scaffold.reason }}</template>
        <template v-else-if="scaffold && !scaffold.admin">Auf dem Server anlegen dürfen nur Administratoren. Lege die heruntergeladene Datei unter extensions/{{ form.name || '<name>' }}/index.ts ab.</template>
        <template v-else>Lege die heruntergeladene Datei unter extensions/{{ form.name || '<name>' }}/index.ts ab und starte den Server neu.</template>
      </p>
    </form>
  </div>
</template>
