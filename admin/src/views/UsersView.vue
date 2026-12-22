<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { PhDotsThree, PhEnvelopeSimple, PhKey, PhLockSimpleOpen, PhPencilSimple, PhPlus, PhShieldCheck, PhShieldSlash, PhTrash, PhUsers } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { SECTIONS } from '../lib/sections';
import PageHeader from '../components/PageHeader.vue';
import Modal from '../components/Modal.vue';
import FieldWrap from '../components/FieldWrap.vue';
import ToggleSwitch from '../components/ToggleSwitch.vue';
import PopMenu from '../components/PopMenu.vue';
import EmptyState from '../components/EmptyState.vue';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { session } from '../lib/session';
import { confirmDialog, initials, relativeTime, toast } from '../lib/ui';
import type { AdminUser, Role } from '../lib/types';
import { UI_LANGUAGES, applyUiLanguage, t, uiLanguage } from '../lib/i18n';

const users = ref<AdminUser[]>([]);
const roles = ref<Role[]>([]);
const loading = ref(true);

async function load() {
  try {
    [users.value, roles.value] = await Promise.all([http.get<AdminUser[]>('/api/admin/users'), http.get<Role[]>('/api/admin/roles')]);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const editor = reactive({
  open: false,
  id: null as number | null,
  name: '',
  email: '',
  password: '',
  roleIds: [] as number[],
  isActive: true,
  uiLanguage: 'de' as string,
  /** Beim Anlegen: Die Person bekommt eine Einladung per E-Mail und legt ihr Passwort selbst fest */
  invite: false,
  errors: {} as Record<string, string>,
  busy: false,
});
/** Einladen geht nur beim Anlegen und nur mit eingerichtetem Mail-Versand – sonst bleibt das Passwort Pflicht */
const inviting = computed(() => !editor.id && session.mail && editor.invite);

function openEditor(user?: AdminUser) {
  Object.assign(editor, {
    open: true,
    id: user?.id ?? null,
    name: user?.name ?? '',
    email: user?.email ?? '',
    password: '',
    roleIds: user?.roles.map((r) => r.id) ?? roles.value.filter((r) => r.name === 'Redaktion').map((r) => r.id),
    isActive: user?.isActive ?? true,
    // Neue Personen: die Sprache des Admins, der sie anlegt – darin geht auch die Einladung hinaus
    uiLanguage: user ? (user.uiLanguage ?? 'de') : (session.user?.uiLanguage ?? uiLanguage),
    invite: !user && session.mail,
    errors: {},
  });
}

function generatePassword() {
  const chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_!';
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  editor.password = Array.from(bytes, (b) => chars[b % chars.length]).join('');
  navigator.clipboard?.writeText(editor.password).then(() => toast.success('Passwort erzeugt und kopiert'));
}

async function save() {
  editor.busy = true;
  editor.errors = {};
  const body: Record<string, unknown> = { name: editor.name, email: editor.email, roleIds: editor.roleIds, isActive: editor.isActive, uiLanguage: editor.uiLanguage };
  if (inviting.value) body.invite = true;
  else if (editor.password || !editor.id) body.password = editor.password;
  try {
    if (editor.id) {
      await http.patch(`/api/admin/users/${editor.id}`, body);
      toast.success('Benutzer gespeichert');
    } else {
      const res = await http.post<{ id: number; mailSent?: boolean; mailError?: string }>('/api/admin/users', body);
      // Ging die Einladung nicht hinaus, bleibt das Konto – sie lässt sich über das Menü erneut senden
      if (res.mailSent === false) toast.error('Benutzer angelegt – die Einladung wurde nicht gesendet.', t(res.mailError ?? ''));
      else toast.success(res.mailSent ? 'Benutzer angelegt und eingeladen' : 'Benutzer angelegt');
    }
    editor.open = false;
    // Die eigene Sprache geändert: Die Oberfläche lädt neu und erscheint in der neuen Sprache
    if (editor.id === session.user?.id) applyUiLanguage(editor.uiLanguage);
    await load();
  } catch (err) {
    editor.errors = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    editor.busy = false;
  }
}

async function remove(u: AdminUser) {
  const ok = await confirmDialog({
    title: 'Benutzer löschen?',
    message: `${u.name} (${u.email}) verliert sofort den Zugang. Inhalte bleiben erhalten.`,
    confirmLabel: 'Löschen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.del(`/api/admin/users/${u.id}`);
    toast.success('Benutzer gelöscht');
    await load();
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function unlock(u: AdminUser) {
  try {
    await http.post(`/api/admin/users/${u.id}/unlock`);
    toast.success('Entsperrt');
    await load();
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

/** Was jemand zusätzlich zum Passwort eingerichtet hat – für den Hinweis in der Liste */
function protection(u: AdminUser): string {
  return [u.twoFactor ? 'Authenticator-App' : '', u.passkeys ? (u.passkeys === 1 ? '1 Passkey' : `${u.passkeys} Passkeys`) : ''].filter(Boolean).join(' und ');
}

async function resetSecurity(u: AdminUser) {
  const ok = await confirmDialog({
    title: 'Anmeldeschutz zurücksetzen?',
    message: `${protection(u)} von ${u.name} ${u.twoFactor && u.passkeys ? 'werden' : 'wird'} entfernt, alle Sitzungen enden, und seine Agent- und Preview-Tokens werden widerrufen. Danach reicht zum Anmelden wieder das Passwort.`,
    confirmLabel: 'Zurücksetzen',
    danger: true,
  });
  if (!ok) return;
  try {
    await http.post(`/api/admin/users/${u.id}/reset-security`);
    toast.success('Anmeldeschutz zurückgesetzt');
    await load();
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

/** Einladung erneut senden bzw. Link zum Zurücksetzen – ein Fehler beim Versand ändert nichts am Konto */
/** Mails, die gerade hinausgehen – ein schneller zweiter Klick schickt nichts */
const sending = new Set<number>();
async function sendMail(u: AdminUser, kind: 'invite' | 'reset-link') {
  if (sending.has(u.id)) return;
  sending.add(u.id);
  try {
    const res = await http.post<{ ok: boolean; mailSent: boolean; mailError?: string }>(`/api/admin/users/${u.id}/${kind}`);
    if (!res.mailSent) toast.error(t(res.mailError ?? ''));
    else toast.success(kind === 'invite' ? `Einladung an ${u.email} gesendet` : `Link zum Zurücksetzen an ${u.email} gesendet`);
    await load();
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    sending.delete(u.id);
  }
}

function toggleRole(id: number) {
  editor.roleIds = editor.roleIds.includes(id) ? editor.roleIds.filter((r) => r !== id) : [...editor.roleIds, id];
}
</script>

<template>
  <ViewFrame>
    <SectionTabs :tabs="SECTIONS.users" />
    <PageHeader title="Benutzer" description="Wer Zugriff auf das Backend hat – und mit welcher Rolle.">
      <button class="btn btn-primary" data-tour="users-new" @click="openEditor()"><PhPlus :size="15" weight="bold" /> Benutzer anlegen</button>
    </PageHeader>

    <div class="card overflow-hidden" data-tour="users-list">
      <div v-if="loading" class="h-48 animate-pulse bg-sunk" />
      <EmptyState v-else-if="users.length === 0" :icon="PhUsers" title="Keine Benutzer" />
      <div v-else class="overflow-x-auto">
        <table class="table table-stack">
          <thead>
            <tr>
              <th>Name</th>
              <th>Rollen</th>
              <th>Status</th>
              <th>Letzte Anmeldung</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="u in users" :key="u.id">
              <td>
                <div class="flex items-center gap-3">
                  <span class="grid size-8 shrink-0 place-items-center rounded-full bg-sunk text-[13px] font-semibold text-ink-2">{{ initials(u.name) }}</span>
                  <div class="min-w-0">
                    <p class="font-medium">
                      {{ u.name }} <span v-if="u.id === session.user?.id" class="text-[13px] font-normal text-ink-3">(du)</span>
                    </p>
                    <p class="truncate text-[13.5px] text-ink-3">{{ u.email }}</p>
                  </div>
                </div>
              </td>
              <td>
                <div class="flex flex-wrap gap-1">
                  <span v-for="r in u.roles" :key="r.id" class="badge" :class="r.name === 'Administrator' && 'badge-brand'">{{ r.name }}</span>
                  <span v-if="!u.roles.length" class="text-[13.5px] text-ink-3">keine</span>
                </div>
              </td>
              <td>
                <span v-if="u.isLocked" class="badge badge-danger">Gesperrt</span>
                <span v-else-if="u.invitation" class="inline-flex flex-wrap gap-1">
                  <span class="badge" :class="u.invitation.expired ? 'badge-danger' : 'badge-draft'">{{ u.invitation.expired ? 'Einladung abgelaufen' : 'Eingeladen' }}</span>
                  <span v-if="!u.isActive" class="badge">Deaktiviert</span>
                </span>
                <span v-else-if="!u.isActive" class="badge">Deaktiviert</span>
                <span v-else class="inline-flex items-center gap-1.5 text-[14px]"><span class="size-1.5 rounded-full bg-published" /> Aktiv</span>
                <PhShieldCheck v-if="u.twoFactor || u.passkeys" :size="16" class="ml-2 inline-block align-[-3px] text-ink-3" :title="`Zusätzlich geschützt: ${protection(u)}`" />
              </td>
              <td class="text-[14px] text-ink-2"><span class="cell-label">Letzte Anmeldung</span>{{ relativeTime(u.lastLoginAt) }}</td>
              <td class="text-right">
                <PopMenu :width="250">
                  <template #trigger>
                    <button class="icon-btn" aria-label="Aktionen"><PhDotsThree :size="18" weight="bold" /></button>
                  </template>
                  <button class="menu-item" @click="openEditor(u)"><PhPencilSimple :size="16" /> Bearbeiten</button>
                  <button v-if="u.isLocked" class="menu-item" @click="unlock(u)"><PhLockSimpleOpen :size="16" /> Entsperren</button>
                  <template v-if="session.mail">
                    <button v-if="u.invitation" class="menu-item" @click="sendMail(u, 'invite')"><PhEnvelopeSimple :size="16" /> Einladung erneut senden</button>
                    <button v-else-if="u.id !== session.user?.id" class="menu-item" @click="sendMail(u, 'reset-link')"><PhEnvelopeSimple :size="16" /> Link zum Zurücksetzen</button>
                  </template>
                  <button v-if="(u.twoFactor || u.passkeys) && u.id !== session.user?.id" class="menu-item" @click="resetSecurity(u)">
                    <PhShieldSlash :size="16" /> Anmeldeschutz zurücksetzen
                  </button>
                  <template v-if="u.id !== session.user?.id">
                    <div class="mx-1 my-[5px] h-px bg-line" />
                    <button class="menu-item menu-item-danger" @click="remove(u)"><PhTrash :size="16" /> Löschen</button>
                  </template>
                </PopMenu>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <Modal :open="editor.open" :title="editor.id ? 'Benutzer bearbeiten' : 'Neuer Benutzer'" @close="editor.open = false">
      <form id="user-form" class="flex flex-col gap-4" @submit.prevent="save">
        <div class="grid gap-4 grid-cols-1 sm:grid-cols-2">
          <FieldWrap label="Name" required :error="editor.errors.name">
            <input v-model="editor.name" class="input" autocomplete="off" />
          </FieldWrap>
          <FieldWrap label="E-Mail" required :error="editor.errors.email">
            <input v-model="editor.email" class="input" type="email" autocomplete="off" />
          </FieldWrap>
        </div>
        <div v-if="!editor.id && session.mail" class="flex flex-col gap-1.5">
          <!-- Schmale Dialoge (Telefon, längere Übersetzungen): Die Beschriftung darf umbrechen -->
          <div class="seg h-auto min-h-10 w-full">
            <button type="button" class="seg-item min-h-[32px] min-w-0 flex-1 self-stretch py-1 text-center leading-snug whitespace-normal" :aria-pressed="editor.invite" @click="editor.invite = true">Einladung per E-Mail</button>
            <button type="button" class="seg-item min-h-[32px] min-w-0 flex-1 self-stretch py-1 text-center leading-snug whitespace-normal" :aria-pressed="!editor.invite" @click="editor.invite = false">Passwort festlegen</button>
          </div>
          <p v-if="editor.invite" class="text-xs text-ink-3">Die Person bekommt einen Link und legt ihr Passwort selbst fest. Der Link gilt 7 Tage.</p>
        </div>
        <FieldWrap
          v-if="!inviting"
          :label="editor.id ? 'Neues Passwort' : 'Passwort'"
          :required="!editor.id"
          :error="editor.errors.password"
          :hint="editor.id ? 'Leer lassen, um es nicht zu ändern. Ändern meldet den Benutzer überall ab und widerruft seine Agent- und Preview-Tokens.' : 'Mindestens 10 Zeichen.'"
        >
          <template #aside>
            <button type="button" class="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline" @click="generatePassword">
              <PhKey :size="12" /> Erzeugen
            </button>
          </template>
          <input v-model="editor.password" class="input input-mono" type="text" autocomplete="new-password" />
        </FieldWrap>
        <FieldWrap label="Rollen" :error="editor.errors.roleIds">
          <div class="flex flex-col divide-y divide-line rounded-sm border border-line">
            <label v-for="r in roles" :key="r.id" class="flex cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-surface-2">
              <input type="checkbox" class="mt-0.5 size-[15px] accent-brand" :checked="editor.roleIds.includes(r.id)" @change="toggleRole(r.id)" />
              <span>
                <span class="block text-[14.5px] font-medium">{{ r.name }}</span>
                <span class="block text-[13.5px] text-ink-3">{{ r.description }}</span>
              </span>
            </label>
          </div>
        </FieldWrap>
        <FieldWrap label="Sprache der Oberfläche" hint="In dieser Sprache sieht die Person das Backend. Mit den Sprachen der Website hat das nichts zu tun." for="user-ui-language">
          <select id="user-ui-language" v-model="editor.uiLanguage" class="select">
            <option v-for="l in UI_LANGUAGES" :key="l.code" :value="l.code" translate="no">{{ l.name }}</option>
          </select>
        </FieldWrap>
        <ToggleSwitch v-model="editor.isActive" label="Aktiv" description="Deaktivierte Benutzer können sich nicht anmelden." :disabled="editor.id === session.user?.id" />
      </form>
      <template #footer>
        <button class="btn" @click="editor.open = false">Abbrechen</button>
        <button class="btn btn-primary" form="user-form" :disabled="editor.busy">{{ editor.id ? 'Speichern' : 'Anlegen' }}</button>
      </template>
    </Modal>
  </ViewFrame>
</template>
