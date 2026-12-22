<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, type FunctionalComponent } from 'vue';
import { useRoute } from 'vue-router';
import { PhArrowCounterClockwise, PhCheck, PhCheckCircle, PhCircle, PhInfo, PhWarning, PhWarningCircle } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import SectionTabs from '../components/SectionTabs.vue';
import PageHeader from '../components/PageHeader.vue';
import { SECTIONS } from '../lib/sections';
import { can } from '../lib/session';
import { errorMessage, http } from '../lib/api';
import { confirmDialog, formatDate, relativeTime, storage, toast } from '../lib/ui';
import { errorText, parseInline, parseNotes, resolveWait, resultText, useUpdateBadge, type Blocker, type NoteBlock, type ReleaseInfo, type UpdateStatus, type UpdateStep, type UpdateWait } from '../lib/update';

/**
 * Einstellungen → Update: installierte Version, neue Version mit ihren Hinweisen, Update mit einem Klick und der
 * Weg zurück zur vorherigen Version. Beim Öffnen wird nach neuen Versionen gesucht (höchstens alle paar Minuten).
 * Während eines Updates wird alle 1,5 s nachgefragt – auch über den Neustart hinweg, bis das Ergebnis da ist.
 */
const route = useRoute();
const badge = useUpdateBadge();
const status = ref<UpdateStatus | null>(null);
const loadError = ref('');
const checking = ref(false);
const checkFailed = ref(false);
const accepted = ref(false);
const starting = ref(false);
/** Die Datenbank zurückspielen (bei der Rückkehr zur vorherigen Version) dürfen nur Administratoren */
const admin = computed(() => can('*'));

/** Angestoßenes Update bzw. Rückkehr, bis das Ergebnis da ist – gemerkt, damit Neuladen während des Neustarts nichts verliert */
type Waiting = UpdateWait;
/** Ältere gemerkte Wartezustände gelten nicht mehr (der Browser war zu) */
const RESTORE_LIMIT = 60 * 60_000;
const waitStore = storage<Waiting | null>('update-waiting', null);
const stored = waitStore.get();
const waiting = ref<Waiting | null>(stored && Date.now() - stored.since < RESTORE_LIMIT ? stored : null);
function setWaiting(next: Waiting | null) {
  waiting.value = next;
  waitStore.set(next);
}
/** Server antwortet gerade nicht (Neustart) */
const unreachable = ref(false);
/** Seit wann der Server wieder antwortet, ohne dass ein Update läuft (für die Schonfrist bis zum Ergebnis) */
let backSince: number | null = null;
/** Seit wann „Elysium CMS startet neu …“ zu sehen ist */
let restartSince: number | null = null;
/** Der Neustart dauert ungewöhnlich lange */
const slow = ref(false);
/** `done`: Ergebnis da; `unknown`: Elysium CMS läuft wieder, aber ein Ergebnis gibt es nicht */
const outcome = ref<{ kind: 'done' | 'unknown'; ok: boolean; mode: Waiting['mode']; version: string; installed: string; message: string } | null>(null);

const progress = computed(() => status.value?.progress ?? null);
const active = computed(() => !!progress.value && !progress.value.error);
const latest = computed(() => status.value?.latest ?? null);
const blockers = computed(() => status.value?.blockers ?? []);
const checkDisabled = computed(() => blockers.value.includes('check-disabled'));
/** Gründe gegen die Rückkehr mit einem Klick (für sie wird nichts heruntergeladen – das Nachsehen darf abgeschaltet sein) */
const rollbackBlockers = computed(() => blockers.value.filter((b) => b !== 'check-disabled'));
/** Größere Änderungen in der neuen oder einer übersprungenen Version */
const breaking = computed(() => (status.value?.newer ?? []).some((r) => r.breaking));
const failed = computed(() => (progress.value?.error ? errorText(progress.value.error) : ''));

// ---------------------------------------------------------------- Laden und Nachfragen

let timer: ReturnType<typeof setTimeout> | undefined;
let alive = true;
let seq = 0;
function schedule() {
  clearTimeout(timer);
  if (alive && (waiting.value || active.value)) timer = setTimeout(() => void load(), 1500);
}

async function load() {
  const mine = ++seq;
  try {
    const next = await http.get<UpdateStatus>('/api/admin/update');
    if (mine !== seq) return;
    status.value = next;
    unreachable.value = false;
    loadError.value = '';
    follow(next);
  } catch (err) {
    if (mine !== seq) return;
    // Während des Neustarts antwortet niemand – das gehört dazu
    if (waiting.value) {
      unreachable.value = true;
      backSince = null;
    } else if (!status.value) loadError.value = errorMessage(err);
  } finally {
    if (mine === seq) {
      const now = Date.now();
      restartSince = restarting.value ? (restartSince ?? now) : null;
      slow.value = restartSince !== null && now - restartSince > 3 * 60_000;
      schedule();
    }
  }
}

/** Ein laufendes Update begleiten (auch eins, das jemand anderes angestoßen hat) und sein Ergebnis erkennen */
function follow(next: UpdateStatus) {
  const p = next.progress;
  const running = !!p && !p.error;
  if (running && !waiting.value) {
    setWaiting({ mode: p.version === next.previous ? 'rollback' : 'update', version: p.version, before: next.lastResult?.at ?? null, since: Date.now() });
  }
  const w = waiting.value;
  if (!w) return;
  const now = Date.now();
  backSince = running ? null : (backSince ?? now);
  const r = resolveWait(w, next, backSince, now);
  if (r.kind === 'wait') return;
  // `failed`: abgebrochen, bevor neu gestartet wurde – der Grund steht im Fortschritt
  if (r.kind !== 'failed') {
    const done = r.kind === 'done';
    outcome.value = { kind: r.kind, ok: done && r.ok, mode: w.mode, version: w.version, installed: next.installed, message: done ? r.message : '' };
  }
  setWaiting(null);
  backSince = null;
  accepted.value = false;
  void badge.refresh();
}

/** Beim Öffnen nachsehen – aber nicht öfter als so (ohne Token erlaubt GitHub 60 Anfragen je Stunde) */
const CHECK_ON_OPEN_AFTER = 5 * 60_000;

onMounted(async () => {
  await load();
  const s = status.value;
  const stale = !s?.checkedAt || Date.now() - Date.parse(s.checkedAt) > CHECK_ON_OPEN_AFTER;
  if (s && stale && !checkDisabled.value && !waiting.value && !active.value) void check(true);
  if (route.hash === '#neu') {
    await nextTick();
    document.getElementById('neu')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});
onBeforeUnmount(() => {
  alive = false;
  clearTimeout(timer);
});

// ---------------------------------------------------------------- Aktionen

/** `quiet`: von selbst beim Öffnen – klappt es nicht, bleibt der letzte Stand ohne Warnung stehen */
async function check(quiet = false) {
  const before = status.value?.checkedAt ?? null;
  checking.value = true;
  checkFailed.value = false;
  try {
    const next = await http.post<UpdateStatus>('/api/admin/update/check');
    status.value = next;
    follow(next);
    // Klappt das Nachsehen nicht, meldet der Server keinen Fehler – nur der Zeitpunkt bleibt stehen
    const failed = next.checkedAt === before;
    checkFailed.value = failed && !quiet;
    if (!failed) void badge.refresh();
  } catch {
    checkFailed.value = !quiet;
  } finally {
    checking.value = false;
  }
}

async function startUpdate() {
  const current = status.value;
  const target = latest.value;
  if (!current || !target) return;
  const ok = await confirmDialog({
    title: `Auf Version ${target.version} aktualisieren?`,
    message: 'Vorher wird automatisch eine Sicherung angelegt. Zum Schluss startet Elysium CMS neu und ist dabei etwa eine Minute nicht erreichbar.',
    confirmLabel: 'Jetzt aktualisieren',
  });
  if (!ok) return;
  starting.value = true;
  outcome.value = null;
  try {
    const res = await http.post<{ progress: UpdateStatus['progress'] }>('/api/admin/update/start', { version: target.version, acceptBreaking: breaking.value && accepted.value });
    status.value = { ...current, progress: res.progress };
    setWaiting({ mode: 'update', version: target.version, before: current.lastResult?.at ?? null, since: Date.now() });
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    starting.value = false;
    await load();
  }
}

async function rollback() {
  const current = status.value;
  const target = current?.previous;
  if (!current || !target) return;
  const withBackup = typeof current.rollbackBackup === 'string';
  const ok = await confirmDialog({
    title: `Zurück zu Version ${target}?`,
    message: withBackup
      ? 'Das Update hat die Datenbank umgebaut. Deshalb wird auch die Sicherung von vor dem Update zurückgespielt – was seitdem geändert wurde, geht verloren. Elysium CMS startet dabei neu und ist etwa eine Minute nicht erreichbar.'
      : 'Die Programmdateien der vorherigen Version kommen zurück, deine Inhalte bleiben, wie sie sind. Elysium CMS startet dabei neu und ist etwa eine Minute nicht erreichbar.',
    confirmLabel: `Zurück zu ${target}`,
    danger: withBackup,
  });
  if (!ok) return;
  starting.value = true;
  outcome.value = null;
  try {
    // Bestätigung für den Server: genau die Version und Sicherung, die hier zu sehen waren
    const res = await http.post<{ progress: UpdateStatus['progress'] }>('/api/admin/update/rollback', {
      version: target,
      backup: withBackup ? current.rollbackBackup : null,
    });
    status.value = { ...current, progress: res.progress };
    setWaiting({ mode: 'rollback', version: target, before: current.lastResult?.at ?? null, since: Date.now() });
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    starting.value = false;
    await load();
  }
}

/** Nach dem Update gehört auch die Oberfläche zur neuen Version */
const reload = () => location.reload();

// ---------------------------------------------------------------- Fortschritt

const STEPS: { step: UpdateStep; label: string; text: string }[] = [
  { step: 'check', label: 'Prüfen', text: 'Prüft, ob auf dem Server genug Platz frei ist …' },
  { step: 'download', label: 'Herunterladen', text: 'Lädt die neue Version herunter und prüft, ob sie vollständig ist …' },
  { step: 'prepare', label: 'Vorbereiten', text: 'Richtet die neue Version neben der laufenden ein. Das kann ein paar Minuten dauern …' },
  { step: 'trial', label: 'Probelauf', text: 'Startet die neue Version zur Probe – mit einer Kopie deiner Inhalte …' },
  { step: 'backup', label: 'Sicherung', text: 'Legt eine Sicherung an. Speichern ist jetzt für einige Sekunden gesperrt …' },
  { step: 'handover', label: 'Neustart', text: 'Elysium CMS startet neu …' },
];
/** Neustart: Der Server ist weg oder schon wieder da, aber das Ergebnis fehlt noch */
const restarting = computed(() => !!waiting.value && (unreachable.value || !active.value || progress.value?.step === 'handover'));
const stepIndex = computed(() => (restarting.value ? STEPS.length - 1 : Math.max(0, STEPS.findIndex((s) => s.step === progress.value?.step))));

// ---------------------------------------------------------------- Gründe gegen ein Update mit einem Klick

const BLOCKER_TEXTS: Record<Blocker, string> = {
  docker: 'Elysium CMS läuft in einem Docker-Container. Hol dir die neue Version mit `docker compose pull` und starte mit `docker compose up -d` neu – Inhalte, Uploads und Sicherungen bleiben im Volume erhalten.',
  git: 'Dieser Ordner wird mit Git verwaltet. Aktualisiere stattdessen mit `git pull` und danach `npm install`.',
  'no-launcher': 'Elysium CMS wurde nicht mit `npm start` gestartet. Starte es mit `npm start`, dann geht das Update hier mit einem Klick. Oder im Terminal: Server beenden, `npm run cli -- update` ausführen und wieder mit `npm start` starten.',
  readonly: 'Elysium CMS darf seine Programmdateien nicht ändern. Lass die Schreibrechte für den Projektordner prüfen.',
  'check-disabled': 'Die Suche nach Updates ist auf diesem Server abgeschaltet (`ELYSIUM_UPDATE_CHECK=false`).',
};
/** Nach dem Update von 0.8 läuft noch der alte Wächter – bis der Dienst einmal neu gestartet wird */
const OLD_LAUNCHER = 'Bitte starte Elysium CMS bei Gelegenheit einmal ganz neu – also den Dienst auf dem Server, zum Beispiel mit `systemctl restart elysium`. Seit dem letzten Update läuft dort noch das alte Startprogramm. Updates mit einem Klick gehen auch so.';
const SYSTEMD = `# /etc/systemd/system/elysium.service
[Service]
WorkingDirectory=/srv/elysium
ExecStart=/usr/bin/npm start
Restart=on-failure`;

// ---------------------------------------------------------------- Hinweise zur Version

/** Hinweise einer Version, in Abschnitte geteilt: was unter „Breaking changes“ steht, wird hervorgehoben */
function segments(release: ReleaseInfo): { breaking: boolean; blocks: NoteBlock[] }[] {
  const out: { breaking: boolean; blocks: NoteBlock[] }[] = [];
  for (const block of parseNotes(release.notes)) {
    const last = out.at(-1);
    if (last && last.breaking === block.breaking) last.blocks.push(block);
    else out.push({ breaking: block.breaking, blocks: [block] });
  }
  return out;
}
const MAX_FILES = 10;

/** `Code`, **fett** und Links im Text – als einzelne Knoten, nie als eingesetztes HTML */
const Inline: FunctionalComponent<{ text: string }> = (props) =>
  parseInline(props.text).map((span) =>
    span.kind === 'code'
      ? h('code', { class: 'rounded-[5px] bg-sunk px-1.5 py-0.5 font-mono text-[0.9em] text-ink' }, span.text)
      : span.kind === 'strong'
        ? h('strong', { class: 'font-semibold text-ink' }, span.text)
        : span.kind === 'em'
          ? h('em', span.text)
          : span.kind === 'link'
            ? h('a', { href: span.href, target: '_blank', rel: 'noopener noreferrer nofollow' }, span.text)
            : span.text,
  );
Inline.props = ['text'];

/** Bausteine der Hinweise */
const Notes: FunctionalComponent<{ blocks: NoteBlock[] }> = (props) =>
  props.blocks.map((b) => {
    if (b.kind === 'heading') return h('p', { class: 'mt-4 text-[15px] font-semibold text-ink first:mt-0' }, [h(Inline, { text: b.text })]);
    if (b.kind === 'code') return h('code', { class: 'code mt-2' }, b.text);
    if (b.kind === 'list') {
      return h(
        b.ordered ? 'ol' : 'ul',
        { class: ['mt-2 flex flex-col gap-1.5 pl-5 first:mt-0', b.ordered ? 'list-decimal' : 'list-disc marker:text-ink-3'] },
        b.items.map((item) => h('li', { class: 'pl-0.5' }, [h(Inline, { text: item })])),
      );
    }
    return h('p', { class: 'mt-2 first:mt-0' }, [h(Inline, { text: b.text })]);
  });
Notes.props = ['blocks'];
</script>

<template>
  <ViewFrame width="narrow">
    <SectionTabs :tabs="SECTIONS.settings" />
    <PageHeader title="Update" description="Neue Versionen von Elysium CMS mit einem Klick einspielen – mit Sicherung vorher und dem Weg zurück." />

    <div v-if="!status && !loadError" class="h-64 animate-pulse rounded-md bg-sunk" />
    <p v-else-if="!status" class="rounded-[10px] bg-danger-soft px-4 py-3 text-[14px] text-danger">{{ loadError }}</p>

    <div v-else class="card divide-y divide-line">
      <!-- Installierte Version, Suche nach Updates -->
      <section class="flex flex-wrap items-start gap-x-6 gap-y-3 p-6">
        <div class="min-w-[min(100%,200px)] flex-1">
          <p class="text-[16px]">Installiert: <strong class="font-semibold tabular-nums">{{ status.installed }}</strong></p>
          <p class="mt-1 text-[14px] text-ink-3">
            {{ status.checkedAt ? `Zuletzt gesucht: ${relativeTime(status.checkedAt)}` : 'Noch nicht nach Updates gesucht' }}
          </p>
          <p v-if="status.checkedAt && !latest && !waiting && !outcome" class="mt-3 flex items-center gap-2 text-[14.5px] text-ink-2">
            <PhCheckCircle :size="18" weight="fill" class="shrink-0 text-published" /> Elysium CMS ist auf dem neuesten Stand.
          </p>
          <p v-if="checkFailed" class="mt-3 flex gap-2 rounded-sm bg-draft-soft px-3 py-2.5 text-[14px] text-ink-2">
            <PhWarning :size="17" class="mt-px shrink-0 text-draft" /> Die Suche nach Updates hat gerade nicht geklappt – versuche es später noch einmal.
          </p>
          <p v-if="checkDisabled && !latest" class="mt-3 text-[14px] text-ink-3"><Inline :text="BLOCKER_TEXTS['check-disabled']" /></p>
          <p v-if="status.launcherOutdated && !waiting && !active" class="mt-3 flex gap-2 text-[14px] text-ink-3">
            <PhInfo :size="17" class="mt-px shrink-0" /> <span><Inline :text="OLD_LAUNCHER" /></span>
          </p>
        </div>
        <button v-if="!checkDisabled" class="btn" :disabled="checking || active || !!waiting" @click="check()">
          <span v-if="checking" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
          Nach Updates suchen
        </button>
      </section>

      <!-- Ergebnis nach dem Neustart -->
      <section v-if="outcome" class="p-6">
        <div v-if="outcome.kind === 'unknown'" class="flex gap-3">
          <PhInfo :size="22" weight="fill" class="mt-px shrink-0 text-ink-3" />
          <div>
            <p class="text-[15.5px] font-medium">{{ `Elysium CMS läuft wieder mit Version ${outcome.installed}.` }}</p>
            <p class="mt-1 text-[14.5px] text-ink-2">
              {{ outcome.mode === 'update' ? 'Das Ergebnis des Updates liegt nicht vor – Einzelheiten stehen im Verlauf.' : 'Das Ergebnis der Rückkehr liegt nicht vor – Einzelheiten stehen im Verlauf.' }}
            </p>
            <button class="btn mt-4" @click="reload">Seite neu laden</button>
          </div>
        </div>
        <div v-else-if="outcome.ok" class="flex gap-3">
          <PhCheckCircle :size="22" weight="fill" class="mt-px shrink-0 text-published" />
          <div>
            <p class="text-[15.5px] font-medium">
              {{ outcome.mode === 'update' ? `Fertig: Elysium CMS läuft jetzt mit Version ${outcome.version}.` : `Elysium CMS läuft wieder mit Version ${outcome.version}.` }}
            </p>
            <p class="mt-1 text-[14.5px] text-ink-2">Lade die Seite neu, damit du auch die passende Oberfläche siehst.</p>
            <button class="btn btn-primary mt-4" @click="reload">Seite neu laden</button>
          </div>
        </div>
        <div v-else class="flex gap-3">
          <PhWarningCircle :size="22" weight="fill" class="mt-px shrink-0 text-danger" />
          <div class="min-w-0">
            <p class="text-[15.5px] font-medium">
              {{
                outcome.mode === 'update'
                  ? `Das Update auf ${outcome.version} hat nicht geklappt – Elysium CMS läuft wieder mit der vorherigen Version.`
                  : `Zurück zu Version ${outcome.version} hat nicht geklappt.`
              }}
            </p>
            <p v-if="outcome.message" class="mt-1 text-[14.5px] break-words text-ink-2">{{ `Grund: ${resultText(outcome.message)}` }}</p>
          </div>
        </div>
      </section>

      <!-- Während des Updates -->
      <section v-if="waiting || active" class="p-6" aria-live="polite">
        <template v-if="waiting?.mode !== 'rollback'">
          <p class="text-[15.5px] font-medium">{{ `Update auf Version ${waiting?.version ?? progress?.version}` }}</p>
          <ol class="mt-4 flex flex-wrap gap-x-5 gap-y-2">
            <li v-for="(s, i) in STEPS" :key="s.step" class="flex items-center gap-1.5 text-[14px]" :class="i <= stepIndex ? 'text-ink' : 'text-ink-3'">
              <PhCheck v-if="i < stepIndex" :size="15" weight="bold" class="text-published" />
              <span v-else-if="i === stepIndex" class="size-3.5 animate-spin rounded-full border-2 border-brand border-r-transparent" />
              <PhCircle v-else :size="15" />
              {{ s.label }}
            </li>
          </ol>
        </template>
        <p class="text-[14.5px] text-ink-2" :class="waiting?.mode !== 'rollback' && 'mt-4'">
          <template v-if="restarting">
            <span class="font-medium text-ink">Elysium CMS startet neu …</span>
            Gleich wieder da – diese Seite wartet und meldet sich, sobald es weitergeht.
          </template>
          <template v-else>{{ STEPS[stepIndex]?.text }}</template>
        </p>
        <p v-if="!restarting" class="mt-1 text-[14px] text-ink-3">Du kannst währenddessen weiterarbeiten. Nur kurz vor dem Neustart ist Speichern für einige Sekunden gesperrt.</p>
        <p v-if="slow" class="mt-3 flex gap-2 rounded-sm bg-draft-soft px-3 py-2.5 text-[14px] text-ink-2">
          <PhWarning :size="17" class="mt-px shrink-0 text-draft" />
          Das dauert länger als sonst. Wird Elysium CMS nicht wieder erreichbar, hilft ein Blick in die Meldungen des Servers (Terminal oder Protokoll).
        </p>
      </section>

      <!-- Neue Version -->
      <section v-else-if="latest" class="p-6">
        <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2 class="text-[17px]">{{ `Version ${latest.version} ist da` }}</h2>
          <span v-if="latest.prerelease" class="badge">Beta</span>
          <span class="flex-1" />
          <span v-if="latest.publishedAt" class="text-[13.5px] text-ink-3">{{ formatDate(latest.publishedAt) }}</span>
        </div>

        <p v-if="failed" class="mt-4 flex gap-2 rounded-sm bg-danger-soft px-3 py-2.5 text-[14px] text-danger">
          <PhWarningCircle :size="17" class="mt-px shrink-0" /> <span class="min-w-0 break-words">{{ `Das letzte Update hat nicht geklappt: ${failed}` }}</span>
        </p>

        <!-- Was ist neu: die neue Version, darunter die übersprungenen (zugeklappt, außer mit größeren Änderungen) -->
        <div id="neu" class="mt-4 scroll-mt-6 rounded-sm border border-line bg-surface-2 px-4 py-3.5 text-[14.5px] leading-relaxed text-ink-2">
          <p class="mb-2 text-[13px] font-medium text-ink-3">Was ist neu</p>
          <component
            :is="i === 0 ? 'div' : 'details'"
            v-for="(r, i) in status.newer"
            :key="r.version"
            :open="i > 0 ? r.breaking : undefined"
            :class="i > 0 && 'group mt-4 border-t border-line pt-3'"
          >
            <p v-if="i === 0 && status.newer.length > 1" class="mb-2 text-[15px] font-semibold text-ink">{{ `Version ${r.version}` }}</p>
            <summary v-else-if="i > 0" class="cursor-pointer text-[15px] font-semibold text-ink group-open:mb-2">{{ `Version ${r.version}` }}</summary>
            <template v-if="r.notes.trim()">
              <div v-for="(seg, k) in segments(r)" :key="k" :class="seg.breaking ? 'my-3 rounded-sm bg-draft-soft px-3.5 py-3' : 'mt-2 first:mt-0'">
                <Notes :blocks="seg.blocks" />
              </div>
            </template>
            <p v-else class="text-ink-3">Zu dieser Version gibt es keine Hinweise.</p>
          </component>
        </div>

        <template v-if="breaking">
          <p class="mt-4 flex gap-2 text-[14.5px] text-ink-2">
            <PhWarning :size="18" weight="fill" class="mt-0.5 shrink-0 text-draft" />
            Enthält Änderungen, die Anpassungen nötig machen können – zum Beispiel an eigenen Extensions oder an der Anbindung deiner Website. Lies vorher die markierten Hinweise unter „Breaking changes“.
          </p>
          <label v-if="!blockers.length" class="mt-3 ml-[26px] flex items-center gap-2.5 text-[14.5px]">
            <input v-model="accepted" type="checkbox" class="size-[15px] accent-brand" />
            Ich habe die Änderungen gelesen
          </label>
        </template>

        <div v-if="status.changedFiles.length" class="mt-4 flex gap-2 text-[14.5px] text-ink-2">
          <PhWarning :size="18" weight="fill" class="mt-0.5 shrink-0 text-draft" />
          <div class="min-w-0">
            <p>Diese Programmdateien wurden von Hand geändert. Das Update ersetzt sie durch die neue Fassung:</p>
            <ul class="mt-1.5 font-mono text-[13px] text-ink-2">
              <li v-for="f in status.changedFiles.slice(0, MAX_FILES)" :key="f" class="truncate" :title="f">{{ f }}</li>
            </ul>
            <p v-if="status.changedFiles.length > MAX_FILES" class="mt-1 text-[13.5px] text-ink-3">{{ `Und ${status.changedFiles.length - MAX_FILES} weitere` }}</p>
            <!-- Der Wächter leert previous/ bei jedem Tausch: aufbewahrt wird nur bis zum nächsten Update -->
            <p class="mt-1.5">
              {{ `Die bisherigen Fassungen liegen danach unter ${status.keptDir} – aber nur bis zum nächsten Update. Willst du sie behalten, kopiere sie vorher an einen anderen Ort.` }}
            </p>
          </div>
        </div>

        <p v-if="!status.hasManifest" class="mt-4 flex gap-2 text-[14px] text-ink-3">
          <PhInfo :size="17" class="mt-px shrink-0" />
          Diese Installation kennt ihre Programmdateien noch nicht genau – geänderte Dateien lassen sich beim ersten Update nicht erkennen.
        </p>

        <div v-if="blockers.length" class="mt-5 rounded-sm bg-sunk px-4 py-3.5 text-[14.5px] leading-relaxed text-ink-2">
          <p class="font-medium text-ink">Ein Update mit einem Klick ist auf diesem Server nicht möglich.</p>
          <template v-for="b in blockers" :key="b">
            <p class="mt-1.5"><Inline :text="BLOCKER_TEXTS[b]" /></p>
            <template v-if="b === 'no-launcher'">
              <p class="mt-3 text-[13px] font-medium text-ink-3">Beispiel für systemd</p>
              <code class="code mt-1.5">{{ SYSTEMD }}</code>
            </template>
          </template>
        </div>
        <button v-else class="btn btn-primary mt-5" :disabled="starting || (breaking && !accepted)" @click="startUpdate">Jetzt aktualisieren</button>
      </section>

      <!-- Abgebrochen, ohne dass es (noch) eine neue Version gibt -->
      <section v-else-if="failed" class="p-6">
        <p class="flex gap-2 rounded-sm bg-danger-soft px-3 py-2.5 text-[14px] text-danger">
          <PhWarningCircle :size="17" class="mt-px shrink-0" /> <span class="min-w-0 break-words">{{ `Das letzte Update hat nicht geklappt: ${failed}` }}</span>
        </p>
      </section>

      <!-- Zurück zur vorherigen Version -->
      <section v-if="status.previous && !waiting && !active" class="flex flex-wrap items-start gap-x-6 gap-y-3 p-6">
        <div class="min-w-[min(100%,200px)] flex-1">
          <h2 class="text-[16px]">Vorherige Version</h2>
          <p class="mt-1 text-[14.5px] text-ink-2">
            {{ `Passt mit der neuen Version etwas nicht? Version ${status.previous} ist noch aufbewahrt und lässt sich zurückholen.` }}
          </p>
          <p v-if="status.rollbackBackup === false" class="mt-2 text-[14px] text-ink-3">
            Die Sicherung von vor dem Update gibt es nicht mehr. Ohne sie lässt sich die vorherige Version nicht sicher zurückholen.
          </p>
          <p v-else-if="typeof status.rollbackBackup === 'string'" class="mt-2 text-[14px] text-ink-3">
            Dabei wird auch die Sicherung von vor dem Update zurückgespielt – was seitdem geändert wurde, geht verloren.
            <template v-if="!admin"> Deshalb können das nur Administratoren.</template>
          </p>
          <template v-if="rollbackBlockers.length && !latest">
            <p v-for="b in rollbackBlockers" :key="b" class="mt-2 text-[14px] text-ink-3"><Inline :text="BLOCKER_TEXTS[b]" /></p>
          </template>
        </div>
        <button v-if="!rollbackBlockers.length && status.rollbackBackup !== false && (admin || status.rollbackBackup === null)" class="btn" :disabled="starting" @click="rollback">
          <PhArrowCounterClockwise :size="16" /> {{ `Zurück zu ${status.previous}` }}
        </button>
      </section>
    </div>
  </ViewFrame>
</template>
