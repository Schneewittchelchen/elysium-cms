<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhWarningCircle } from '@phosphor-icons/vue';
import AuthLayout from '../components/AuthLayout.vue';
import FieldWrap from '../components/FieldWrap.vue';
import { errorMessage, http } from '../lib/api';
import { loadSession, session } from '../lib/session';

const route = useRoute();
const router = useRouter();
const email = ref('');
const password = ref('');
const error = ref('');
const busy = ref(false);

async function submit() {
  error.value = '';
  busy.value = true;
  try {
    await http.post('/api/auth/login', { email: email.value, password: password.value });
    await loadSession(true);
    const next = typeof route.query.next === 'string' && route.query.next.startsWith('/') ? route.query.next : '/';
    router.replace(next);
  } catch (err) {
    error.value = errorMessage(err);
    password.value = '';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthLayout>
    <h1 class="text-center">Anmelden</h1>
    <p class="mt-1.5 mb-8 text-center text-ink-3">bei {{ session.siteName || 'Mediend' }}</p>

    <form class="w-full rounded-lg border border-line bg-surface p-6 shadow-float" @submit.prevent="submit">
      <div class="flex flex-col gap-4">
        <div v-if="error" class="flex gap-2.5 rounded-sm bg-danger-soft px-3 py-2.5 text-[14px] text-danger" role="alert">
          <PhWarningCircle :size="17" class="mt-px shrink-0" /> {{ error }}
        </div>
        <FieldWrap label="E-Mail" for="email">
          <input id="email" v-model="email" class="input min-h-10" type="email" autocomplete="username" required autofocus />
        </FieldWrap>
        <FieldWrap label="Passwort" for="password">
          <input id="password" v-model="password" class="input min-h-10" type="password" autocomplete="current-password" required />
        </FieldWrap>
        <button class="btn btn-primary btn-lg mt-1 w-full" :disabled="busy">
          <span v-if="busy" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
          Anmelden
        </button>
      </div>
    </form>
  </AuthLayout>
</template>
