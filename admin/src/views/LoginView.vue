<script setup lang="ts">
import { nextTick, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhFingerprint, PhWarningCircle } from '@phosphor-icons/vue';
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
/** Zweiter Schritt, nur bei Konten mit eingeschalteter Authenticator-App */
const step = ref<'password' | 'code'>('password');
const code = ref('');
const codeInput = ref<HTMLInputElement>();
const error = ref('');
const busy = ref(false);
const canPasskey = passkeysSupported();

async function enter() {
  await loadSession(true);
  const next = typeof route.query.next === 'string' && route.query.next.startsWith('/') ? route.query.next : '/';
  router.replace(next);
}

async function submit() {
  error.value = '';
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
    <h1 class="text-center">Anmelden</h1>
    <p class="mt-1.5 mb-8 text-center text-ink-3">bei {{ session.siteName || 'Elysium CMS' }}</p>

    <form class="w-full rounded-lg border border-line bg-surface p-6 shadow-float" @submit.prevent="submit">
      <div class="flex flex-col gap-4">
        <div v-if="error" class="flex gap-2.5 rounded-sm bg-danger-soft px-3 py-2.5 text-[14px] text-danger" role="alert">
          <PhWarningCircle :size="17" class="mt-px shrink-0" /> {{ error }}
        </div>
        <template v-if="step === 'password'">
          <FieldWrap label="E-Mail" for="email">
            <input id="email" v-model="email" class="input min-h-10" type="email" autocomplete="username" required autofocus />
          </FieldWrap>
          <FieldWrap label="Passwort" for="password">
            <input id="password" v-model="password" class="input min-h-10" type="password" autocomplete="current-password" required />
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
