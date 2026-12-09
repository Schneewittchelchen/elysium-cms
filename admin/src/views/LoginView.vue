<script setup lang="ts">
import { nextTick, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhCheckCircle, PhFingerprint, PhWarningCircle } from '@phosphor-icons/vue';
import AuthLayout from '../components/AuthLayout.vue';
import FieldWrap from '../components/FieldWrap.vue';
import { ApiError, errorMessage, http } from '../lib/api';
import { loadSession, session } from '../lib/session';
import { getPasskey, passkeyProblem, passkeysSupported, type RequestOptions } from '../lib/passkeys';
import { toast } from '../lib/ui';

const route = useRoute();
const router = useRouter();

const email = ref('');
const password = ref('');
/** Zweiter Schritt, nur bei Konten mit eingeschalteter Authenticator-App; „forgot“: Link zum Zurücksetzen anfordern */
const step = ref<'password' | 'code' | 'forgot'>('password');
const code = ref('');
const codeInput = ref<HTMLInputElement>();
const emailInput = ref<HTMLInputElement>();
const passwordInput = ref<HTMLInputElement>();
const error = ref('');
const busy = ref(false);
const canPasskey = passkeysSupported();
/** Link angefordert – die Antwort ist immer dieselbe, ob es das Konto gibt oder nicht */
const forgotSent = ref(false);
/** Gerade ein neues Passwort über den Link aus der Mail gesetzt */
const passwordSet = ref(false);

// Zurück von der Seite „Passwort setzen“ (E-Mail vorausgefüllt) bzw. „Neuen Link anfordern“ – danach ohne Zusätze in der Adresse
const { reset, email: given, forgot, ...rest } = route.query;
if (reset === 'done') {
  passwordSet.value = true;
  if (typeof given === 'string') email.value = given;
  nextTick(() => passwordInput.value?.focus());
}
if (forgot !== undefined && session.mail) {
  step.value = 'forgot';
  nextTick(() => emailInput.value?.focus());
}
if (reset !== undefined || given !== undefined || forgot !== undefined) router.replace({ query: rest });

async function enter() {
  await loadSession(true);
  // Nur Wege innerhalb des Backends – „//host“ oder „/\\host“ gälte einem Browser als andere Website
  const wanted = typeof route.query.next === 'string' ? route.query.next : '';
  const next = /^\/(?![/\\])/.test(wanted) ? wanted : '/';
  router.replace(next);
}

async function submit() {
  error.value = '';
  passwordSet.value = false;
  busy.value = true;
  try {
    const res = await http.post<{ ok: boolean; twoFactor?: boolean; recoveryCodesLeft?: number }>('/api/auth/login', {
      email: email.value,
      password: password.value,
      code: step.value === 'code' ? code.value : undefined,
    });
    if (res.twoFactor) {
      step.value = 'code';
      code.value = '';
      nextTick(() => codeInput.value?.focus());
      return;
    }
    if (res.recoveryCodesLeft !== undefined) toast.success(`Mit Wiederherstellungscode angemeldet – noch ${res.recoveryCodesLeft} übrig`);
    await enter();
  } catch (err) {
    error.value = errorMessage(err);
    // Falscher Code: nur den Code neu eingeben. Alles andere (auch eine Pause nach zu vielen Versuchen) beginnt von vorn.
    if (step.value === 'code' && err instanceof ApiError && err.code === 'INVALID_CODE') {
      code.value = '';
      nextTick(() => codeInput.value?.focus());
    } else {
      back();
    }
  } finally {
    busy.value = false;
  }
}

function back() {
  step.value = 'password';
  password.value = '';
  code.value = '';
}

function openForgot() {
  step.value = 'forgot';
  forgotSent.value = false;
  error.value = '';
  passwordSet.value = false;
  nextTick(() => emailInput.value?.focus());
}

function backToLogin() {
  step.value = 'password';
  forgotSent.value = false;
  error.value = '';
}

async function sendLink() {
  error.value = '';
  busy.value = true;
  try {
    await http.post('/api/auth/forgot', { email: email.value });
    forgotSent.value = true;
  } catch (err) {
    error.value = errorMessage(err);
  } finally {
    busy.value = false;
  }
}

async function withPasskey() {
  error.value = '';
  busy.value = true;
  try {
    const options = await http.post<{ id: string; publicKey: RequestOptions }>('/api/auth/passkey-login/options');
    let credential;
    try {
      credential = await getPasskey(options.publicKey);
    } catch (err) {
      error.value = passkeyProblem(err) ?? '';
      return;
    }
    await http.post('/api/auth/passkey-login', { id: options.id, credential });
    await enter();
  } catch (err) {
    error.value = errorMessage(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthLayout>
    <h1 class="text-center">{{ step === 'forgot' ? 'Passwort vergessen?' : 'Anmelden' }}</h1>
    <p class="mt-1.5 mb-8 text-center text-ink-3">bei {{ session.siteName || 'Elysium CMS' }}</p>

    <form v-if="step === 'forgot'" class="w-full rounded-lg border border-line bg-surface p-6 shadow-float" @submit.prevent="sendLink">
      <div class="flex flex-col gap-4">
        <div v-if="error" class="flex gap-2.5 rounded-sm bg-danger-soft px-3 py-2.5 text-[14px] text-danger" role="alert">
          <PhWarningCircle :size="17" class="mt-px shrink-0" /> {{ error }}
        </div>
        <p v-if="forgotSent" class="text-[14.5px] leading-relaxed text-ink-2" role="status">
          Wenn es ein Konto mit dieser Adresse gibt, ist eine E-Mail unterwegs. Der Link gilt eine Stunde.
        </p>
        <template v-else>
          <FieldWrap label="E-Mail" for="forgot-email">
            <input id="forgot-email" ref="emailInput" v-model="email" class="input min-h-10" type="email" autocomplete="username" required />
          </FieldWrap>
          <button class="btn btn-primary btn-lg mt-1 w-full" :disabled="busy">
            <span v-if="busy" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
            Link senden
          </button>
        </template>
        <button type="button" class="btn btn-lg w-full" :disabled="busy" @click="backToLogin">Zurück zur Anmeldung</button>
      </div>
    </form>

    <form v-else class="w-full rounded-lg border border-line bg-surface p-6 shadow-float" @submit.prevent="submit">
      <div class="flex flex-col gap-4">
        <div v-if="error" class="flex gap-2.5 rounded-sm bg-danger-soft px-3 py-2.5 text-[14px] text-danger" role="alert">
          <PhWarningCircle :size="17" class="mt-px shrink-0" /> {{ error }}
        </div>
        <div v-else-if="passwordSet" class="flex gap-2.5 rounded-sm bg-brand-softer px-3 py-2.5 text-[14px] text-ink-2" role="status">
          <PhCheckCircle :size="17" class="mt-px shrink-0 text-brand" /> Passwort gesetzt – jetzt anmelden.
        </div>
        <template v-if="step === 'password'">
          <FieldWrap label="E-Mail" for="email">
            <input id="email" v-model="email" class="input min-h-10" type="email" autocomplete="username" required autofocus />
          </FieldWrap>
          <FieldWrap label="Passwort" for="password">
            <input id="password" ref="passwordInput" v-model="password" class="input min-h-10" type="password" autocomplete="current-password" required />
            <button v-if="session.mail" type="button" class="self-end text-[13.5px] font-medium text-brand hover:underline" @click="openForgot">Passwort vergessen?</button>
          </FieldWrap>
        </template>
        <FieldWrap v-else label="Code aus der Authenticator-App" for="code" hint="Sechs Ziffern – oder einer deiner Wiederherstellungscodes.">
          <input id="code" ref="codeInput" v-model="code" class="input input-mono min-h-10 tracking-[0.15em]" autocomplete="one-time-code" autocapitalize="off" spellcheck="false" maxlength="40" required />
        </FieldWrap>
        <button class="btn btn-primary btn-lg mt-1 w-full" :disabled="busy">
          <span v-if="busy" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
          Anmelden
        </button>
        <button v-if="step === 'code'" type="button" class="btn btn-lg w-full" :disabled="busy" @click="back">Zurück</button>
        <button v-else-if="canPasskey" type="button" class="btn btn-lg w-full" :disabled="busy" @click="withPasskey">
          <PhFingerprint :size="17" /> Mit Passkey anmelden
        </button>
      </div>
    </form>
  </AuthLayout>
</template>
