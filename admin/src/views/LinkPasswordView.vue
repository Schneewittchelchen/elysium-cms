<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { PhFingerprint, PhInfo, PhWarningCircle } from '@phosphor-icons/vue';
import AuthLayout from '../components/AuthLayout.vue';
import FieldWrap from '../components/FieldWrap.vue';
import { ApiError, errorMessage, fieldErrors, http } from '../lib/api';
import { loadSession, session } from '../lib/session';
import { getPasskey, passkeyProblem, type RequestOptions } from '../lib/passkeys';
import { toast } from '../lib/ui';
import { applyUiLanguage, hasUiLanguageChoice } from '../lib/i18n';

/**
 * Passwort setzen über einen Link aus einer Mail: „/reset“ (Passwort vergessen, vom Admin geschickt) und „/invite“
 * (Einladung). Meldet nicht an – danach geht es zur Anmeldeseite, die E-Mail ist vorausgefüllt.
 */
interface LinkInfo {
  kind: 'reset' | 'invite';
  /** Nur angedeutet (n***@example.com) */
  email: string;
  name: string;
  /** Das Konto hat Passkeys: Zum Zurücksetzen muss einer davon bestätigen */
  passkey: boolean;
  /** Das Konto ist noch nicht freigeschaltet */
  inactive: boolean;
  /** Sprache der Mail (null: keine eigene Wahl – Deutsch) */
  uiLanguage: string | null;
  publicKey?: { id: string; publicKey: RequestOptions };
}

const route = useRoute();
const router = useRouter();

// Das Token steht hinter „#“ (`/admin/reset#token=…`) – der Browser schickt es nie an den Server. Links aus älteren
// Mails tragen es noch als `?token=…`: Die gelten bis zu ihrem Ablauf weiter. Beides kommt sofort aus der Adressleiste
// (und damit aus Verlauf, Lesezeichen und Referer); zum Server geht das Token nur im Inhalt einer POST-Anfrage. Damit
// ein Neuladen (oder ein Handy, das den Tab wiederherstellt) nicht „abgelaufen“ zeigt, merkt sich nur dieser Tab das
// Token – bis das Passwort gesetzt ist oder der Server den Link nicht mehr kennt.
const TOKEN_KEY = `elysium:link-token:${String(route.name)}`;
function remembered(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}
function remember(value: string | null) {
  try {
    if (value) sessionStorage.setItem(TOKEN_KEY, value);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ohne Speicher: dann eben nur bis zum Neuladen */
  }
}
const fromHash = new URLSearchParams(route.hash.replace(/^#/, '')).get('token') ?? '';
const fromQuery = typeof route.query.token === 'string' ? route.query.token : '';
const fromAddress = fromHash || fromQuery;
const token = fromAddress || remembered();
if (fromAddress) remember(fromAddress);
if ('token' in route.query || route.hash) router.replace({ query: {}, hash: '' });

// Solange die Seite offen ist, schickt der Browser keine Herkunft mit – falls doch einmal ein Link nach außen geht
const referrer = document.createElement('meta');
referrer.name = 'referrer';
referrer.content = 'no-referrer';
document.head.append(referrer);
onBeforeUnmount(() => referrer.remove());

const isInvite = computed(() => route.name === 'invite');
const state = ref<'loading' | 'gone' | 'failed' | 'ready'>('loading');
const info = ref<LinkInfo | null>(null);
const form = reactive({ next: '', confirm: '', errors: {} as Record<string, string> });
const error = ref('');
const busy = ref(false);
/** Fertig – eine späte Antwort (etwa von einem zweiten Klick) ändert nichts mehr */
let done = false;

async function load() {
  if (!token) return void (state.value = 'gone');
  try {
    const fresh = await http.post<LinkInfo>('/api/auth/link/info', { token });
    // Die Seite in der Sprache der Mail – nur, solange sich der Browser noch keine Sprache gemerkt hat. Die Wahl wird
    // gespeichert, bevor die Seite neu lädt: Danach (und auf der Anmeldeseite) gilt sie, ein zweites Neuladen gibt es nicht.
    // Das Token übersteht das Neuladen (sessionStorage).
    if (!hasUiLanguageChoice() && applyUiLanguage(fresh.uiLanguage)) return;
    info.value = fresh;
    state.value = 'ready';
  } catch (err) {
    if (err instanceof ApiError && err.status === 410) {
      remember(null);
      state.value = 'gone';
    } else {
      error.value = errorMessage(err);
      state.value = 'failed';
    }
  }
}
void load();

function retry() {
  error.value = '';
  state.value = 'loading';
  void load();
}

/** Regeln für Passwörter wie auf dem Server (passwordSchema): 10 bis 200 Zeichen, mindestens 5 verschiedene */
function passwordProblem(password: string): string | null {
  if (password.length < 10) return 'Mindestens 10 Zeichen';
  if (password.length > 200) return 'Höchstens 200 Zeichen';
  if (new Set(password).size < 5) return 'Das Passwort ist zu einfach';
  return null;
}

const site = computed(() => session.siteName || 'Elysium CMS');
const heading = computed(() => (info.value?.kind === 'invite' ? `Willkommen bei ${site.value}` : 'Neues Passwort'));

async function submit() {
  if (busy.value || done || !info.value) return;
  error.value = '';
  form.errors = {};
  // Vorher prüfen, was sich prüfen lässt (dieselben Regeln wie auf dem Server) – sonst bestätigt man den Passkey umsonst
  const rule = passwordProblem(form.next);
  if (rule) {
    form.errors = { next: rule };
    return;
  }
  if (form.next !== form.confirm) {
    form.errors = { confirm: 'Die Passwörter stimmen nicht überein' };
    return;
  }
  busy.value = true;
  try {
    let passkey;
    if (info.value.passkey && info.value.publicKey) {
      try {
        passkey = { id: info.value.publicKey.id, credential: await getPasskey(info.value.publicKey.publicKey) };
      } catch (err) {
        // Selbst abgebrochen: kein Fehler, die Aufgabe des Servers gilt weiter
        error.value = passkeyProblem(err) ?? '';
        return;
      }
    }
    const res = await http.post<{ ok: boolean; email: string }>('/api/auth/link', { token, password: form.next, passkey });
    done = true;
    remember(null);
    // Die Sitzungen der Person enden. Wer in diesem Browser als jemand anderes angemeldet ist, bleibt es – die
    // Anmeldeseite führte dann ohnehin zur Übersicht.
    await loadSession(true);
    if (session.user) {
      toast.success('Passwort gesetzt');
      await router.replace('/');
    } else await router.replace({ name: 'login', query: { reset: 'done', email: res.email } });
  } catch (err) {
    if (done) return;
    if (err instanceof ApiError && err.status === 410) {
      remember(null);
      state.value = 'gone';
      return;
    }
    error.value = errorMessage(err);
    form.errors = { next: fieldErrors(err).password ?? '' };
    // Passkey fehlt, passte nicht oder hat zu lange gedauert: neue Aufgabe holen, dann noch einmal versuchen
    if (err instanceof ApiError && err.status === 401) await reloadChallenge();
  } finally {
    busy.value = false;
  }
}

async function reloadChallenge() {
  try {
    const fresh = await http.post<LinkInfo>('/api/auth/link/info', { token });
    if (!done) info.value = fresh;
  } catch (err) {
    if (!done && err instanceof ApiError && err.status === 410) {
      remember(null);
      state.value = 'gone';
    }
  }
}

function requestNewLink() {
  router.replace({ name: 'login', query: { forgot: '1' } });
}
</script>

<template>
  <AuthLayout>
    <div v-if="state === 'loading'" class="h-64 w-full animate-pulse rounded-lg bg-sunk" />

    <template v-else-if="state === 'gone' || state === 'failed'">
      <h1 class="text-center">{{ isInvite ? 'Einladung' : 'Neues Passwort' }}</h1>
      <div class="mt-8 flex w-full flex-col gap-4 rounded-lg border border-line bg-surface p-6 shadow-float">
        <div class="flex gap-2.5 rounded-sm bg-danger-soft px-3 py-2.5 text-[14px] text-danger" role="alert">
          <PhWarningCircle :size="17" class="mt-px shrink-0" />
          {{ state === 'gone' ? 'Dieser Link ist abgelaufen oder wurde schon benutzt.' : error }}
        </div>
        <p v-if="state === 'gone' && isInvite" class="text-[14.5px] leading-relaxed text-ink-2">Bitte frag nach einer neuen Einladung.</p>
        <button v-else-if="state === 'gone' && session.mail" type="button" class="btn btn-primary btn-lg w-full" @click="requestNewLink">Neuen Link anfordern</button>
        <button v-else-if="state === 'failed'" type="button" class="btn btn-primary btn-lg w-full" @click="retry">Erneut versuchen</button>
      </div>
    </template>

    <template v-else-if="info">
      <h1 class="text-center">{{ heading }}</h1>
      <p class="mt-1.5 mb-8 text-center text-ink-3">{{ info.name }} · {{ info.email }}</p>

      <form class="w-full rounded-lg border border-line bg-surface p-6 shadow-float" @submit.prevent="submit">
        <div class="flex flex-col gap-4">
          <div v-if="error" class="flex gap-2.5 rounded-sm bg-danger-soft px-3 py-2.5 text-[14px] text-danger" role="alert">
            <PhWarningCircle :size="17" class="mt-px shrink-0" /> {{ error }}
          </div>
          <p v-if="info.inactive" class="flex gap-2.5 rounded-sm bg-draft-soft px-3 py-2.5 text-[14px] text-ink-2">
            <PhInfo :size="17" class="mt-px shrink-0 text-draft" /> Dein Konto wird noch von einem Admin freigeschaltet.
          </p>
          <FieldWrap label="Passwort" for="link-password" hint="Mindestens 10 Zeichen." :error="form.errors.next">
            <input id="link-password" v-model="form.next" class="input min-h-10" type="password" autocomplete="new-password" required autofocus />
          </FieldWrap>
          <FieldWrap label="Passwort wiederholen" for="link-confirm" :error="form.errors.confirm">
            <input id="link-confirm" v-model="form.confirm" class="input min-h-10" type="password" autocomplete="new-password" required />
          </FieldWrap>
          <p v-if="info.passkey" class="flex gap-2.5 text-[14px] text-ink-2">
            <PhFingerprint :size="17" class="mt-px shrink-0 text-ink-3" /> Bestätige zum Schluss mit deinem Passkey.
          </p>
          <button class="btn btn-primary btn-lg mt-1 w-full" :disabled="busy">
            <span v-if="busy" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
            Passwort setzen
          </button>
          <p v-if="info.passkey" class="text-center text-[13px] text-ink-3">Passkey nicht zur Hand? Frag einen Admin, deinen Anmeldeschutz zurückzusetzen.</p>
        </div>
      </form>
    </template>
  </AuthLayout>
</template>
