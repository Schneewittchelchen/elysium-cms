<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { PhCopy, PhListMagnifyingGlass, PhPaperPlaneTilt, PhPencilSimple, PhPlus, PhTrash, PhWebhooksLogo } from '@phosphor-icons/vue';
import Modal from './Modal.vue';
import FieldWrap from './FieldWrap.vue';
import EmptyState from './EmptyState.vue';
import ToggleSwitch from './ToggleSwitch.vue';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { confirmDialog, relativeTime, toast } from '../lib/ui';

/**
 * Webhooks: Bei gewählten Ereignissen (z. B. „Seite veröffentlicht“) schickt Elysium CMS eine Nachricht an eine Adresse –
 * etwa, um den Build des Frontends anzustoßen. Mit Test-Knopf und Zustellprotokoll.
 */
interface Delivery {
  id: number;
  event: string;
  ok: boolean;
  status: number | null;
  attempts: number;
  durationMs: number;
  error: string;
  at: string;
}
interface Hook {
  id: number;
  name: string;
  url: string;
  events: string[];
  secret: string;
  active: boolean;
  last: Delivery | null;
}

const hooks = ref<Hook[]>([]);
const events = ref<{ key: string; label: string }[]>([]);
const loading = ref(true);
const eventLabel = (key: string) => (key === 'ping' ? 'Testnachricht' : (events.value.find((e) => e.key === key)?.label ?? key));

async function load() {
  try {
    const res = await http.get<{ hooks: Hook[]; events: { key: string; label: string }[] }>('/api/admin/webhooks');
    hooks.value = res.hooks;
    events.value = res.events;
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

// ---------------------------------------------------------------- Anlegen & bearbeiten
const form = reactive({ open: false, id: null as number | null, name: '', url: '', events: [] as string[], active: true, secret: '', errors: {} as Record<string, string> });
const saving = ref(false);

function openForm(hook?: Hook) {
  Object.assign(form, {
    open: true,
    id: hook?.id ?? null,
    name: hook?.name ?? '',
    url: hook?.url ?? '',
    events: hook ? [...hook.events] : ['page:afterPublish'],
    active: hook?.active ?? true,
    secret: hook?.secret ?? '',
    errors: {},
  });
}
function toggleEvent(key: string) {
  form.events = form.events.includes(key) ? form.events.filter((e) => e !== key) : [...form.events, key];
}
async function save() {
  form.errors = {};
  saving.value = true;
  try {
    const body = { name: form.name, url: form.url, events: form.events, active: form.active };
    if (form.id) await http.patch(`/api/admin/webhooks/${form.id}`, body);
    else await http.post('/api/admin/webhooks', body);
    form.open = false;
    toast.success(form.id ? 'Webhook gespeichert' : 'Webhook angelegt');
    await load();
  } catch (err) {
    form.errors = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    saving.value = false;
  }
}
async function remove(hook: Hook) {
  const ok = await confirmDialog({ title: 'Webhook löschen?', message: `„${hook.name}“ bekommt danach keine Nachrichten mehr. Das Zustellprotokoll wird mit gelöscht.`, confirmLabel: 'Löschen', danger: true });
  if (!ok) return;
  try {
    await http.del(`/api/admin/webhooks/${hook.id}`);
    toast.success('Webhook gelöscht');
    await load();
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

// ---------------------------------------------------------------- Testen & Protokoll
const testing = ref<number | null>(null);
async function test(hook: Hook) {
  testing.value = hook.id;
  try {
    const res = await http.post<Delivery>(`/api/admin/webhooks/${hook.id}/test`);
    if (res.ok) toast.success(`Testnachricht zugestellt (Antwort ${res.status}, ${res.durationMs} ms)`);
    else toast.error(`Testnachricht nicht zugestellt: ${res.error}`);
    await load();
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    testing.value = null;
  }
}

const log = reactive({ open: false, hook: null as Hook | null, items: [] as Delivery[] });
async function openLog(hook: Hook) {
  Object.assign(log, { open: true, hook, items: [] });
  try {
    log.items = (await http.get<{ deliveries: Delivery[] }>(`/api/admin/webhooks/${hook.id}/deliveries`)).deliveries;
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast.success('Kopiert'));
</script>

<template>
  <section class="mt-12">
    <div class="mb-4 flex flex-wrap items-end gap-4">
      <div class="min-w-[min(100%,200px)] flex-1">
        <h2 class="text-[20px] font-semibold tracking-[-0.02em]">Webhooks</h2>
        <p class="mt-1 max-w-[640px] text-[14.5px] leading-relaxed text-ink-3">
          Elysium CMS meldet sich bei einer Adresse, sobald etwas passiert – zum Beispiel, um nach dem Veröffentlichen den Build des Frontends anzustoßen.
        </p>
      </div>
      <button class="btn" @click="openForm()"><PhPlus :size="15" weight="bold" /> Webhook anlegen</button>
    </div>

    <div class="card overflow-hidden">
      <div v-if="loading" class="h-32 animate-pulse bg-sunk" />
      <EmptyState v-else-if="hooks.length === 0" :icon="PhWebhooksLogo" title="Noch keine Webhooks" text="Trage z. B. den Build-Hook deines Hosters ein und wähle „Seite veröffentlicht“." />
      <table v-else class="table table-stack">
        <thead>
          <tr>
            <th>Name</th>
            <th>Ereignisse</th>
            <th>Letzte Zustellung</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-for="h in hooks" :key="h.id">
            <td class="max-w-[280px]">
              <p class="flex items-center gap-2 font-medium">{{ h.name }} <span v-if="!h.active" class="badge">aus</span></p>
              <p class="truncate font-mono text-[12.5px] text-ink-3">{{ h.url }}</p>
            </td>
            <td class="text-[14px] text-ink-2">{{ h.events.map(eventLabel).join(', ') }}</td>
            <td class="text-[14px]">
              <template v-if="h.last">
                <span class="badge" :class="h.last.ok ? 'badge-live' : 'badge-draft'">{{ h.last.ok ? 'zugestellt' : 'fehlgeschlagen' }}</span>
                <span class="ml-2 text-ink-3">{{ relativeTime(h.last.at) }}</span>
                <p v-if="!h.last.ok && h.last.error" class="mt-0.5 text-[13px] text-ink-3">{{ h.last.error }}</p>
              </template>
              <span v-else class="text-ink-3">noch keine</span>
            </td>
            <td class="text-right whitespace-nowrap">
              <button class="icon-btn" title="Testnachricht senden" :disabled="testing === h.id" @click="test(h)">
                <span v-if="testing === h.id" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
                <PhPaperPlaneTilt v-else :size="16" />
              </button>
              <button class="icon-btn" title="Zustellprotokoll" @click="openLog(h)"><PhListMagnifyingGlass :size="16" /></button>
              <button class="icon-btn" title="Bearbeiten" @click="openForm(h)"><PhPencilSimple :size="16" /></button>
              <button class="icon-btn icon-btn-danger" title="Löschen" @click="remove(h)"><PhTrash :size="16" /></button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="form.open" :title="form.id ? 'Webhook bearbeiten' : 'Neuer Webhook'" :width="560" @close="form.open = false">
      <form id="webhook-form" class="flex flex-col gap-4" @submit.prevent="save">
        <FieldWrap label="Name" required hint="Wofür ist er? z. B. „Frontend neu bauen“" :error="form.errors.name">
          <input v-model="form.name" class="input" maxlength="100" data-1p-ignore />
        </FieldWrap>
        <FieldWrap label="Adresse" required hint="Dorthin schickt Elysium CMS eine POST-Anfrage mit JSON." :error="form.errors.url">
          <input v-model="form.url" class="input input-mono" placeholder="https://api.example.com/build-hook" />
        </FieldWrap>
        <FieldWrap label="Bei diesen Ereignissen" required>
          <div class="grid gap-x-4 gap-y-1 grid-cols-1 sm:grid-cols-2">
            <label v-for="e in events" :key="e.key" class="flex cursor-pointer items-start gap-2.5 py-1 text-[14.5px]">
              <input type="checkbox" class="mt-[3px] size-[15px] shrink-0 accent-brand" :checked="form.events.includes(e.key)" @change="toggleEvent(e.key)" />
              {{ e.label }}
            </label>
          </div>
        </FieldWrap>
        <ToggleSwitch v-model="form.active" label="Eingeschaltet" description="Ausgeschaltet bleibt der Webhook erhalten, bekommt aber nichts." />
        <FieldWrap v-if="form.secret" label="Geheimnis" hint="Damit ist jede Nachricht signiert: Header X-Elysium-Signature = „sha256=“ + HMAC-SHA256 des Nachrichtentexts.">
          <div class="flex items-center gap-2 rounded-sm border border-line bg-surface-2 py-1.5 pr-1.5 pl-3">
            <code class="min-w-0 flex-1 truncate text-[13px]">{{ form.secret }}</code>
            <button type="button" class="btn btn-sm" @click="copy(form.secret)"><PhCopy :size="14" /> Kopieren</button>
          </div>
        </FieldWrap>
      </form>
      <template #footer>
        <button class="btn" @click="form.open = false">Abbrechen</button>
        <button class="btn btn-primary" form="webhook-form" :disabled="saving || !form.name.trim() || !form.url.trim() || !form.events.length">{{ form.id ? 'Speichern' : 'Anlegen' }}</button>
      </template>
    </Modal>

    <Modal :open="log.open" :title="`Zustellprotokoll · ${log.hook?.name ?? ''}`" subtitle="Die letzten 50 Nachrichten, neueste zuerst" :width="680" @close="log.open = false">
      <p v-if="!log.items.length" class="py-8 text-center text-ink-3">Noch keine Zustellungen.</p>
      <table v-else class="table">
        <thead>
          <tr>
            <th>Wann</th>
            <th>Ereignis</th>
            <th>Ergebnis</th>
            <th class="text-right">Dauer</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="d in log.items" :key="d.id">
            <td class="text-[14px] whitespace-nowrap text-ink-2">{{ relativeTime(d.at) }}</td>
            <td class="text-[14px]">{{ eventLabel(d.event) }}</td>
            <td class="text-[14px]">
              <span class="badge" :class="d.ok ? 'badge-live' : 'badge-draft'">{{ d.ok ? `zugestellt (${d.status})` : 'fehlgeschlagen' }}</span>
              <span v-if="!d.ok" class="ml-2 text-ink-3">{{ d.error }}{{ d.attempts > 1 ? ` · ${d.attempts} Versuche` : '' }}</span>
            </td>
            <td class="text-right font-mono text-[13px] text-ink-3">{{ d.durationMs }} ms</td>
          </tr>
        </tbody>
      </table>
      <template #footer><button class="btn" @click="log.open = false">Schließen</button></template>
    </Modal>
  </section>
</template>
