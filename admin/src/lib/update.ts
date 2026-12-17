import { ref, watch, type Ref } from 'vue';
import { http } from './api';
import { t } from './i18n';
import { can, session } from './session';

/**
 * Update-Assistent: Typen der Update-API, der Hinweis „neue Version da“ für Seitenleiste und Übersicht und die
 * Aufbereitung von Meldungen und Release-Notizen für die Oberfläche.
 */

export type UpdateStep = 'check' | 'download' | 'prepare' | 'trial' | 'backup' | 'handover';
export type Blocker = 'docker' | 'git' | 'no-launcher' | 'readonly' | 'check-disabled';
export interface ReleaseInfo {
  version: string;
  tag: string;
  name: string;
  /** Markdown, so wie auf GitHub geschrieben */
  notes: string;
  breaking: boolean;
  publishedAt: string;
  prerelease: boolean;
}
export interface UpdateError {
  code: string;
  message: string;
  template?: string;
  args?: string[];
}
export interface UpdateStatus {
  installed: string;
  latest: ReleaseInfo | null;
  newer: ReleaseInfo[];
  checkedAt: string | null;
  blockers: Blocker[];
  changedFiles: string[];
  /** Liegt `.elysium/manifest.json`? Ohne lassen sich geänderte Programmdateien beim ersten Update nicht erkennen */
  hasManifest: boolean;
  /** Wo die bisherigen Programmdateien nach dem Update liegen (nur bis zum nächsten Update) */
  keptDir: string;
  progress: { version: string; step: UpdateStep; startedAt: string; error: UpdateError | null } | null;
  lastResult: { ok: boolean; version: string; message: string; at: string } | null;
  previous: string | null;
  /** Zurück zur vorherigen Version: Sicherung, die dabei zurückgespielt wird (null: keine nötig; false: fehlt) */
  rollbackBackup: string | null | false;
  /** Läuft noch der Wächter von vor 0.9? Dann einmal den Dienst neu starten (ein Update mit einem Klick geht trotzdem) */
  launcherOutdated?: boolean;
}

// ---------------------------------------------------------------- Hinweis für Seitenleiste und Übersicht

const SIX_HOURS = 6 * 60 * 60_000;
const available = ref(false);
const version = ref<string | null>(null);
/** Für wen zuletzt gefragt wurde – nach einer Anmeldung als jemand anderes neu fragen */
let askedFor: number | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

async function refresh(): Promise<void> {
  const user = session.user;
  if (!user || !can('settings.manage')) {
    available.value = false;
    version.value = null;
    return;
  }
  askedFor = user.id;
  const res = await http.get<{ available: boolean; version: string | null }>('/api/admin/update/badge').catch(() => null);
  if (!res || session.user?.id !== user.id) return;
  available.value = res.available;
  version.value = res.available ? res.version : null;
}

// Nach jedem Anmelden neu fragen; nach dem Abmelden ist nichts mehr da
watch(
  () => session.user?.id ?? null,
  (id) => {
    if (id === null) {
      askedFor = null;
      available.value = false;
      version.value = null;
    } else if (askedFor !== id) void refresh();
  },
);

/**
 * Gibt es eine neuere Version? Einmal geteilt für Seitenleiste und Übersicht: gefragt wird nach dem Anmelden und
 * danach alle 6 Stunden (nur wer Einstellungen verwalten darf, bekommt je „ja“).
 */
export function useUpdateBadge(): { available: Ref<boolean>; version: Ref<string | null>; refresh(): Promise<void> } {
  if (session.user && askedFor !== session.user.id) void refresh();
  timer ??= setInterval(() => void refresh(), SIX_HOURS);
  return { available, version, refresh };
}

// ---------------------------------------------------------------- Warten auf das Ergebnis

/** Angestoßenes Update bzw. Rückkehr, bis das Ergebnis da ist */
export interface UpdateWait {
  mode: 'update' | 'rollback';
  /** Zielversion: die neue Version bzw. bei der Rückkehr die vorherige */
  version: string;
  /** Zeitpunkt des letzten Ergebnisses vor dem Start – ein neues Ergebnis hat einen anderen */
  before: string | null;
  since: number;
}
export type WaitResolution =
  /** Weiter warten (läuft noch, Neustart, oder das Ergebnis kann noch kommen) */
  | { kind: 'wait' }
  /** Vor dem Neustart abgebrochen – der Grund steht im Fortschritt */
  | { kind: 'failed' }
  /** Ergebnis da (vom Wächter – oder erkennbar an der laufenden Version) */
  | { kind: 'done'; ok: boolean; message: string }
  /** Der Server läuft wieder, aber ein Ergebnis gibt es nicht (etwa nach einer unterbrochenen Rückkehr) */
  | { kind: 'unknown' };
/** So lange darf das Ergebnis auf sich warten lassen, nachdem der Server wieder antwortet */
export const RESULT_GRACE_MS = 45_000;

/**
 * Was bedeutet dieser Stand für das angestoßene Update? `backSince`: seit wann der Server wieder antwortet, ohne dass
 * ein Update läuft (null: läuft noch oder antwortet nicht). Nach einem Update antwortet die neue Version schon
 * während der Bewährungszeit des Wächters (rund 20 s); erst danach schreibt er sein Ergebnis. Die Schonfrist ist
 * deshalb länger. Bleibt das Ergebnis trotzdem aus, entscheidet die laufende Version: Ist es die Zielversion, hat
 * es geklappt; sonst ist das Ergebnis unbekannt.
 */
export function resolveWait(wait: UpdateWait, status: UpdateStatus, backSince: number | null, now: number): WaitResolution {
  const p = status.progress;
  if (p?.error && p.version === wait.version) return { kind: 'failed' };
  const result = status.lastResult;
  if (result && result.at !== wait.before && result.version === wait.version) return { kind: 'done', ok: result.ok, message: result.message };
  if ((p && !p.error) || backSince === null || now - backSince < RESULT_GRACE_MS) return { kind: 'wait' };
  return status.installed === wait.version ? { kind: 'done', ok: true, message: '' } : { kind: 'unknown' };
}

// ---------------------------------------------------------------- Meldungen

/** Fehler eines abgebrochenen Updates in der Sprache der Oberfläche (Vorlage + Werte, sonst der fertige Text) */
export function errorText(error: UpdateError): string {
  return error.template ? t(error.template, error.args ?? []) : t(error.message);
}

/**
 * Meldungen des Wächters (server/launcher.mjs) nach einem Rückfall: fertige deutsche Sätze, teils aneinandergehängt
 * und mit eingesetzten Werten – deshalb hier Satz für Satz erkannt und übersetzt.
 */
const LAUNCHER_TEXTS: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^Die neue Version hat sich beim Start sofort wieder beendet\.$/, () => 'Die neue Version hat sich beim Start sofort wieder beendet.'],
  [/^Die neue Version hat sich kurz nach dem Start wieder beendet\.$/, () => 'Die neue Version hat sich kurz nach dem Start wieder beendet.'],
  [/^Die neue Version hat nach (\d+) Sekunden noch nicht geantwortet\.$/, (m) => `Die neue Version hat nach ${m[1]} Sekunden noch nicht geantwortet.`],
  [/^Die Dateien der neuen Version ließen sich nicht einsetzen\.$/, () => 'Die Dateien der neuen Version ließen sich nicht einsetzen.'],
  [/^Die vorherige Version ließ sich nicht vollständig wiederherstellen\.$/, () => 'Die vorherige Version ließ sich nicht vollständig wiederherstellen.'],
  [/^Die vorherige Version ist nicht mehr vorhanden\.$/, () => 'Die vorherige Version ist nicht mehr vorhanden.'],
  [/^Die vorherige Version startet nicht\.$/, () => 'Die vorherige Version startet nicht.'],
  [/^Die Angaben zum Update waren unvollständig\.$/, () => 'Die Angaben zum Update waren unvollständig.'],
  [/^Das Update wurde unterbrochen\.$/, () => 'Das Update wurde unterbrochen.'],
  [/^Es wurde nichts verändert\.$/, () => 'Es wurde nichts verändert.'],
  [/^Das Zurückspielen der Sicherung hat zu lange gedauert und wurde abgebrochen\.$/, () => 'Das Zurückspielen der Sicherung hat zu lange gedauert und wurde abgebrochen.'],
  [/^Die Inhalte ließen sich nicht auf den Stand vor dem Update zurücksetzen\.$/, () => 'Die Inhalte ließen sich nicht auf den Stand vor dem Update zurücksetzen.'],
  [/^Bitte die Sicherung von Hand zurückspielen: (.+)$/, (m) => `Bitte die Sicherung von Hand zurückspielen: ${m[1]}`],
  [/^Die Sicherung „(.+)“ muss von Hand zurückgespielt werden: (.+)$/, (m) => `Die Sicherung „${m[1]}“ muss von Hand zurückgespielt werden: ${m[2]}`],
  [
    /^Deine eigene Extension „(.+)“ hat denselben Ordnernamen wie eine Extension der neuen Version\.$/,
    (m) => `Deine eigene Extension „${m[1]}“ hat denselben Ordnernamen wie eine Extension der neuen Version.`,
  ],
  [
    /^Bitte gib deiner Extension einen anderen Namen \(Ordner und Name in der Extension\) und versuche es dann noch einmal\.$/,
    () => 'Bitte gib deiner Extension einen anderen Namen (Ordner und Name in der Extension) und versuche es dann noch einmal.',
  ],
];

/** Begründung aus `lastResult.message` in der Sprache der Oberfläche */
export function resultText(message: string): string {
  return message
    .split(/(?<=\.)\s+(?=[A-ZÄÖÜ])/)
    .map((sentence) => {
      for (const [pattern, text] of LAUNCHER_TEXTS) {
        const m = sentence.match(pattern);
        if (m) return text(m);
      }
      return t(sentence);
    })
    .join(' ');
}

// ---------------------------------------------------------------- Release-Notizen

/**
 * Release-Notizen (Markdown von GitHub) als einfache Bausteine: Überschriften, Absätze, Listen und Code. Gezeigt
 * werden sie als Text-Knoten – nie als eingesetztes HTML. Abschnitte unter „Breaking changes“ sind markiert.
 */
export type NoteBlock =
  | { kind: 'heading'; text: string; breaking: boolean }
  | { kind: 'p'; text: string; breaking: boolean }
  | { kind: 'list'; ordered: boolean; items: string[]; breaking: boolean }
  | { kind: 'code'; text: string; breaking: boolean };

export function parseNotes(markdown: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  // Kommentare (<!-- … -->) sind Notizen für die Schreibenden, nicht für die Lesenden
  const lines = markdown.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  let breaking = false;
  /** Ebene der Überschrift „Breaking changes“ – eine gleich hohe oder höhere beendet den Abschnitt */
  let breakingLevel = 0;
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (para.length) blocks.push({ kind: 'p', text: para.join(' '), breaking });
    if (list) blocks.push({ kind: 'list', ordered: list.ordered, items: list.items, breaking });
    para = [];
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!)) code.push(lines[i]!);
      blocks.push({ kind: 'code', text: code.join('\n'), breaking });
      continue;
    }
    const heading = line.match(/^\s*(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      flush();
      const level = heading[1]!.length;
      if (breaking && level <= breakingLevel) breaking = false;
      if (/^breaking changes$/i.test(heading[2]!)) {
        breaking = true;
        breakingLevel = level;
      }
      blocks.push({ kind: 'heading', text: heading[2]!, breaking });
      continue;
    }
    const item = line.match(/^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/);
    if (item) {
      const ordered = !item[1];
      if (para.length || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push(item[3]!);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    // Eingerückte Fortsetzung eines Listenpunkts
    if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (list) flush();
    para.push(line.trim());
  }
  flush();
  return blocks;
}

/** Text im Fließtext: `Code`, **fett**, *kursiv*, [Link](https://…) – alles andere bleibt, wie es ist */
export type NoteSpan = { kind: 'text' | 'code' | 'strong' | 'em'; text: string } | { kind: 'link'; text: string; href: string };

export function parseInline(text: string): NoteSpan[] {
  const out: NoteSpan[] = [];
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|\[([^\]]+)\]\(([^)\s]+)\)|(\*[^*\s][^*]*\*|(?<!\w)_[^_\s][^_]*_(?!\w))/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
    if (m[1]) out.push({ kind: 'code', text: m[1].slice(1, -1) });
    else if (m[2]) out.push({ kind: 'strong', text: m[2].slice(2, -2) });
    else if (m[5]) out.push({ kind: 'em', text: m[5].slice(1, -1) });
    else if (/^https?:\/\//i.test(m[4]!)) out.push({ kind: 'link', text: m[3]!, href: m[4]! });
    else out.push({ kind: 'text', text: m[3]! });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}
