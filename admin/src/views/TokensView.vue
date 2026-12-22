<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { PhCheckCircle, PhCopy, PhKey, PhPlus, PhTrash, PhWarning } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { SECTIONS } from '../lib/sections';
import PageHeader from '../components/PageHeader.vue';
import Modal from '../components/Modal.vue';
import FieldWrap from '../components/FieldWrap.vue';
import EmptyState from '../components/EmptyState.vue';
import WebhooksPanel from '../components/WebhooksPanel.vue';
import { can } from '../lib/session';
import { deliveryOrigin, errorMessage, fieldErrors, http } from '../lib/api';
import { confirmDialog, formatDate, relativeTime, toast } from '../lib/ui';
import type { ApiToken } from '../lib/types';

const tokens = ref<ApiToken[]>([]);
const loading = ref(true);

async function load() {
  try {
    tokens.value = await http.get<ApiToken[]>('/api/admin/tokens');
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const form = reactive({ open: false, name: '', scope: 'delivery' as ApiToken['scope'], expires: '' as '' | '30' | '90' | '365', password: '', errors: {} as Record<string, string> });
const created = ref<string | null>(null);

function openForm() {
  Object.assign(form, { open: true, name: '', scope: 'delivery', expires: '', password: '', errors: {} });
  created.value = null;
}

async function create() {
  form.errors = {};
  try {
    const res = await http.post<{ token: string }>('/api/admin/tokens', {
      name: form.name,
      scope: form.scope,
      expiresInDays: form.expires ? Number(form.expires) : null,
      currentPassword: form.password,
    });
    form.password = '';
    created.value = res.token;
    await load();
  } catch (err) {
    form.errors = fieldErrors(err);
    toast.error(errorMessage(err));
  }
}

async function revoke(t: ApiToken) {
  const ok = await confirmDialog({
    title: 'Token widerrufen?',
    message: `Alle Anwendungen, die „${t.name}“ nutzen, verlieren sofort den Zugriff.`,
    confirmLabel: 'Widerrufen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.del(`/api/admin/tokens/${t.id}`);
    toast.success('Token widerrufen');
    await load();
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

function copy(text: string) {
  navigator.clipboard.writeText(text).then(() => toast.success('Kopiert'));
}

const SCOPES = [
  { v: 'delivery', t: 'Delivery', d: 'Nur veröffentlichte Seiten' },
  { v: 'preview', t: 'Preview', d: 'Zusätzlich Entwürfe mit ?preview=1' },
  { v: 'mcp', t: 'Agent', d: 'KI-Agenten pflegen Inhalte über MCP – mit deinen Rechten' },
  { v: 'mcp-read', t: 'Agent · nur lesen', d: 'KI-Agenten lesen Inhalte über MCP, ändern aber nichts' },
] as const;
const scopeLabel = (scope: ApiToken['scope']) => SCOPES.find((s) => s.v === scope)?.t ?? scope;
const isAgent = computed(() => form.scope === 'mcp' || form.scope === 'mcp-read');

const example = computed(() => {
  const token = created.value ?? 'mdt_…';
  if (isAgent.value) {
    // MCP-Adresse des Backends – in Claude Code mit einem Befehl eingebunden, überall sonst als „HTTP“-Server mit diesem Header
    return `claude mcp add --transport http elysium ${deliveryOrigin}/api/mcp \\\n  --header "Authorization: Bearer ${token}"`;
  }
  return `curl ${deliveryOrigin}/page/produkte \\\n  -H "Authorization: Bearer ${token}"${form.scope === 'preview' ? '\n\n# Entwürfe: ?preview=1 anhängen' : ''}`;
});
</script>

<template>
  <ViewFrame width="narrow">
    <SectionTabs :tabs="SECTIONS.settings" />
    <PageHeader title="API-Zugriff" description="Tokens für Frontends und Build-Prozesse. Veröffentlichte Seiten sind standardmäßig auch ohne Token abrufbar – das lässt sich unter Einstellungen ändern.">
      <button class="btn btn-primary" @click="openForm"><PhPlus :size="15" weight="bold" /> Token erstellen</button>
    </PageHeader>

    <div class="mb-6 grid gap-3 grid-cols-1 @3xl:grid-cols-3">
      <div class="card p-4">
        <p class="text-[13.5px] text-ink-3">Seite als JSON</p>
        <code class="mt-1 block truncate text-[14px]">GET /page/produkte</code>
      </div>
      <div class="card p-4">
        <p class="text-[13.5px] text-ink-3">Navigation</p>
        <code class="mt-1 block truncate text-[14px]">GET /api/delivery/navigation</code>
      </div>
      <div class="card p-4">
        <p class="text-[13.5px] text-ink-3">Alle Pfade (für SSG)</p>
        <code class="mt-1 block truncate text-[14px]">GET /api/delivery/routes</code>
      </div>
    </div>

    <!-- Ohne Administrator-Rolle nur die eigenen Tokens (fremde – etwa der Website – lassen sich hier nicht widerrufen) -->
    <p v-if="!can('*')" class="mb-3 text-[13.5px] text-ink-3">Du siehst hier nur Tokens, die du selbst angelegt hast.</p>
    <div class="card overflow-hidden">
      <div v-if="loading" class="h-40 animate-pulse bg-sunk" />
      <EmptyState v-else-if="tokens.length === 0" :icon="PhKey" title="Noch keine Tokens" text="Ein Delivery-Token ist nötig, wenn die Auslieferung nicht öffentlich ist. Ein Preview-Token zeigt zusätzlich Entwürfe." />
      <table v-else class="table table-stack">
        <thead>
          <tr>
            <th>Name</th>
            <th>Typ</th>
            <th>Token</th>
            <th>Zuletzt genutzt</th>
            <th>Läuft ab</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in tokens" :key="t.id">
            <td>
              <p class="font-medium">{{ t.name }}</p>
              <p class="text-[13px] text-ink-3">von {{ t.creator ?? '–' }}, {{ relativeTime(t.createdAt) }}</p>
            </td>
            <td>
              <span class="badge" :class="{ 'badge-draft': t.scope === 'preview', 'badge-brand': t.scope === 'mcp' || t.scope === 'mcp-read' }">{{ scopeLabel(t.scope) }}</span>
            </td>
            <td><code class="text-ink-3">{{ t.prefix }}…</code></td>
            <td class="text-[14px] text-ink-2"><span class="cell-label">Zuletzt genutzt</span>{{ relativeTime(t.lastUsedAt) }}</td>
            <td class="text-[14px] text-ink-2"><span class="cell-label">Läuft ab</span>{{ t.expiresAt ? formatDate(t.expiresAt) : 'nie' }}</td>
            <td class="text-right">
              <button class="icon-btn icon-btn-danger" title="Widerrufen" @click="revoke(t)"><PhTrash :size="16" /></button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <WebhooksPanel v-if="can('settings.manage')" />

    <Modal :open="form.open" :title="created ? 'Token erstellt' : 'Neuer Token'" :width="560" @close="form.open = false">
      <div v-if="created" class="flex flex-col gap-4">
        <div class="flex gap-2.5 rounded-sm bg-draft-soft px-3.5 py-3 text-[14px] text-ink-2">
          <PhWarning :size="18" class="shrink-0 text-draft" />
          Kopiere den Token jetzt. Er wird nur dieses eine Mal angezeigt – gespeichert ist nur ein Hash.
        </div>
        <div class="flex items-center gap-2 rounded-sm border border-line bg-surface-2 py-1.5 pr-1.5 pl-3">
          <code class="min-w-0 flex-1 text-[13.5px] break-all">{{ created }}</code>
          <button class="btn btn-sm" @click="copy(created)"><PhCopy :size="14" /> Kopieren</button>
        </div>
        <div>
          <p class="mb-1.5 text-[13.5px] font-medium text-ink-2">{{ isAgent ? 'So bindest du ihn ein (hier: Claude Code)' : 'So verwendest du ihn' }}</p>
          <code class="code">{{ example }}</code>
          <p v-if="isAgent" class="mt-2 text-[13.5px] text-ink-3">
            Andere Programme: als MCP-Server vom Typ „HTTP“ mit dieser Adresse und dem Header eintragen. Der Agent darf, was du darfst – und nicht mehr.
          </p>
        </div>
      </div>
      <form v-else id="token-form" class="flex flex-col gap-4" @submit.prevent="create">
        <FieldWrap label="Name" required hint="Wofür ist der Token? z. B. „Nuxt-Frontend Produktion“" :error="form.errors.name">
          <input v-model="form.name" class="input" autofocus />
        </FieldWrap>
        <FieldWrap label="Typ">
          <div class="grid gap-2 grid-cols-1 sm:grid-cols-2">
            <button
              v-for="s in SCOPES"
              :key="s.v"
              type="button"
              class="flex items-start gap-2.5 rounded-sm border p-3 text-left transition-colors"
              :class="form.scope === s.v ? 'border-brand bg-brand-softer ring-1 ring-brand' : 'border-line hover:border-line-strong'"
              @click="form.scope = s.v"
            >
              <PhCheckCircle :size="18" class="shrink-0" :weight="form.scope === s.v ? 'fill' : 'regular'" :class="form.scope === s.v ? 'text-brand' : 'text-ink-3'" />
              <span>
                <span class="block text-[14.5px] font-medium">{{ s.t }}</span>
                <span class="block text-[13px] text-ink-3">{{ s.d }}</span>
              </span>
            </button>
          </div>
        </FieldWrap>
        <FieldWrap label="Gültigkeit">
          <select v-model="form.expires" class="select max-w-[240px]">
            <option value="">Unbegrenzt</option>
            <option value="30">30 Tage</option>
            <option value="90">90 Tage</option>
            <option value="365">1 Jahr</option>
          </select>
        </FieldWrap>
        <!-- Ein Token gibt dauerhaft Zugriff – mit einer fremden, offenen Sitzung allein soll sich keiner anlegen lassen -->
        <FieldWrap label="Aktuelles Passwort" required hint="Zur Sicherheit, denn ein Token gibt dauerhaft Zugriff. Deine Agent- und Preview-Tokens werden widerrufen, wenn du dein Passwort änderst, die Authenticator-App einschaltest oder einen Passkey entfernst – und wenn ein Administrator dein Passwort oder deinen Anmeldeschutz zurücksetzt." :error="form.errors.currentPassword">
          <input v-model="form.password" class="input" type="password" autocomplete="current-password" />
        </FieldWrap>
      </form>
      <template #footer>
        <template v-if="created"><button class="btn btn-primary" @click="form.open = false">Fertig</button></template>
        <template v-else>
          <button class="btn" @click="form.open = false">Abbrechen</button>
          <button class="btn btn-primary" form="token-form" :disabled="!form.name.trim() || !form.password">Erstellen</button>
        </template>
      </template>
    </Modal>
  </ViewFrame>
</template>
