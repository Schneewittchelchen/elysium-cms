<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { PhArrowRight, PhArrowsSplit, PhPlus, PhRobot, PhTrash } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import Modal from '../components/Modal.vue';
import FieldWrap from '../components/FieldWrap.vue';
import EmptyState from '../components/EmptyState.vue';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { loadPages, pageOptions, pageStore } from '../lib/stores';
import { confirmDialog, relativeTime, toast } from '../lib/ui';
import type { Redirect } from '../lib/types';

const list = ref<Redirect[]>([]);
const loading = ref(true);
const filter = ref<'all' | 'auto' | 'manual'>('all');

async function load() {
  try {
    list.value = await http.get<Redirect[]>('/api/admin/redirects');
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(() => {
  load();
  if (!pageStore.loaded) loadPages().catch(() => null);
});

const form = reactive({
  open: false,
  fromPath: '',
  target: 'page' as 'page' | 'url',
  toPageId: null as number | null,
  toUrl: '',
  statusCode: 301 as 301 | 302,
  errors: {} as Record<string, string>,
});

function openForm() {
  Object.assign(form, { open: true, fromPath: '/', target: 'page', toPageId: null, toUrl: '', statusCode: 301, errors: {} });
}

async function create() {
  form.errors = {};
  try {
    await http.post('/api/admin/redirects', {
      fromPath: form.fromPath,
      statusCode: form.statusCode,
      ...(form.target === 'page' ? { toPageId: form.toPageId } : { toUrl: form.toUrl }),
    });
    form.open = false;
    toast.success('Weiterleitung angelegt');
    await load();
  } catch (err) {
    form.errors = fieldErrors(err);
    toast.error(errorMessage(err));
  }
}

async function remove(r: Redirect) {
  const ok = await confirmDialog({
    title: 'Weiterleitung löschen?',
    message: `${r.fromPath} führt danach ins Leere (404).`,
    confirmLabel: 'Löschen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.del(`/api/admin/redirects/${r.id}`);
    list.value = list.value.filter((x) => x.id !== r.id);
    toast.success('Weiterleitung gelöscht');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

const visible = () => list.value.filter((r) => filter.value === 'all' || (filter.value === 'auto' ? r.auto : !r.auto));
</script>

<template>
  <ViewFrame>
    <PageHeader
      title="Weiterleitungen"
      description="Wenn Seiten verschoben oder umbenannt werden, legt Mediend automatisch eine 301 von der alten Adresse an. Eigene Weiterleitungen kannst du hier ergänzen."
    >
      <button class="btn btn-primary" @click="openForm"><PhPlus :size="15" weight="bold" /> Weiterleitung</button>
    </PageHeader>

    <div class="mb-5 inline-flex gap-0.5 rounded-[9px] border border-line bg-sunk p-0.5">
      <button
        v-for="f in [
          { v: 'all', l: 'Alle' },
          { v: 'auto', l: 'Automatisch' },
          { v: 'manual', l: 'Manuell' },
        ] as const"
        :key="f.v"
        class="h-8 rounded-[7px] px-3.5 text-[14px] font-medium transition"
        :class="filter === f.v ? 'bg-surface text-ink shadow-card' : 'text-ink-2 hover:text-ink'"
        @click="filter = f.v"
      >
        {{ f.l }}
      </button>
    </div>

    <div class="card overflow-hidden">
      <div v-if="loading" class="h-40 animate-pulse bg-sunk" />
      <EmptyState
        v-else-if="visible().length === 0"
        :icon="PhArrowsSplit"
        title="Keine Weiterleitungen"
        text="Verschiebe oder benenne eine veröffentlichte Seite um – die alte URL leitet dann automatisch weiter."
      />
      <table v-else class="table">
        <thead>
          <tr>
            <th>Von</th>
            <th />
            <th>Nach</th>
            <th>Typ</th>
            <th>Aufrufe</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in visible()" :key="r.id">
            <td><code class="text-[13.5px]">{{ r.fromPath }}</code></td>
            <td class="w-8 text-ink-3"><PhArrowRight :size="14" /></td>
            <td>
              <template v-if="r.target">
                <code class="text-[13.5px]">{{ r.target }}</code>
                <span v-if="r.targetTitle" class="ml-2 text-[13px] text-ink-3">{{ r.targetTitle }}</span>
              </template>
              <span v-else class="text-[13px] text-draft">Ziel nicht (mehr) erreichbar</span>
            </td>
            <td>
              <span class="badge badge-mono">{{ r.statusCode }}</span>
              <span v-if="r.auto" class="badge ml-1" title="Automatisch beim Verschieben/Umbenennen angelegt"><PhRobot :size="12" /> auto</span>
            </td>
            <td class="text-[13.5px] text-ink-2">
              {{ r.hits }}<span v-if="r.lastHitAt" class="text-ink-3"> · {{ relativeTime(r.lastHitAt) }}</span>
            </td>
            <td class="text-right"><button class="icon-btn icon-btn-danger" title="Löschen" @click="remove(r)"><PhTrash :size="16" /></button></td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="form.open" title="Neue Weiterleitung" :width="560" @close="form.open = false">
      <form id="redirect-form" class="flex flex-col gap-4" @submit.prevent="create">
        <FieldWrap label="Alte Adresse" required hint="Pfad ohne Domain, z. B. /alte-seite" :error="form.errors.fromPath || form.errors._">
          <input v-model="form.fromPath" class="input input-mono" placeholder="/alte-seite" autofocus />
        </FieldWrap>
        <FieldWrap label="Ziel">
          <div class="mb-2 inline-flex w-fit gap-0.5 rounded-[9px] border border-line bg-sunk p-0.5">
            <button type="button" class="h-8 rounded-[7px] px-3.5 text-[14px] font-medium" :class="form.target === 'page' ? 'bg-surface shadow-card' : 'text-ink-2'" @click="form.target = 'page'">Seite</button>
            <button type="button" class="h-8 rounded-[7px] px-3.5 text-[14px] font-medium" :class="form.target === 'url' ? 'bg-surface shadow-card' : 'text-ink-2'" @click="form.target = 'url'">URL</button>
          </div>
          <select v-if="form.target === 'page'" v-model="form.toPageId" class="select">
            <option :value="null">– Seite wählen –</option>
            <option v-for="o in pageOptions" :key="o.id" :value="o.id" :disabled="o.page.kind === 'folder'">
              {{ ' '.repeat(o.depth) }}{{ o.label }} · {{ o.page.path }}
            </option>
          </select>
          <input v-else v-model="form.toUrl" class="input input-mono" placeholder="https://… oder /neuer-pfad" />
        </FieldWrap>
        <FieldWrap label="Art">
          <select v-model="form.statusCode" class="select max-w-[320px]">
            <option :value="301">301 – dauerhaft (für Suchmaschinen)</option>
            <option :value="302">302 – vorübergehend</option>
          </select>
        </FieldWrap>
      </form>
      <template #footer>
        <button class="btn" @click="form.open = false">Abbrechen</button>
        <button class="btn btn-primary" form="redirect-form">Anlegen</button>
      </template>
    </Modal>
  </ViewFrame>
</template>
