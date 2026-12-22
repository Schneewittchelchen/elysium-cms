<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhArrowLeft, PhArrowRight, PhCheck, PhCheckCircle, PhWarningCircle, PhXCircle } from '@phosphor-icons/vue';
import AuthLayout from '../components/AuthLayout.vue';
import FieldWrap from '../components/FieldWrap.vue';
import ToggleSwitch from '../components/ToggleSwitch.vue';
import { ApiError, errorMessage, http } from '../lib/api';
import { loadSession } from '../lib/session';

const route = useRoute();
const router = useRouter();

const steps = ['System', 'Website', 'Zugang', 'Start'] as const;
const step = ref(0);
const busy = ref(false);
const error = ref('');
const errors = ref<Record<string, string>>({});

const form = reactive({
  token: typeof route.query.token === 'string' ? route.query.token : '',
  site: { name: '', frontendUrl: '' },
  admin: { name: '', email: '', password: '', confirm: '' },
  demoContent: true,
});

interface Check {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}
const checks = ref<Check[] | null>(null);

async function verify() {
  error.value = '';
  busy.value = true;
  try {
    const res = await http.post<{ ok: boolean; checks: Check[] }>('/api/install/verify', { token: form.token.trim() });
    checks.value = res.checks;
  } catch (err) {
    checks.value = null;
    error.value = errorMessage(err);
  } finally {
    busy.value = false;
  }
}

const strength = computed(() => {
  const p = form.admin.password;
  let score = 0;
  if (p.length >= 10) score++;
  if (p.length >= 14) score++;
  if (/[A-Z]/.test(p) && /[a-z]/.test(p)) score++;
  if (/\d/.test(p)) score++;
  if (/[^A-Za-z0-9]/.test(p)) score++;
  return Math.min(4, score);
});
const strengthLabel = computed(() => ['Zu schwach', 'Schwach', 'Okay', 'Gut', 'Stark'][strength.value]);

function next() {
  error.value = '';
  errors.value = {};
  if (step.value === 1 && !form.site.name.trim()) {
    errors.value = { 'site.name': 'Bitte gib einen Namen ein' };
    return;
  }
  if (step.value === 2) {
    const e: Record<string, string> = {};
    if (!form.admin.name.trim()) e['admin.name'] = 'Bitte gib einen Namen ein';
    if (!/^\S+@\S+\.\S+$/.test(form.admin.email)) e['admin.email'] = 'Ungültige E-Mail-Adresse';
    if (form.admin.password.length < 10) e['admin.password'] = 'Mindestens 10 Zeichen';
    else if (form.admin.password !== form.admin.confirm) e['admin.confirm'] = 'Die Passwörter stimmen nicht überein';
    errors.value = e;
    if (Object.keys(e).length) return;
  }
  step.value++;
}

async function install() {
  error.value = '';
  busy.value = true;
  try {
    await http.post('/api/install', {
      token: form.token.trim(),
      site: { name: form.site.name, frontendUrl: form.site.frontendUrl.trim() },
      admin: { name: form.admin.name, email: form.admin.email, password: form.admin.password },
      demoContent: form.demoContent,
    });
    step.value = 4;
  } catch (err) {
    error.value = errorMessage(err);
    if (err instanceof ApiError && Object.keys(err.fields).length) {
      errors.value = err.fields;
      step.value = Object.keys(err.fields).some((k) => k.startsWith('admin')) ? 2 : 1;
    }
  } finally {
    busy.value = false;
  }
}

async function finish() {
  await loadSession(true);
  router.replace('/');
}
</script>

<template>
  <AuthLayout :width="540">
    <p class="mb-1.5 text-center text-[14px] font-medium text-brand">Einrichtung</p>
    <h1 class="mb-8 text-center">Elysium CMS installieren</h1>
    <div class="w-full rounded-lg border border-line bg-surface p-7 shadow-float">
    <!-- Fortschritt -->
    <ol v-if="step < 4" class="mb-7 grid grid-cols-4 gap-2">
      <li v-for="(label, i) in steps" :key="label" class="flex flex-col gap-2">
        <span class="h-[3px] rounded-full transition-colors" :class="i <= step ? 'bg-brand' : 'bg-line'" />
        <span class="text-[13px] font-medium" :class="i === step ? 'text-ink' : 'text-ink-3'">
          {{ i + 1 }}. {{ label }}
        </span>
      </li>
    </ol>

    <div v-if="error" class="mb-5 flex gap-2.5 rounded-md border border-danger/30 bg-danger-soft px-3.5 py-3 text-[14px] text-danger" role="alert">
      <PhWarningCircle :size="18" class="mt-px shrink-0" /> {{ error }}
    </div>

    <!-- 1: Token & Systemcheck -->
    <section v-if="step === 0" class="flex flex-col gap-5">
      <div>
        <h2>Systemprüfung</h2>
        <p class="mt-1 text-[14.5px] text-ink-3">
          Gib den Installations-Token ein. Er steht in der Konsole, in der du den Server gestartet hast – so kann niemand sonst deine
          Installation übernehmen.
        </p>
      </div>
      <FieldWrap label="Installations-Token" for="token">
        <div class="flex gap-2">
          <input id="token" v-model="form.token" class="input input-mono" autocomplete="off" spellcheck="false" @keydown.enter.prevent="verify" />
          <button class="btn" :disabled="!form.token || busy" @click="verify">Prüfen</button>
        </div>
      </FieldWrap>

      <ul v-if="checks" class="card divide-y divide-line">
        <li v-for="c in checks" :key="c.key" class="flex items-center gap-3 px-4 py-3">
          <PhCheckCircle v-if="c.ok" :size="20" weight="fill" class="shrink-0 text-published" />
          <PhXCircle v-else :size="20" weight="fill" class="shrink-0 text-danger" />
          <div class="min-w-0">
            <p class="font-medium">{{ c.label }}</p>
            <p class="truncate font-mono text-[12.5px] text-ink-3">{{ c.detail }}</p>
          </div>
        </li>
      </ul>

      <div class="flex justify-end">
        <button class="btn btn-primary" :disabled="!checks || checks.some((c) => !c.ok)" @click="next">
          Weiter <PhArrowRight :size="16" weight="bold" />
        </button>
      </div>
    </section>

    <!-- 2: Website -->
    <section v-else-if="step === 1" class="flex flex-col gap-5">
      <div>
        <h2>Deine Website</h2>
        <p class="mt-1 text-[14.5px] text-ink-3">Das kannst du später unter System jederzeit ändern.</p>
      </div>
      <FieldWrap label="Name der Website" for="siteName" required :error="errors['site.name']">
        <input id="siteName" v-model="form.site.name" class="input min-h-10" placeholder="z. B. Müller & Söhne" autofocus />
      </FieldWrap>
      <FieldWrap
        label="Frontend-URL"
        for="frontendUrl"
        hint="Wo die Website später läuft (optional). Wird u. a. an Extensions weitergegeben."
        :error="errors['site.frontendUrl']"
      >
        <input id="frontendUrl" v-model="form.site.frontendUrl" class="input input-mono" placeholder="https://www.example.com" />
      </FieldWrap>
      <div class="flex justify-between">
        <button class="btn btn-ghost" @click="step--"><PhArrowLeft :size="16" /> Zurück</button>
        <button class="btn btn-primary" @click="next">Weiter <PhArrowRight :size="16" weight="bold" /></button>
      </div>
    </section>

    <!-- 3: Administrator -->
    <section v-else-if="step === 2" class="flex flex-col gap-5">
      <div>
        <h2>Dein Zugang</h2>
        <p class="mt-1 text-[14.5px] text-ink-3">Das erste Konto bekommt die Rolle Administrator.</p>
      </div>
      <FieldWrap label="Name" for="adminName" required :error="errors['admin.name']">
        <input id="adminName" v-model="form.admin.name" class="input" autocomplete="name" autofocus />
      </FieldWrap>
      <FieldWrap label="E-Mail" for="adminEmail" required :error="errors['admin.email']">
        <input id="adminEmail" v-model="form.admin.email" class="input" type="email" autocomplete="username" />
      </FieldWrap>
      <div class="grid gap-4 grid-cols-1 sm:grid-cols-2">
        <FieldWrap label="Passwort" for="adminPw" required :error="errors['admin.password']">
          <input id="adminPw" v-model="form.admin.password" class="input" type="password" autocomplete="new-password" />
        </FieldWrap>
        <FieldWrap label="Passwort wiederholen" for="adminPw2" required :error="errors['admin.confirm']">
          <input id="adminPw2" v-model="form.admin.confirm" class="input" type="password" autocomplete="new-password" />
        </FieldWrap>
      </div>
      <div v-if="form.admin.password" class="flex items-center gap-3">
        <div class="grid flex-1 grid-cols-4 gap-1">
          <span
            v-for="i in 4"
            :key="i"
            class="h-1 rounded-full transition-colors"
            :class="i <= strength ? (strength < 2 ? 'bg-danger' : strength < 3 ? 'bg-draft' : 'bg-published') : 'bg-line'"
          />
        </div>
        <span class="w-20 text-right font-mono text-[12px] text-ink-3">{{ strengthLabel }}</span>
      </div>
      <div class="flex justify-between">
        <button class="btn btn-ghost" @click="step--"><PhArrowLeft :size="16" /> Zurück</button>
        <button class="btn btn-primary" @click="next">Weiter <PhArrowRight :size="16" weight="bold" /></button>
      </div>
    </section>

    <!-- 4: Inhalte & Abschluss -->
    <section v-else-if="step === 3" class="flex flex-col gap-5">
      <div>
        <h2>Fast geschafft</h2>
        <p class="mt-1 text-[14.5px] text-ink-3">Sechs Start-Inhaltstypen (Hero, Text, Text &amp; Bild, FAQ, Galerie, Call to Action) werden immer angelegt.</p>
      </div>
      <div class="card p-4">
        <ToggleSwitch
          v-model="form.demoContent"
          label="Beispielseiten anlegen"
          description="Startseite, Produkte, Über uns, Impressum … – praktisch, um die Delivery-API direkt auszuprobieren."
        />
      </div>
      <dl class="card grid grid-cols-[120px_1fr] gap-x-4 gap-y-2 p-4 text-[14.5px]">
        <dt class="text-ink-3">Website</dt>
        <dd class="font-medium">{{ form.site.name }}</dd>
        <dt class="text-ink-3">Administrator</dt>
        <dd class="font-medium">{{ form.admin.name }} · {{ form.admin.email }}</dd>
      </dl>
      <div class="flex justify-between">
        <button class="btn btn-ghost" :disabled="busy" @click="step--"><PhArrowLeft :size="16" /> Zurück</button>
        <button class="btn btn-primary btn-lg" :disabled="busy" @click="install">
          <span v-if="busy" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
          Elysium CMS installieren
        </button>
      </div>
    </section>

    <!-- Fertig -->
    <section v-else class="flex flex-col items-start gap-5">
      <span class="grid size-14 place-items-center rounded-[14px] bg-brand text-on-brand">
        <PhCheck :size="28" weight="bold" />
      </span>
      <div>
        <h2>Alles bereit</h2>
        <p class="mt-1 text-[14.5px] text-ink-3">
          Du bist angemeldet. Deine Seiten sind ab sofort als JSON abrufbar – z. B. unter <code class="text-ink">/page/produkte</code>.
        </p>
      </div>
      <button class="btn btn-primary btn-lg" @click="finish">Zum Backend <PhArrowRight :size="16" weight="bold" /></button>
    </section>
    </div>
  </AuthLayout>
</template>
