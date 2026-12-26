<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { PhArrowCounterClockwise, PhCheck, PhCheckCircle, PhCopy, PhDownloadSimple, PhSparkle, PhWarning } from '@phosphor-icons/vue';
import FieldWrap from '../FieldWrap.vue';
import Modal from '../Modal.vue';
import { ApiError, errorMessage, http } from '../../lib/api';
import { describePowers, type Power } from '../../lib/extensionPowers';
import { useRestartWatch } from '../../lib/extensionRestart';
import { confirmDialog, storage, toast } from '../../lib/ui';

/**
 * Extension von der KI schreiben lassen: beschreiben → lesen, was sie kann (und den Code) → mit Passwort freigeben.
 * Der Code liegt auf dem Server; von hier geht nur die Prüfsumme dessen zurück, was zu sehen war.
 */
const emit = defineEmits<{ created: []; 'show-installed': [] }>();
/** Es liegt etwas auf dem Tisch – dann blendet die Seite den Baukasten aus */
const busy = defineModel<boolean>('busy', { default: false });

interface Version {
  code: string;
  summary: string;
  steps: string[];
  name: string;
  title: string;
  hash: string;
  powers: Power[];
}
interface Draft {
  id: string;
  state: 'working' | 'ready' | 'failed';
  error: string | null;
  problems: string[];
  version: Version | null;
}

const info = ref<{ admin: boolean; available: boolean; via: string | null; reason: string | null; install: { allowed: boolean; reason?: string } } | null>(null);
const wish = ref(storage<string>('extension-wish', '').get());
watch(wish, (v) => storage<string>('extension-wish', '').set(v));
const change = ref('');
const draft = ref<Draft | null>(null);
const stored = storage<string>('extension-draft', '');
const sending = ref(false);
const error = ref('');

const powers = computed(() => describePowers(draft.value?.version?.powers ?? []));
const working = computed(() => draft.value?.state === 'working');

const EXAMPLES = [
  'Eine Liste mit Terminen, die ich im Backend pflege und auf der Website anzeigen kann.',
  'Schick mir eine E-Mail, sobald eine Seite veröffentlicht wird.',
  'Bilder ohne Beschreibung sollen beim Veröffentlichen einer Seite gemeldet werden.',
];

// ---------------------------------------------------------------- Entwurf
let timer: ReturnType<typeof setTimeout> | undefined;
let alive = true;
onBeforeUnmount(() => {
  alive = false;
  clearTimeout(timer);
});
function take(next: Draft | null) {
  clearTimeout(timer);
  draft.value = next;
  stored.set(next?.id ?? '');
  if (alive && next?.state === 'working') timer = setTimeout(() => refresh(next.id), 2000);
}
async function refresh(id: string) {
  try {
    const next = await http.get<Draft>(`/api/admin/extensions/ai/drafts/${id}`);
    if (stored.get() === id) take(next);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      // Entwürfe liegen nur im Arbeitsspeicher des Servers – nach einem Neustart sind sie weg, die Beschreibung bleibt
      take(null);
      error.value = errorMessage(err);
    } else if (alive) timer = setTimeout(() => refresh(id), 4000);
  }
}
onMounted(async () => {
  info.value = await http.get<NonNullable<typeof info.value>>('/api/admin/extensions/ai').catch(() => null);
  const id = stored.get();
  if (id && info.value?.admin) await refresh(id);
});

async function send(path: string, body: object, done?: () => void) {
  sending.value = true;
  error.value = '';
  try {
    take(await http.post<Draft>(path, body));
    done?.();
  } catch (err) {
    error.value = errorMessage(err);
  } finally {
    sending.value = false;
  }
}
const start = () => send('/api/admin/extensions/ai/drafts', { wish: wish.value });
const revise = () => send(`/api/admin/extensions/ai/drafts/${draft.value!.id}/revise`, { change: change.value }, () => (change.value = ''));
async function discard() {
  if (draft.value?.version && !(await confirmDialog({ title: 'Entwurf verwerfen?', message: 'Der Code geht verloren. Deine Beschreibung bleibt stehen.', confirmLabel: 'Verwerfen', danger: true }))) return;
  take(null);
  error.value = '';
}

const copy = () => navigator.clipboard.writeText(draft.value!.version!.code).then(() => toast.success('Kopiert'));
function download() {
  const { code, name } = draft.value!.version!;
  const url = URL.createObjectURL(new Blob([code], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'index.mjs';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast.success(`Heruntergeladen – ablegen unter extensions/${name}/index.mjs`);
}

// ---------------------------------------------------------------- Freigabe
const approve = ref({ open: false, password: '', error: '', busy: false });
const installed = ref<{ title: string; steps: string[]; found: boolean } | null>(null);
const restart = useRestartWatch(() => {
  if (installed.value) installed.value.found = true;
  emit('created');
});
async function install() {
  const { id, version } = draft.value!;
  approve.value.busy = true;
  approve.value.error = '';
  try {
    const res = await http.post<{ name: string }>(`/api/admin/extensions/ai/drafts/${id}/install`, { hash: version!.hash, currentPassword: approve.value.password });
    installed.value = { title: version!.title, steps: version!.steps, found: false };
    approve.value.open = false;
    wish.value = '';
    take(null);
    restart.watch(res.name);
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      // Der Entwurf ist nicht mehr der, der hier zu sehen war – erst den heutigen zeigen
      approve.value.open = false;
      toast.error(errorMessage(err));
      await refresh(id);
    } else approve.value.error = errorMessage(err);
  } finally {
    approve.value.password = '';
    approve.value.busy = false;
  }
}
function again() {
  restart.stop();
  installed.value = null;
}
watch([draft, installed], () => (busy.value = !!draft.value || !!installed.value), { immediate: true });
</script>

<template>
  <div v-if="info?.admin" class="max-w-[720px]">
    <!-- Installiert -->
    <section v-if="installed" class="card flex flex-col gap-4 p-7">
      <h2 class="flex items-center gap-2.5 text-[19px]"><PhCheckCircle :size="24" weight="fill" class="shrink-0 text-published" /> {{ `Extension „${installed.title}“ ist installiert` }}</h2>
      <p v-if="installed.found" class="text-[15px] leading-relaxed text-ink-2">Sie ist eingeschaltet und läuft.</p>
      <p v-else class="flex items-center gap-2.5 text-[14.5px] text-ink-3">
        <span class="size-2 shrink-0 animate-pulse rounded-full bg-draft" />
        Warte auf den Neustart des Servers … (in der Entwicklung passiert das von selbst, sonst bitte einmal neu starten)
      </p>
      <div v-if="installed.steps.length">
        <h3 class="text-[15px] font-semibold">Das ist noch zu tun</h3>
        <ul class="mt-1.5 flex list-disc flex-col gap-1 pl-5 text-[15px] leading-relaxed text-ink-2">
          <li v-for="s in installed.steps" :key="s">{{ s }}</li>
        </ul>
      </div>
      <div class="flex flex-wrap gap-2 pt-1">
        <button v-if="installed.found" type="button" class="btn btn-primary" @click="emit('show-installed')">Zu „Installiert“</button>
        <button type="button" class="btn" @click="again">Weitere schreiben</button>
      </div>
    </section>

    <!-- Beschreiben -->
    <section v-else-if="!draft" class="card p-7" :class="info.available && 'ai-ring'">
      <h2 class="flex items-center gap-2 text-[17px]"><PhSparkle :size="18" weight="fill" class="ai-icon" /> Von der KI schreiben lassen</h2>
      <template v-if="info.available">
        <p class="mt-1 text-[14px] text-ink-3">Beschreib in eigenen Worten, was dir fehlt. Du siehst danach, was die Extension kann, und gibst sie frei – vorher läuft nichts.</p>
        <form class="mt-4 flex flex-col gap-3" @submit.prevent="start">
          <textarea v-model="wish" class="textarea min-h-28 text-[15px]" maxlength="4000" aria-label="Was soll die Extension tun?" placeholder="Was soll die Extension tun?" />
          <div v-if="!wish" class="flex flex-col items-start gap-1.5">
            <button v-for="e in EXAMPLES" :key="e" type="button" class="text-left text-[14px] text-ink-2 hover:text-ink hover:underline" @click="wish = e">„{{ e }}“</button>
          </div>
          <p v-if="error" class="rounded-sm bg-danger-soft px-3.5 py-2.5 text-[14.5px] text-danger" role="alert">{{ error }}</p>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button class="btn btn-ai" :disabled="sending || wish.trim().length < 10"><PhSparkle :size="15" weight="fill" class="ai-icon" /> Entwurf schreiben</button>
            <span v-if="info.via" class="text-[13px] text-ink-3">{{ `Über ${info.via}. Mitgeschickt werden deine Beschreibung und die Namen deiner Inhaltstypen und Extensions.` }}</span>
          </div>
        </form>
      </template>
      <template v-else>
        <p class="mt-1 text-[14px] leading-relaxed text-ink-3">{{ info.reason || 'Dafür müssen die KI-Funktionen eingeschaltet sein.' }}</p>
        <RouterLink to="/ki" class="btn mt-4 hover:no-underline">Zu den KI-Einstellungen</RouterLink>
      </template>
    </section>

    <div v-else class="flex flex-col gap-5">
      <p v-if="working" class="ai-working flex items-center gap-2.5 rounded-md bg-surface px-5 py-4 text-[15px] text-ink-2" role="status">
        <PhSparkle :size="17" weight="fill" class="ai-icon shrink-0" /> Die KI schreibt, der Server prüft. Das dauert meist ein paar Minuten – du kannst die Seite verlassen.
      </p>

      <section v-if="draft.error" class="card px-6 py-5" role="alert">
        <h2 class="flex items-center gap-2 text-[16px]"><PhWarning :size="18" class="shrink-0 text-draft" /> {{ draft.version ? 'Die Änderung hat nicht geklappt' : 'Das hat nicht geklappt' }}</h2>
        <p class="mt-1.5 text-[15px] leading-relaxed text-ink-2">{{ draft.error }}</p>
        <p v-if="draft.version" class="mt-1 text-[14px] text-ink-3">Der Entwurf darunter ist unverändert.</p>
        <details v-if="draft.problems.length" class="mt-3 text-[13.5px] text-ink-3">
          <summary class="cursor-pointer">Was die Prüfung beanstandet hat</summary>
          <ul class="mt-2 flex list-disc flex-col gap-1 pl-5"><li v-for="p in draft.problems" :key="p" class="break-words">{{ p }}</li></ul>
        </details>
        <button v-if="!draft.version" type="button" class="btn mt-4" @click="discard"><PhArrowCounterClockwise :size="15" /> Beschreibung ändern</button>
      </section>

      <template v-if="draft.version">
        <section class="card flex flex-col gap-6 p-7" :class="working && 'pointer-events-none opacity-60'">
          <div>
            <h2 class="text-[19px] break-words">{{ draft.version.title }}</h2>
            <p class="mt-2 text-[15px] leading-relaxed break-words whitespace-pre-line text-ink-2">{{ draft.version.summary }}</p>
            <p class="mt-1.5 text-[13px] text-ink-3">So beschreibt die KI ihre Extension.</p>
          </div>

          <div>
            <h3 class="text-[16px] font-semibold">Das kann sie</h3>
            <p class="mt-0.5 text-[13.5px] text-ink-3">Vom Server am Code abgelesen. Passt das zu dem, was du wolltest?</p>
            <ul class="mt-3 flex flex-col gap-2.5">
              <li v-for="p in powers" :key="p.kind" class="flex items-start gap-2.5 text-[15px] leading-snug">
                <PhWarning v-if="p.attention" :size="17" weight="fill" class="mt-0.5 shrink-0 text-draft" aria-label="Genau ansehen" />
                <PhCheck v-else :size="17" class="mt-0.5 shrink-0 text-ink-3" />
                <span class="min-w-0"
                  >{{ p.text }}<span v-if="p.detail" class="block text-[13.5px] break-words text-ink-3">{{ p.detail }}</span></span
                >
              </li>
            </ul>
          </div>

          <details>
            <summary class="cursor-pointer text-[15px] font-medium">Code ansehen</summary>
            <pre class="mt-3 max-h-[480px] overflow-auto rounded-sm whitespace-pre-wrap break-words bg-sunk p-4 font-mono text-[12.5px] leading-relaxed" tabindex="0">{{ draft.version.code }}</pre>
            <div class="mt-2 flex flex-wrap gap-2">
              <button type="button" class="btn btn-ghost" @click="copy"><PhCopy :size="15" /> Kopieren</button>
              <button type="button" class="btn btn-ghost" @click="download"><PhDownloadSimple :size="15" /> Herunterladen</button>
            </div>
          </details>

          <div class="flex flex-wrap items-center gap-2 border-t border-line pt-5">
            <button v-if="info.install.allowed" type="button" class="btn btn-primary" :disabled="working" @click="approve = { open: true, password: '', error: '', busy: false }">Freigeben …</button>
            <button v-else type="button" class="btn btn-primary" @click="download"><PhDownloadSimple :size="16" /> Herunterladen</button>
            <button type="button" class="btn btn-ghost" @click="discard">Verwerfen</button>
          </div>
          <p v-if="!info.install.allowed" class="-mt-3 text-[13.5px] leading-relaxed text-ink-3">{{ info.install.reason }}</p>
        </section>

        <form v-if="!working" class="card ai-ring flex flex-col gap-3 px-7 py-5" @submit.prevent="revise">
          <FieldWrap label="Soll etwas anders sein?">
            <textarea v-model="change" class="textarea min-h-16" maxlength="4000" placeholder="z. B. Zeig auch das Datum an." />
          </FieldWrap>
          <p v-if="error" class="rounded-sm bg-danger-soft px-3.5 py-2.5 text-[14.5px] text-danger" role="alert">{{ error }}</p>
          <button class="btn btn-ai self-start" :disabled="sending || change.trim().length < 3"><PhSparkle :size="15" weight="fill" class="ai-icon" /> Ändern lassen</button>
        </form>
      </template>
    </div>

    <Modal :open="approve.open" title="Extension freigeben" @close="approve.open = false">
      <form id="approve-form" class="flex flex-col gap-4" @submit.prevent="install">
        <p class="text-[15px] leading-relaxed text-ink-2">
          Danach läuft dieser Code auf deinem Server – mit denselben Möglichkeiten wie das CMS selbst. Der Server hat ihn geprüft, das ersetzt aber keinen eigenen Blick. Wenn du unsicher bist, lass jemanden darübersehen, der programmiert.
        </p>
        <FieldWrap label="Aktuelles Passwort" required :error="approve.error">
          <input v-model="approve.password" class="input" type="password" autocomplete="current-password" />
        </FieldWrap>
      </form>
      <template #footer>
        <button class="btn" @click="approve.open = false">Abbrechen</button>
        <button class="btn btn-primary" form="approve-form" :disabled="!approve.password || approve.busy">Installieren</button>
      </template>
    </Modal>
  </div>
</template>
