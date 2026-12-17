<script lang="ts">
import { reactive } from 'vue';

interface Turn {
  role: 'user' | 'assistant';
  text: string;
  chapter?: string | null;
}
/** Das Gespräch bleibt erhalten, solange das Backend offen ist – auch wenn man zwischendurch woanders hinklickt */
const talk = reactive({ turns: [] as Turn[] });
</script>

<script setup lang="ts">
import { h, nextTick, onMounted, ref, type FunctionalComponent } from 'vue';
import { PhArrowRight, PhBroom, PhSparkle } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import { ApiError, errorMessage, http } from '../lib/api';
import { can } from '../lib/session';
import { buildDocs } from '../lib/docs';

/**
 * Hilfs-Assistent (Menü „Infos“): Fragen zum Backend in eigenen Worten stellen. Er stützt sich auf die Dokumentation, sieht keine Inhalte
 * und ändert nichts – deshalb steht unter jeder Antwort, wo man es nachlesen kann.
 *
 * Gestaltet wie alle KI-Funktionen im Backend: Funken im Verlauf, 1px-Verlaufsrand, keine gefüllten Flächen.
 */
const chapters = buildDocs('');
const titleOf = (id: string) => chapters.find((c) => c.id === id)?.title ?? null;

/** null = wird geprüft; 'off' = Extension aus; 'no-access' = kein Schlüssel und kein Claude Code; 'not-allowed' = Recht fehlt */
const state = ref<null | 'ready' | 'off' | 'no-access' | 'not-allowed'>(null);
const via = ref<string | null>(null);
const reason = ref<string | null>(null);
onMounted(async () => {
  try {
    const res = await http.get<{ available: boolean; allowed?: boolean; via: string | null; reason: string | null }>('/api/ext/ai-pages/help');
    state.value = res.allowed === false ? 'not-allowed' : res.available ? 'ready' : 'no-access';
    via.value = res.via;
    reason.value = res.reason;
  } catch {
    state.value = 'off';
  }
  scrollDown();
});

const question = ref('');
const busy = ref(false);
const error = ref('');
const end = ref<HTMLElement>();
const input = ref<HTMLTextAreaElement>();
const scrollDown = () => nextTick(() => end.value?.scrollIntoView({ block: 'end' }));

const SUGGESTIONS = ['Wie veröffentliche ich eine Seite?', 'Was ist der Unterschied zwischen Element und Datensatz?', 'Wie binde ich mein Frontend an den visuellen Editor an?', 'Wie richte ich einen Passkey ein?'];

async function send(text = question.value) {
  const q = text.trim();
  if (!q || busy.value) return;
  error.value = '';
  // Nur die letzten Runden, gekürzt – mehr berücksichtigt der Server ohnehin nicht
  const history = talk.turns.slice(-8).map((t) => ({ role: t.role, text: t.text.slice(0, 4000) }));
  talk.turns.push({ role: 'user', text: q });
  question.value = '';
  busy.value = true;
  scrollDown();
  try {
    const res = await http.post<{ answer: string; chapter: string | null }>('/api/ext/ai-pages/help', { question: q, history });
    talk.turns.push({ role: 'assistant', text: res.answer, chapter: res.chapter });
  } catch (err) {
    // Die Frage zurück ins Feld – nichts geht verloren
    talk.turns.pop();
    question.value = q;
    // Die Tagesgrenze erklärt der Server selbst; sonst heißt 429: zu viele Fragen in kurzer Zeit
    error.value = err instanceof ApiError && err.status === 429 && err.code !== 'DAILY_LIMIT' ? 'Das waren viele Fragen in kurzer Zeit. Bitte warte ein paar Minuten.' : errorMessage(err);
  } finally {
    busy.value = false;
    scrollDown();
    nextTick(() => input.value?.focus());
  }
}
function reset() {
  talk.turns = [];
  error.value = '';
  nextTick(() => input.value?.focus());
}

/** Antworten als Text mit wenigen Auszeichnungen – nie als eingesetztes HTML */
const inline = (text: string) =>
  text
    .split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/)
    .filter(Boolean)
    .map((t) =>
      t.startsWith('`')
        ? h('code', { class: 'rounded-[5px] bg-sunk px-1.5 py-0.5 font-mono text-[0.9em]' }, t.slice(1, -1))
        : t.startsWith('**')
          ? h('strong', { class: 'font-semibold' }, t.slice(2, -2))
          : t.length > 2 && t.startsWith('*') && t.endsWith('*')
            ? h('em', t.slice(1, -1))
            : t,
    );
const Answer: FunctionalComponent<{ text: string }> = (props) => {
  const out = [];
  let code: string[] | null = null;
  for (const line of props.text.split('\n')) {
    if (line.trim().startsWith('```')) {
      if (code) out.push(h('code', { class: 'code my-1' }, code.join('\n')));
      code = code ? null : [];
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    const bullet = /^\s*[-•]\s+(.*)$/.exec(line);
    const step = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    if (bullet) out.push(h('p', { class: 'flex gap-2.5' }, [h('span', { class: 'mt-[9px] size-1.5 shrink-0 rounded-full bg-brand' }), h('span', inline(bullet[1]!))]));
    else if (step) out.push(h('p', { class: 'flex gap-2.5' }, [h('span', { class: 'w-5 shrink-0 font-mono text-[13px] leading-[1.7] text-ink-3' }, `${step[1]}.`), h('span', inline(step[2]!))]));
    else if (line.trim()) out.push(h('p', inline(line)));
  }
  if (code) out.push(h('code', { class: 'code my-1' }, code.join('\n')));
  return out;
};
Answer.props = ['text'];
</script>

<template>
  <ViewFrame width="narrow">
    <PageHeader title="Hilfs-Assistent" description="Frag in eigenen Worten, wie etwas im Backend geht – die Antwort kommt aus der Dokumentation.">
      <button v-if="talk.turns.length" class="btn" @click="reset"><PhBroom :size="15" /> Neues Gespräch</button>
    </PageHeader>

    <div v-if="state === null" class="h-40 animate-pulse rounded-md bg-sunk" />

    <!-- Nicht eingerichtet: sagen, was fehlt -->
    <section v-else-if="state !== 'ready'" class="card px-6 py-6">
      <h2 class="text-[17px]">{{ state === 'off' ? 'Der Hilfs-Assistent ist ausgeschaltet' : state === 'not-allowed' ? 'Dafür fehlt dir ein Recht' : 'Es fehlt ein Zugang zur KI' }}</h2>
      <p class="mt-1.5 max-w-[62ch] text-[15px] leading-relaxed text-ink-2">
        <template v-if="state === 'off'">Der Hilfs-Assistent gehört zu den KI-Funktionen. Sobald sie unter „Einstellungen → KI“ eingeschaltet sind, kannst du hier Fragen stellen.</template>
        <template v-else>{{ reason ?? 'Trag unter „Einstellungen → KI“ einen API-Schlüssel ein – oder installiere auf dem Server Claude Code.' }}</template>
      </p>
      <div class="mt-4 flex flex-wrap gap-2">
        <RouterLink v-if="can('extensions.manage') && state !== 'not-allowed'" to="/ki" class="btn btn-primary hover:no-underline">Zu den KI-Einstellungen</RouterLink>
        <RouterLink to="/docs" class="btn hover:no-underline">Zur Dokumentation</RouterLink>
      </div>
      <p v-if="!can('extensions.manage') && state !== 'not-allowed'" class="mt-3 text-[14px] text-ink-3">Das kann jemand mit Verwaltungsrechten einrichten.</p>
    </section>

    <template v-else>
      <!-- Noch leer: ein paar Fragen zum Anklicken -->
      <section v-if="!talk.turns.length" class="card ai-ring px-6 py-6">
        <p class="flex items-center gap-2 text-[15px] font-semibold"><PhSparkle :size="18" weight="fill" class="ai-icon" /> Womit kann ich helfen?</p>
        <div class="mt-3 flex flex-col items-start gap-2">
          <button v-for="s in SUGGESTIONS" :key="s" type="button" class="btn btn-ai h-auto min-h-9 rounded-full py-1.5 text-left font-medium" @click="send(s)">
            <PhSparkle :size="14" weight="fill" class="ai-icon shrink-0" /> {{ s }}
          </button>
        </div>
      </section>

      <ol v-else class="flex flex-col gap-4" aria-live="polite">
        <li v-for="(t, i) in talk.turns" :key="i" class="flex" :class="t.role === 'user' && 'justify-end'">
          <p v-if="t.role === 'user'" class="max-w-[80%] rounded-[16px] rounded-br-[5px] bg-sunk px-4 py-2.5 text-[15px] leading-relaxed break-words whitespace-pre-line text-ink">{{ t.text }}</p>
          <div v-else class="card ai-ring max-w-[92%] px-5 py-4">
            <p class="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold tracking-wide text-ink-3 uppercase"><PhSparkle :size="14" weight="fill" class="ai-icon" /> Hilfs-Assistent</p>
            <div class="flex flex-col gap-2 text-[15px] leading-relaxed break-words text-ink"><Answer :text="t.text" /></div>
            <RouterLink v-if="t.chapter && titleOf(t.chapter)" :to="`/docs/${t.chapter}`" class="mt-3 inline-flex items-center gap-1.5 text-[14px] font-medium text-brand">
              Nachlesen: {{ titleOf(t.chapter) }} <PhArrowRight :size="14" />
            </RouterLink>
          </div>
        </li>
        <li v-if="busy" class="flex">
          <!-- Die KI arbeitet: der Verlauf wandert im Rand – wie bei „Seiten-Assistent“ -->
          <p class="ai-working flex items-center gap-2.5 rounded-md bg-surface px-5 py-3.5 text-[14.5px] text-ink-2">
            <PhSparkle :size="16" weight="fill" class="ai-icon" /> Sucht in der Dokumentation …
          </p>
        </li>
      </ol>

      <form class="sticky bottom-0 mt-5 bg-paper pt-2 pb-1" @submit.prevent="send()">
        <p v-if="error" class="mb-2 rounded-sm bg-danger-soft px-3.5 py-2.5 text-[14.5px] text-danger" role="alert">{{ error }}</p>
        <div class="ai-ring flex items-end gap-2 rounded-[16px] bg-surface p-2 transition-shadow focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--ai-3)_14%,transparent)]">
          <textarea
            ref="input"
            v-model="question"
            rows="1"
            maxlength="2000"
            class="max-h-40 min-h-10 flex-1 resize-none bg-transparent px-2.5 py-2 text-[15px] leading-relaxed outline-none placeholder:text-ink-3 focus-visible:ring-0"
            placeholder="Frage stellen …"
            aria-label="Frage an den Hilfs-Assistenten"
            autofocus
            @keydown.enter.exact.prevent="send()"
          />
          <button class="btn btn-ai shrink-0" :disabled="busy || !question.trim()" title="Senden (Enter)"><PhSparkle :size="15" weight="fill" class="ai-icon" /> Fragen</button>
        </div>
        <p class="mt-2 text-center text-[12.5px] text-ink-3">
          Antworten kommen von einer KI{{ via ? ` (${via})` : '' }} und stützen sich auf die Dokumentation. Der Hilfs-Assistent sieht keine Inhalte und ändert nichts.
        </p>
      </form>
      <span ref="end" />
    </template>
  </ViewFrame>
</template>
