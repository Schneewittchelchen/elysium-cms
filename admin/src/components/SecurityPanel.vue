<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import { encode } from 'uqr';
import { PhCopy, PhDeviceMobile, PhDownloadSimple, PhFingerprint, PhPlus, PhTrash } from '@phosphor-icons/vue';
import Modal from './Modal.vue';
import FieldWrap from './FieldWrap.vue';
import { ApiError, errorMessage, fieldErrors, http } from '../lib/api';
import { session } from '../lib/session';
import { confirmDialog, formatDate, relativeTime, toast } from '../lib/ui';
import { createPasskey, passkeyProblem, passkeysSupported, suggestPasskeyName, type CreationOptions } from '../lib/passkeys';

/** Freiwilliger Anmeldeschutz des eigenen Kontos: Authenticator-App und Passkeys */
interface Security {
  totp: { enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number };
  passkeys: { id: number; name: string; createdAt: string; lastUsedAt: string | null; synced: boolean }[];
}

const security = ref<Security | null>(null);
const canPasskey = passkeysSupported();

async function load() {
  try {
    security.value = await http.get<Security>('/api/auth/security');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
onMounted(load);

// ------------------------------------------------------------------ Abfrage des Passworts (vor jeder Änderung)

type Purpose = 'totp-setup' | 'totp-disable' | 'codes' | 'passkey';
const ask = reactive({ open: false, purpose: 'totp-setup' as Purpose, password: '', name: '', error: '', busy: false });
const askText: Record<Purpose, { title: string; text: string; action: string }> = {
  'totp-setup': { title: 'Authenticator-App einrichten', text: 'Zur Sicherheit zuerst dein Passwort.', action: 'Weiter' },
  'totp-disable': { title: 'Authenticator-App ausschalten', text: 'Danach reicht zum Anmelden wieder das Passwort allein.', action: 'Ausschalten' },
  codes: { title: 'Neue Wiederherstellungscodes', text: 'Die bisherigen Codes gelten danach nicht mehr.', action: 'Neue Codes erzeugen' },
  passkey: { title: 'Passkey hinzufügen', text: 'Ein Passkey meldet dich ohne Passwort an – mit Fingerabdruck, Gesicht oder Geräte-PIN.', action: 'Weiter' },
};
const passwordInput = ref<HTMLInputElement>();

function open(purpose: Purpose) {
  Object.assign(ask, { open: true, purpose, password: '', name: purpose === 'passkey' ? suggestPasskeyName() : '', error: '', busy: false });
  nextTick(() => passwordInput.value?.focus());
}

async function confirmAsk() {
  ask.error = '';
  ask.busy = true;
  const body = { currentPassword: ask.password };
  try {
    if (ask.purpose === 'totp-setup') {
      const res = await http.post<{ secret: string; uri: string }>('/api/auth/totp/setup', body);
      ask.open = false;
      Object.assign(setup, { open: true, secret: res.secret, uri: res.uri, code: '', error: '', busy: false });
      nextTick(() => codeInput.value?.focus());
    } else if (ask.purpose === 'totp-disable') {
      await http.post('/api/auth/totp/disable', body);
      ask.open = false;
      toast.success('Authenticator-App ausgeschaltet');
      await load();
    } else if (ask.purpose === 'codes') {
      const res = await http.post<{ recoveryCodes: string[] }>('/api/auth/totp/recovery-codes', body);
      ask.open = false;
      showCodes(res.recoveryCodes);
      await load();
    } else {
      const options = await http.post<{ id: string; publicKey: CreationOptions }>('/api/auth/passkeys/options', body);
      let credential;
      try {
        credential = await createPasskey(options.publicKey);
      } catch (err) {
        const problem = passkeyProblem(err);
        if (problem) ask.error = problem;
        return;
      }
      security.value = await http.post<Security>('/api/auth/passkeys', { id: options.id, name: ask.name.trim() || suggestPasskeyName(), credential });
      ask.open = false;
      toast.success('Passkey hinzugefügt');
    }
  } catch (err) {
    ask.error = fieldErrors(err).currentPassword || errorMessage(err);
  } finally {
    ask.busy = false;
  }
}

// ------------------------------------------------------------------ Authenticator-App einrichten

const setup = reactive({ open: false, secret: '', uri: '', code: '', error: '', busy: false });
const codeInput = ref<HTMLInputElement>();

/** QR-Code als ein einziger Pfad – immer schwarz auf weiß, damit ihn jede Kamera liest (auch im dunklen Design) */
const qr = computed(() => {
  if (!setup.uri) return null;
  const { data, size } = encode(setup.uri, { ecc: 'M', border: 2 });
  let path = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (data[y]![x]) path += `M${x} ${y}h1v1h-1z`;
  return { size, path };
});
const secretGroups = computed(() => setup.secret.replace(/(.{4})/g, '$1 ').trim());

async function enable() {
  setup.error = '';
  setup.busy = true;
  try {
    const res = await http.post<{ recoveryCodes: string[]; revokedTokens?: number }>('/api/auth/totp/enable', { code: setup.code });
    setup.open = false;
    showCodes(res.recoveryCodes);
    // Mit dem neuen Schutz enden Agent- und Preview-Tokens (Delivery-Tokens bleiben)
    if (res.revokedTokens) toast.success(`Authenticator-App eingeschaltet – deine Agent- und Preview-Tokens wurden widerrufen (${res.revokedTokens}). Für die Entwurfsvorschau deiner Website brauchst du einen neuen Preview-Token.`);
    await load();
  } catch (err) {
    setup.error = fieldErrors(err).code || errorMessage(err);
    if (err instanceof ApiError && err.status === 400) setup.open = false;
    if (!setup.open) toast.error(errorMessage(err));
  } finally {
    setup.busy = false;
  }
}

// ------------------------------------------------------------------ Wiederherstellungscodes (werden nur einmal gezeigt)

const codes = reactive({ open: false, list: [] as string[] });
function showCodes(list: string[]) {
  Object.assign(codes, { open: true, list });
}
const codesText = () => `Wiederherstellungscodes für ${session.siteName || 'Elysium CMS'} (${session.user?.email})\nJeder Code gilt einmal.\n\n${codes.list.join('\n')}\n`;
async function copyCodes() {
  try {
    await navigator.clipboard.writeText(codes.list.join('\n'));
    toast.success('Codes kopiert');
  } catch {
    toast.error('Kopieren hat nicht geklappt – bitte von Hand markieren.');
  }
}
function downloadCodes() {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([codesText()], { type: 'text/plain' }));
  link.download = 'elysium-wiederherstellungscodes.txt';
  link.click();
  URL.revokeObjectURL(link.href);
}

// ------------------------------------------------------------------ Passkeys

async function removePasskey(p: Security['passkeys'][number]) {
  const ok = await confirmDialog({ title: 'Passkey entfernen?', message: `Mit „${p.name}“ kannst du dich danach nicht mehr anmelden.`, confirmLabel: 'Entfernen', danger: true });
  if (!ok) return;
  try {
    const res = await http.del<Security & { revokedTokens?: number }>(`/api/auth/passkeys/${p.id}`);
    security.value = res;
    if (res.revokedTokens) toast.success(`Passkey entfernt – deine Agent- und Preview-Tokens wurden widerrufen (${res.revokedTokens}). Für die Entwurfsvorschau deiner Website brauchst du einen neuen Preview-Token.`);
    else toast.success('Passkey entfernt');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
</script>

<template>
  <section class="card">
    <header class="border-b border-line px-6 py-4">
      <h2 class="text-[15px]">Anmeldeschutz</h2>
      <p class="mt-0.5 text-[13.5px] text-ink-3">Freiwillig. Beides schützt dein Konto, falls jemand dein Passwort kennt.</p>
    </header>

    <div v-if="!security" class="h-36 animate-pulse bg-sunk" />
    <template v-else>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-3 px-6 py-5">
        <PhDeviceMobile :size="22" class="shrink-0 text-ink-3" />
        <div class="min-w-[min(100%,200px)] flex-1 basis-[240px]">
          <p class="flex flex-wrap items-center gap-2 font-medium">
            Authenticator-App
            <span v-if="security.totp.enabled" class="badge badge-brand">Eingeschaltet</span>
          </p>
          <p v-if="security.totp.enabled" class="text-[13.5px] text-ink-3">
            Seit {{ formatDate(security.totp.enabledAt) }} · {{ security.totp.recoveryCodesLeft }} Wiederherstellungscodes übrig
          </p>
          <p v-else class="text-[13.5px] text-ink-3">Beim Anmelden fragt Elysium CMS zusätzlich nach einem Code aus einer App wie Google Authenticator oder 1Password.</p>
        </div>
        <div v-if="security.totp.enabled" class="flex flex-wrap gap-2">
          <button class="btn" @click="open('codes')">Neue Codes</button>
          <button class="btn" @click="open('totp-disable')">Ausschalten</button>
        </div>
        <button v-else class="btn" @click="open('totp-setup')">Einrichten</button>
      </div>

      <div class="border-t border-line px-6 py-5">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-3">
          <PhFingerprint :size="22" class="shrink-0 text-ink-3" />
          <div class="min-w-[min(100%,200px)] flex-1 basis-[240px]">
            <p class="font-medium">Passkeys</p>
            <p class="text-[13.5px] text-ink-3">
              Anmelden ohne Passwort – mit Fingerabdruck, Gesicht oder Geräte-PIN.
              <template v-if="!canPasskey"> In diesem Browser nicht verfügbar (Passkeys brauchen https).</template>
            </p>
          </div>
          <button class="btn" :disabled="!canPasskey" @click="open('passkey')"><PhPlus :size="15" weight="bold" /> Passkey</button>
        </div>
        <ul v-if="security.passkeys.length" class="mt-4 divide-y divide-line rounded-md border border-line">
          <li v-for="p in security.passkeys" :key="p.id" class="flex items-center gap-3 px-4 py-2.5">
            <div class="min-w-0 flex-1">
              <p class="truncate font-medium">{{ p.name }}</p>
              <p class="text-[13px] text-ink-3">
                Angelegt {{ formatDate(p.createdAt) }} · {{ p.lastUsedAt ? `zuletzt genutzt ${relativeTime(p.lastUsedAt)}` : 'noch nicht genutzt' }}<template v-if="p.synced"> · im Passwortmanager gesichert</template>
              </p>
            </div>
            <button class="icon-btn icon-btn-danger" title="Entfernen" @click="removePasskey(p)"><PhTrash :size="16" /></button>
          </li>
        </ul>
      </div>
    </template>

    <!-- Passwort (und beim Passkey ein Name) -->
    <Modal :open="ask.open" :title="askText[ask.purpose].title" :width="460" @close="ask.open = false">
      <form id="security-ask" class="flex flex-col gap-4" @submit.prevent="confirmAsk">
        <p class="text-[14.5px] text-ink-2">{{ askText[ask.purpose].text }}</p>
        <FieldWrap v-if="ask.purpose === 'passkey'" label="Name" hint="Damit du ihn später wiedererkennst.">
          <input v-model="ask.name" class="input" maxlength="60" />
        </FieldWrap>
        <FieldWrap label="Aktuelles Passwort" :error="ask.error">
          <input ref="passwordInput" v-model="ask.password" class="input" type="password" autocomplete="current-password" required />
        </FieldWrap>
      </form>
      <template #footer>
        <button class="btn" @click="ask.open = false">Abbrechen</button>
        <button class="btn btn-primary" form="security-ask" :disabled="ask.busy || !ask.password">{{ askText[ask.purpose].action }}</button>
      </template>
    </Modal>

    <!-- App koppeln -->
    <Modal :open="setup.open" title="Authenticator-App einrichten" :width="460" @close="setup.open = false">
      <form id="security-setup" class="flex flex-col gap-4" @submit.prevent="enable">
        <p class="text-[14.5px] text-ink-2">Scanne den Code mit deiner App und gib dann die sechs Ziffern ein, die sie anzeigt.</p>
        <svg v-if="qr" :viewBox="`0 0 ${qr.size} ${qr.size}`" class="mx-auto size-[208px] rounded-md" shape-rendering="crispEdges" role="img" aria-label="QR-Code für die Authenticator-App">
          <rect :width="qr.size" :height="qr.size" fill="#fff" />
          <path :d="qr.path" fill="#000" />
        </svg>
        <FieldWrap label="Oder von Hand eintragen">
          <code class="block rounded-sm bg-sunk px-3 py-2 text-[13.5px] break-all select-all">{{ secretGroups }}</code>
        </FieldWrap>
        <FieldWrap label="Code aus der App" :error="setup.error">
          <input ref="codeInput" v-model="setup.code" class="input input-mono max-w-[200px] tracking-[0.2em]" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="000000" required />
        </FieldWrap>
      </form>
      <template #footer>
        <button class="btn" @click="setup.open = false">Abbrechen</button>
        <button class="btn btn-primary" form="security-setup" :disabled="setup.busy || setup.code.replace(/\s/g, '').length < 6">Einschalten</button>
      </template>
    </Modal>

    <!-- Wiederherstellungscodes -->
    <Modal :open="codes.open" title="Wiederherstellungscodes" :width="460" @close="codes.open = false">
      <div class="flex flex-col gap-4">
        <p class="text-[14.5px] text-ink-2">
          Falls dein Gerät weg ist, meldest du dich mit einem dieser Codes an – jeder gilt einmal. Bewahre sie sicher auf, zum Beispiel im Passwortmanager.
          <strong class="font-semibold text-ink">Sie werden nur jetzt angezeigt.</strong>
        </p>
        <ul class="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-md bg-sunk px-5 py-4 font-mono text-[14.5px] select-all">
          <li v-for="c in codes.list" :key="c">{{ c }}</li>
        </ul>
        <div class="flex flex-wrap gap-2">
          <button class="btn" @click="copyCodes"><PhCopy :size="15" /> Kopieren</button>
          <button class="btn" @click="downloadCodes"><PhDownloadSimple :size="15" /> Als Datei speichern</button>
        </div>
      </div>
      <template #footer>
        <button class="btn btn-primary" @click="codes.open = false">Ich habe sie gesichert</button>
      </template>
    </Modal>
  </section>
</template>
