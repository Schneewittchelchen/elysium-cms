<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { PhPaperPlaneTilt, PhWarning } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { SECTIONS } from '../lib/sections';
import PageHeader from '../components/PageHeader.vue';
import FieldWrap from '../components/FieldWrap.vue';
import ToggleSwitch from '../components/ToggleSwitch.vue';
import { ApiError, errorMessage, fieldErrors, http } from '../lib/api';
import { session } from '../lib/session';
import { toast } from '../lib/ui';
import { t } from '../lib/i18n';

/**
 * Einstellungen → E-Mail: worüber Elysium CMS Mails verschickt (für „Passwort vergessen“, Einladungen und Formulare).
 * Kommen die Werte aus Umgebungsvariablen, sind die Felder schreibgeschützt – die Adresse für Links bleibt
 * bearbeitbar, solange sie nicht ebenfalls aus der Umgebung kommt (ELYSIUM_PUBLIC_URL). Der Schalter „Mails senden“ gilt
 * immer und speichert sofort.
 */
type Security = 'starttls' | 'tls' | 'none';
interface MailView {
  source: 'env' | 'settings' | 'none';
  configured: boolean;
  /** Schalter „Mails senden“ */
  enabled: boolean;
  /** Eingerichtet und eingeschaltet – nur dann bietet das Backend Mails an */
  available: boolean;
  smtp: { host: string; port: number | null; security: Security; user: string | null; fromAddress: string; fromName: string | null } | null;
  passwordSet: boolean;
  baseUrl: string | null;
  baseUrlFromEnv: boolean;
  /** Unverschlüsselt an einen fremden Server – Elysium CMS sendet so nicht */
  plainTextRefused: boolean;
}

/** Üblicher Port je Verschlüsselung – wechselt mit, solange der Port noch der übliche der vorigen Wahl ist */
const DEFAULT_PORT: Record<Security, number> = { starttls: 587, tls: 465, none: 25 };

const view = ref<MailView | null>(null);
const draft = ref({ host: '', port: 587 as number | '', security: 'starttls' as Security, user: '', password: '', fromAddress: '', fromName: '', baseUrl: '' });
const baseline = ref('');
const errors = ref<Record<string, string>>({});
const saving = ref(false);
const testing = ref(false);
const formEl = ref<HTMLFormElement>();

const snapshot = () => JSON.stringify(draft.value);

function adopt(v: MailView) {
  view.value = v;
  const s = v.smtp;
  draft.value = {
    host: s?.host ?? '',
    port: s?.port ?? DEFAULT_PORT[s?.security ?? 'starttls'],
    security: s?.security ?? 'starttls',
    user: s?.user ?? '',
    password: '',
    fromAddress: s?.fromAddress ?? '',
    fromName: s?.fromName ?? '',
    baseUrl: v.baseUrl ?? '',
  };
  baseline.value = snapshot();
  // Noch keine Adresse: die, unter der das Backend gerade offen ist – zählt als Änderung, bis sie gespeichert ist
  if (!v.baseUrl) draft.value.baseUrl = location.origin;
  session.mail = v.available;
}

onMounted(async () => {
  try {
    adopt(await http.get<MailView>('/api/admin/mail'));
  } catch (err) {
    toast.error(errorMessage(err));
  }
});

/** Eigener Request – das Formular und Ungespeichertes darin bleiben, wie sie sind */
async function toggleSending(enabled: boolean) {
  try {
    const v = await http.put<MailView>('/api/admin/mail/enabled', { enabled });
    view.value = v;
    session.mail = v.available;
    toast.success(enabled ? 'Mail-Versand eingeschaltet' : 'Mail-Versand ausgeschaltet');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

function pickSecurity(next: Security) {
  const before = draft.value.security;
  draft.value.security = next;
  if (draft.value.port === '' || draft.value.port === DEFAULT_PORT[before]) draft.value.port = DEFAULT_PORT[next];
}

const fromEnv = computed(() => view.value?.source === 'env');
const dirty = computed(() => !!view.value && snapshot() !== baseline.value);
/** Nichts zu bearbeiten: alles kommt aus der Umgebung */
const readOnly = computed(() => fromEnv.value && !!view.value?.baseUrlFromEnv);

/** Der Server merkt sich das Passwort nur für denselben Mail-Server – bei einem neuen muss es neu eingegeben werden */
const hostChanged = computed(() => !!view.value?.smtp?.host && draft.value.host.trim().toLowerCase() !== view.value.smtp.host.trim().toLowerCase());
const passwordNeeded = computed(() => !fromEnv.value && hostChanged.value && !!draft.value.user.trim());
const passwordPlaceholder = computed(() => (view.value?.passwordSet && !hostChanged.value ? t('gespeichert') : undefined));

const status = computed(() => {
  const v = view.value;
  if (!v) return null;
  // Trennzeichen je Sprache (Japanisch und Chinesisch: „、“)
  const list = (items: string[]) => items.filter(Boolean).join(t(', '));
  if (v.plainTextRefused) {
    const text =
      v.source === 'env'
        ? 'Über Umgebungsvariablen gesetzt – ohne Verschlüsselung (ELYSIUM_SMTP_SECURE=none) gehen Mails nur an einen lokalen Mail-Server. Bitte starttls oder tls setzen.'
        : 'Nicht eingerichtet – ohne Verschlüsselung gehen Mails nur an einen lokalen Mail-Server. Bitte STARTTLS oder TLS wählen.';
    return { ok: false, text };
  }
  if (!v.configured && v.source === 'env') {
    // Die Felder sind gesperrt – also die Variablen nennen, die fehlen (die Adresse für Links lässt sich auch unten eintragen)
    const missing = list([!v.smtp?.fromAddress ? 'ELYSIUM_MAIL_FROM' : '', !v.baseUrl ? 'Adresse für Links (oder ELYSIUM_PUBLIC_URL)' : '']);
    return { ok: false, text: `Über Umgebungsvariablen gesetzt – es fehlt: ${missing}` };
  }
  if (!v.configured) {
    const missing = list([
      !v.smtp?.host ? 'Server für ausgehende Mails (SMTP)' : '',
      !v.smtp?.fromAddress ? 'Absender-Adresse' : '',
      !v.baseUrl ? 'Adresse für Links' : '',
    ]);
    return { ok: false, text: `Nicht eingerichtet – es fehlt: ${missing}` };
  }
  if (!v.enabled) return { ok: false, text: 'Ausgeschaltet' };
  return { ok: true, text: v.source === 'env' ? 'Über Umgebungsvariablen gesetzt' : 'Eingerichtet' };
});

/** Links in Mails zeigen auf diesen Rechner, das Backend ist aber unter einer anderen Adresse offen */
const LOCAL = /localhost|127\.0\.0\.1/;
const localLinks = computed(() => !!view.value?.baseUrl && LOCAL.test(view.value.baseUrl) && !LOCAL.test(location.hostname));

function body(): Record<string, unknown> {
  const d = draft.value;
  const out: Record<string, unknown> = {};
  if (!fromEnv.value) {
    Object.assign(out, {
      host: d.host,
      port: typeof d.port === 'number' ? d.port : null,
      security: d.security,
      user: d.user,
      fromAddress: d.fromAddress,
      fromName: d.fromName,
    });
    // Leer: das gespeicherte Passwort bleibt
    if (d.password) out.password = d.password;
  }
  // Kommt die Adresse aus der Umgebung, lehnt der Server jede Angabe dazu ab
  if (!view.value?.baseUrlFromEnv) out.baseUrl = d.baseUrl.trim() || null;
  return out;
}

async function save(): Promise<boolean> {
  saving.value = true;
  errors.value = {};
  try {
    adopt(await http.put<MailView>('/api/admin/mail', body()));
    toast.success('Einstellungen gespeichert');
    return true;
  } catch (err) {
    errors.value = fieldErrors(err);
    toast.error(errorMessage(err));
    return false;
  } finally {
    saving.value = false;
  }
}

/** Geht an die eigene Adresse, mit den gespeicherten Werten – Ungespeichertes wird vorher gespeichert */
async function sendTest() {
  if (dirty.value && (!formEl.value?.reportValidity() || !(await save()))) return;
  testing.value = true;
  try {
    await http.post('/api/admin/mail/test');
    toast.success(`Test-Mail an ${session.user?.email ?? ''} gesendet`);
  } catch (err) {
    // Fester Satz als Meldung, die Antwort des Mail-Servers als zweite Zeile
    const detail = err instanceof ApiError ? (err.details as { detail?: unknown } | undefined)?.detail : undefined;
    toast.error(errorMessage(err), typeof detail === 'string' ? detail : undefined);
  } finally {
    testing.value = false;
  }
}
</script>

<template>
  <ViewFrame width="narrow">
    <SectionTabs :tabs="SECTIONS.settings" />
    <PageHeader title="E-Mail" description="Damit Elysium CMS Mails verschicken kann – für „Passwort vergessen“, Einladungen und Einsendungen aus Formularen.">
      <button v-if="view && !readOnly" class="btn btn-primary" form="mail-form" :disabled="!dirty || saving">Speichern</button>
    </PageHeader>

    <div v-if="!view" class="h-64 animate-pulse rounded-md bg-sunk" />

    <template v-else>
      <div class="mb-8 flex flex-wrap items-center gap-3 rounded-[10px] px-4 py-3 text-[14px] text-ink-2" :class="status?.ok ? 'bg-brand-softer' : 'bg-draft-soft'">
        <span class="min-w-48 flex-1">{{ status?.text }}</span>
        <button type="button" class="btn btn-sm" :disabled="testing || saving || !draft.host.trim() || !draft.fromAddress.trim()" @click="sendTest">
          <PhPaperPlaneTilt :size="14" /> Test-Mail an mich senden
        </button>
      </div>

      <form id="mail-form" ref="formEl" class="divide-y divide-line border-y border-line" @submit.prevent="save">
        <section class="grid gap-6 py-10 md:grid-cols-[220px_1fr]">
          <div>
            <h2>Versand</h2>
          </div>
          <ToggleSwitch
            :model-value="view.enabled"
            label="Mails senden"
            description="Aus: Elysium CMS verschickt keine Mails – kein „Passwort vergessen“, keine Einladungen, keine Formular-Mails. Die Einstellungen bleiben gespeichert, die Test-Mail geht trotzdem."
            @update:model-value="toggleSending($event)"
          />
        </section>

        <section class="grid gap-6 py-10 md:grid-cols-[220px_1fr]">
          <div>
            <h2>Mail-Server</h2>
            <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">
              Funktioniert mit jedem Anbieter, der SMTP anbietet – z. B. Google Workspace, Microsoft 365, Mailgun, Postmark, Brevo oder dem eigenen Server.
            </p>
          </div>
          <div class="flex flex-col gap-5">
            <FieldWrap label="Server für ausgehende Mails (SMTP)" for="mail-host" :required="!fromEnv" :error="errors.host">
              <input id="mail-host" v-model="draft.host" class="input input-mono" maxlength="200" autocomplete="off" spellcheck="false" placeholder="smtp.example.com" :disabled="fromEnv" :required="!fromEnv" />
            </FieldWrap>
            <div class="grid gap-5 sm:grid-cols-[140px_1fr]">
              <FieldWrap label="Port" for="mail-port" :required="!fromEnv" :error="errors.port">
                <input id="mail-port" v-model.number="draft.port" class="input input-mono" type="number" min="1" max="65535" :disabled="fromEnv" :required="!fromEnv" />
              </FieldWrap>
              <FieldWrap label="Verschlüsselung" for="mail-security" :error="errors.security">
                <select id="mail-security" :value="draft.security" class="select" :disabled="fromEnv" @change="pickSecurity(($event.target as HTMLSelectElement).value as Security)">
                  <option value="starttls" translate="no">STARTTLS</option>
                  <option value="tls" translate="no">TLS</option>
                  <option value="none">Keine (nur lokal)</option>
                </select>
              </FieldWrap>
            </div>
            <div class="grid gap-5 sm:grid-cols-2">
              <FieldWrap label="Benutzername" for="mail-user" :error="errors.user">
                <input id="mail-user" v-model="draft.user" class="input" maxlength="200" autocomplete="off" spellcheck="false" :disabled="fromEnv" />
              </FieldWrap>
              <FieldWrap
                label="Passwort"
                for="mail-password"
                :required="passwordNeeded"
                :error="errors.password"
                :hint="passwordNeeded ? 'Bei neuem Server bitte das Passwort neu eingeben.' : undefined"
              >
                <input
                  id="mail-password"
                  v-model="draft.password"
                  class="input"
                  type="password"
                  maxlength="200"
                  autocomplete="new-password"
                  :placeholder="passwordPlaceholder"
                  :disabled="fromEnv"
                  :required="passwordNeeded"
                />
              </FieldWrap>
            </div>
          </div>
        </section>

        <section class="grid gap-6 py-10 md:grid-cols-[220px_1fr]">
          <div>
            <h2>Absender</h2>
            <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">So erscheinen die Mails im Postfach.</p>
          </div>
          <div class="grid gap-5 sm:grid-cols-2">
            <FieldWrap label="Absender-Adresse" for="mail-from" :required="!fromEnv" :error="errors.fromAddress">
              <input id="mail-from" v-model="draft.fromAddress" class="input" type="email" maxlength="200" autocomplete="off" placeholder="cms@example.com" :disabled="fromEnv" :required="!fromEnv" />
            </FieldWrap>
            <FieldWrap label="Absender-Name" for="mail-from-name" :error="errors.fromName">
              <input id="mail-from-name" v-model="draft.fromName" class="input" maxlength="200" autocomplete="off" :placeholder="session.siteName || undefined" :disabled="fromEnv" />
            </FieldWrap>
          </div>
        </section>

        <section class="grid gap-6 py-10 md:grid-cols-[220px_1fr]">
          <div>
            <h2>Links in Mails</h2>
            <p class="mt-1.5 text-[14px] leading-relaxed text-ink-3">Wohin die Links zum Zurücksetzen und in Einladungen führen.</p>
          </div>
          <div class="flex flex-col gap-4">
            <FieldWrap
              label="Adresse für Links"
              for="mail-base-url"
              :error="errors.baseUrl"
              :hint="view.baseUrlFromEnv ? 'Kommt aus der Umgebungsvariable ELYSIUM_PUBLIC_URL.' : 'Die Adresse, unter der das Backend erreichbar ist.'"
            >
              <input id="mail-base-url" v-model="draft.baseUrl" class="input input-mono" maxlength="200" autocomplete="off" spellcheck="false" placeholder="https://cms.example.com" :readonly="view.baseUrlFromEnv" />
            </FieldWrap>
            <p v-if="localLinks" class="flex gap-2.5 rounded-[10px] bg-draft-soft px-4 py-3 text-[14px] text-ink-2" role="alert">
              <PhWarning :size="17" class="mt-px shrink-0 text-draft" />
              {{ view.baseUrlFromEnv ? 'Links in Mails zeigen auf localhost – ELYSIUM_PUBLIC_URL anpassen.' : 'Links in Mails zeigen auf localhost – bitte die Adresse für Links anpassen.' }}
            </p>
          </div>
        </section>
      </form>
    </template>
  </ViewFrame>
</template>
