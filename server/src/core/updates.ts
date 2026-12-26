import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from '../config';
import { APP_VERSION, compareVersions, isPrerelease, parseTag } from '../lib/version';
import { changedCoreFiles, readManifest, type UpdateErrorCode } from './update-files';
import type { SettingsService } from './settings';

/**
 * Updates erkennen: fragt die Releases auf GitHub ab, merkt sich das Ergebnis in den Einstellungen und sagt, ob
 * eine neuere Version da ist – und was gegen ein Update mit einem Klick spricht.
 *
 * - Die Anfrage enthält keine Daten der Installation (keine Website-Adresse, keine Kennung, kein Token).
 * - Von selbst höchstens einmal am Tag (`check(false)`), auf Knopfdruck jederzeit (`check(true)`).
 * - `ELYSIUM_UPDATE_CHECK=false` schaltet jede Anfrage nach außen ab.
 * - Gezählt werden nur veröffentlichte Releases mit vollständigem Release-Paket (Archiv, Prüfsumme, Manifest).
 *   Pre-Releases zählen, solange die installierte Version selbst ein Pre-Release oder älter als 1.0 ist.
 */

export const RELEASES_URL = 'https://api.github.com/repos/Schneewittchelchen/elysium-cms/releases';
const CACHE_KEY = 'updates.cache';
/** Zeitpunkt des zuletzt protokollierten Update-Ergebnisses */
const REPORTED_KEY = 'updates.reported';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Release-Notizen werden gekürzt gespeichert – sie landen in den Einstellungen */
const MAX_NOTES = 50_000;
/** So lange gilt die Liste geänderter Kerndateien, bevor sie neu berechnet wird (sonst: neues Manifest, Prüfung) */
const CHANGED_FILES_TTL = 5 * 60_000;
/**
 * SHA-256 der `.gitignore`, wie sie in früheren Release-Paketen lag (0.5–0.6 und 0.7–0.8). Liegt genau so eine in
 * `previous/`, hat sie niemand geändert – dann bleibt die neue mitgelieferte.
 */
export const SHIPPED_GITIGNORE_HASHES: ReadonlySet<string> = new Set([
  '9e24bcf1510f2981b43aeee5419cdc47f40e423de4b8dcc308d2d178897a8162',
  '03e00762559d5da1a0c0f3fbcc386fcdc00a62c3aaa9355d1179bed797492922',
]);

export type ReleaseInfo = {
  version: string;
  tag: string;
  name: string;
  notes: string;
  breaking: boolean;
  publishedAt: string;
  prerelease: boolean;
  /**
   * `signature`: Adresse von `manifest.json.sig` (Ed25519) – null, wenn das Release keine hat (dann lehnt der
   * Update-Ablauf es ab). Fehlt das Feld (Angaben aus einer Prüfung vor 0.9), liegt sie neben dem Manifest.
   */
  assets: { tarball: string; sha256: string; manifest: string; signature?: string | null } | null;
};

/** Was gegen ein Update mit einem Klick spricht */
export type Blocker = 'docker' | 'git' | 'no-launcher' | 'readonly' | 'check-disabled';

export type UpdateStep = 'check' | 'download' | 'prepare' | 'trial' | 'backup' | 'handover';

/** Fortschritt eines laufenden Updates (gefüllt vom Update-Ablauf, siehe `update-runner.ts`) */
export type UpdateProgress = {
  version: string;
  step: UpdateStep;
  startedAt: string;
  /**
   * Abgebrochen: `message` ist der fertige deutsche Text. Enthält er eingesetzte Werte, stehen Vorlage (mit `{0}` …)
   * und Werte zusätzlich in `template`/`args` – damit übersetzt die Oberfläche die Meldung (Schlüssel = Vorlage).
   */
  error: { code: UpdateErrorCode; message: string; template?: string; args?: string[] } | null;
};

export type UpdateStatus = {
  installed: string;
  /** Neueste Version, die für diese Installation in Frage kommt und neuer ist als die installierte */
  latest: ReleaseInfo | null;
  /** Alle in Frage kommenden neueren Versionen, die neueste zuerst (für die Notizen übersprungener Versionen) */
  newer: ReleaseInfo[];
  checkedAt: string | null;
  blockers: Blocker[];
  /** Kerndateien, die seit der Installation verändert wurden (laut `.elysium/manifest.json`) */
  changedFiles: string[];
  /**
   * Liegt `.elysium/manifest.json`? Ohne (installiert vor dem Update-Assistenten, mit `--from-source` oder aus dem
   * Repo kopiert) lassen sich geänderte Programmdateien beim ersten Update nicht erkennen.
   */
  hasManifest: boolean;
  /** Wo die bisherigen Programmdateien nach einem Update liegen – nur bis zum nächsten Update (siehe `keptDirOf`) */
  keptDir: string;
  progress: UpdateProgress | null;
  lastResult: { ok: boolean; version: string; message: string; at: string } | null;
  previous: string | null;
  /**
   * Läuft noch der Wächter von vor 0.9 (siehe `AppConfig.launcherOutdated`)? Dann empfiehlt die Update-Seite, den
   * Dienst einmal neu zu starten. Ein Update mit einem Klick geht trotzdem.
   */
  launcherOutdated: boolean;
};

type Cache = { checkedAt: string; releases: ReleaseInfo[] };

/**
 * `data/updates/last-run.json`: schreibt der Update-Ablauf kurz vor der Übergabe an den Wächter – wer was angestoßen
 * hat, mit welcher Sicherung und welchem Stand der Datenbank (für Protokoll und „Zurück zur vorherigen Version“).
 */
export type LastRun = {
  mode: 'update' | 'rollback';
  version: string;
  previousVersion: string;
  backup: string | null;
  /** Höchste angewandte Migration beim Anlegen der Sicherung */
  schema: number;
  userId: number | null;
  at: string;
  /** Angaben zum Update auf die Version, die beim Anstoßen lief – bricht das neue ab, führt der Weg zurück weiter über sie */
  kept?: { version: string; backup: string | null; schema: number } | null;
};

export interface UpdateServiceDeps {
  settings: SettingsService;
  log: FastifyBaseLogger;
  config: AppConfig;
  /** Liefert die Releases wie die GitHub-API (für Tests austauschbar) */
  fetchReleases?: () => Promise<unknown[]>;
  /** Installierte Version (Standard: aus der package.json) */
  installed?: string;
  /** Eintrag ins Aktivitätsprotokoll (für das Ergebnis eines Updates nach dem Neustart) */
  audit?: (userId: number | null, action: string, summary: string) => void;
}

/**
 * Text unter einer Überschrift „Breaking changes“ (Groß/Klein egal, meist `### Breaking changes`) – alle solchen
 * Abschnitte, ohne Leerzeilen am Rand. Ein Abschnitt endet erst an einer gleich hohen oder höheren Überschrift:
 * Unterüberschriften (`#### API`) gehören dazu. Dieselben Regeln wie `parseNotes` in der Oberfläche (admin/src/lib/update.ts):
 * Kommentare (`<!-- … -->`) zählen nicht, `#` in Code-Blöcken ist keine Überschrift.
 */
export function breakingNotes(notes: string): string {
  const lines = notes.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const out: string[] = [];
  /** Ebene der Überschrift „Breaking changes“, in deren Abschnitt wir gerade sind (0: in keinem) */
  let level = 0;
  let fence: string | null = null;
  for (const line of lines) {
    if (fence) {
      if (line.trimStart().startsWith(fence)) fence = null;
      if (level) out.push(line);
      continue;
    }
    const opens = /^\s*(```|~~~)/.exec(line);
    if (opens) {
      fence = opens[1]!;
      if (level) out.push(line);
      continue;
    }
    const heading = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const depth = heading[1]!.length;
      if (level && depth <= level) level = 0;
      if (/^breaking changes$/i.test(heading[2]!)) {
        level = depth;
        continue;
      }
    }
    if (level) out.push(line);
  }
  while (out.length && !out[0]!.trim()) out.shift();
  while (out.length && !out.at(-1)!.trim()) out.pop();
  return out.join('\n');
}

/** Steht unter „Breaking changes“ (siehe `breakingNotes`) mindestens eine Zeile? */
export function hasBreakingChanges(notes: string): boolean {
  return breakingNotes(notes) !== '';
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

/** `data/updates/` – dieselbe Regel wie im Wächter (`updatesDir` in launcher.mjs): unter dem Datenordner */
export const updatesDirOf = (config: Pick<AppConfig, 'dataDir'>) => path.join(config.dataDir, 'updates');

/** Wo der Wächter die bisherigen Programmdateien ablegt (bis zum nächsten Update) – im Projekt relativ, sonst absolut */
export function keptDirOf(config: Pick<AppConfig, 'dataDir' | 'projectDir'>): string {
  const dir = path.join(updatesDirOf(config), 'previous');
  const rel = path.relative(config.projectDir, dir);
  return `${!rel || rel.startsWith('..') || path.isAbsolute(rel) ? dir : rel.split(path.sep).join('/')}/`;
}

export function readLastRun(config: Pick<AppConfig, 'dataDir'>): LastRun | null {
  const raw = readJson(path.join(updatesDirOf(config), 'last-run.json')) as Partial<LastRun> | null;
  if (!raw || (raw.mode !== 'update' && raw.mode !== 'rollback') || typeof raw.version !== 'string') return null;
  return {
    mode: raw.mode,
    version: raw.version,
    previousVersion: typeof raw.previousVersion === 'string' ? raw.previousVersion : '',
    backup: typeof raw.backup === 'string' && raw.backup ? raw.backup : null,
    schema: typeof raw.schema === 'number' ? raw.schema : 0,
    userId: typeof raw.userId === 'number' ? raw.userId : null,
    at: typeof raw.at === 'string' ? raw.at : '',
    kept: raw.kept && typeof raw.kept.version === 'string' ? { version: raw.kept.version, backup: typeof raw.kept.backup === 'string' && raw.kept.backup ? raw.kept.backup : null, schema: typeof raw.kept.schema === 'number' ? raw.kept.schema : 0 } : null,
  };
}

/** Ein Release-Objekt der GitHub-API → `ReleaseInfo`; Entwürfe, fremde Tags und Releases ohne Paket → null */
export function toReleaseInfo(raw: unknown): ReleaseInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.draft !== false) return null;
  const tag = text(r.tag_name);
  const version = parseTag(tag);
  if (!version) return null;
  const urls = new Map<string, string>();
  for (const a of Array.isArray(r.assets) ? r.assets : []) {
    const { name, browser_download_url: url } = (a ?? {}) as Record<string, unknown>;
    if (typeof name === 'string' && typeof url === 'string' && /^https:\/\//.test(url)) urls.set(name, url);
  }
  const tarball = urls.get(`elysium-cms-${version}.tar.gz`);
  const sha256 = urls.get(`elysium-cms-${version}.tar.gz.sha256`);
  const manifest = urls.get('manifest.json');
  if (!tarball || !sha256 || !manifest) return null;
  const signature = urls.get('manifest.json.sig') ?? null;
  const notes = text(r.body).slice(0, MAX_NOTES);
  return {
    version,
    tag,
    name: text(r.name).trim() || tag,
    notes,
    breaking: hasBreakingChanges(notes),
    publishedAt: text(r.published_at),
    prerelease: r.prerelease === true || isPrerelease(version),
    assets: { tarball, sha256, manifest, signature },
  };
}

/** Standard: GitHub-API, ohne Token, mit kurzem Zeitlimit und ohne Daten der Installation */
async function fetchFromGitHub(signal: AbortSignal): Promise<unknown[]> {
  const res = await fetch(RELEASES_URL, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'elysium-cms' },
    signal: AbortSignal.any([AbortSignal.timeout(8000), signal]),
  });
  if (!res.ok) throw new Error(`GitHub antwortet mit ${res.status}`);
  const data = (await res.json()) as unknown;
  if (!Array.isArray(data)) throw new Error('GitHub liefert keine Liste von Releases');
  return data;
}

function fromFeed(file: string): unknown[] {
  const data = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  if (!Array.isArray(data)) throw new Error(`${file} enthält keine Liste von Releases`);
  return data;
}

export class UpdateService {
  private readonly settings: SettingsService;
  private readonly log: FastifyBaseLogger;
  private readonly config: AppConfig;
  private readonly fetchReleases: () => Promise<unknown[]>;
  private readonly audit: (userId: number | null, action: string, summary: string) => void;
  private progressOf: () => UpdateProgress | null = () => null;
  readonly installed: string;
  private running: Promise<void> | null = null;
  private first: ReturnType<typeof setTimeout> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly abort = new AbortController();
  private closed = false;
  /** Gemerkte geänderte Kerndateien: Jede Berechnung liest und hasht alle Dateien des Manifests */
  private changed: { key: string; at: number; files: string[] } | null = null;
  private changing: Promise<string[]> | null = null;

  constructor(deps: UpdateServiceDeps) {
    this.settings = deps.settings;
    this.log = deps.log;
    this.config = deps.config;
    this.installed = deps.installed ?? APP_VERSION;
    this.audit = deps.audit ?? (() => {});
    // Eigene Liste nur ausdrücklich zum Testen/Entwickeln (siehe `AppConfig.updateTesting`)
    const feed = deps.config.updateTesting ? deps.config.updateFeed : null;
    this.fetchReleases = deps.fetchReleases ?? (feed ? async () => fromFeed(feed) : () => fetchFromGitHub(this.abort.signal));
  }

  private cache(): Cache | null {
    const c = this.settings.get<Cache | null>(CACHE_KEY, null);
    return c && typeof c.checkedAt === 'string' && Array.isArray(c.releases) ? c : null;
  }

  /**
   * Fragt nach neuen Releases. Ohne `force` nur, wenn die letzte Prüfung über einen Tag her ist. Wirft nie:
   * Fehler (kein Netz, GitHub antwortet nicht) landen im Log, der letzte Stand bleibt.
   */
  async check(force = false): Promise<void> {
    if (!this.config.updateCheck || this.closed) return;
    if (this.running) return this.running;
    const last = this.cache()?.checkedAt;
    if (!force && last && Date.now() - Date.parse(last) < DAY) return;
    this.changed = null; // geänderte Kerndateien bei der nächsten Statusabfrage frisch berechnen
    this.running = (async () => {
      try {
        const raw = await this.fetchReleases();
        const releases = raw.map(toReleaseInfo).filter((r): r is ReleaseInfo => r !== null);
        if (this.closed) return;
        this.settings.set(CACHE_KEY, { checkedAt: new Date().toISOString(), releases } satisfies Cache);
      } catch (err) {
        if (!this.closed) this.log.warn({ err }, 'Nach neuen Versionen sehen hat nicht geklappt');
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** Neuere Versionen, die für diese Installation in Frage kommen – die neueste zuerst */
  private newer(): ReleaseInfo[] {
    const installed = this.installed;
    const allowPre = isPrerelease(installed) || compareVersions(installed, '1.0.0') < 0;
    const seen = new Set<string>();
    return (this.cache()?.releases ?? [])
      .filter((r) => parseTag(r.version) !== null && (allowPre || !r.prerelease) && compareVersions(r.version, installed) > 0)
      .filter((r) => !seen.has(r.version) && !!seen.add(r.version))
      .sort((a, b) => compareVersions(b.version, a.version));
  }

  /** Eine in Frage kommende neuere Version (aus der letzten Prüfung) – oder null */
  release(version: string): ReleaseInfo | null {
    return this.newer().find((r) => r.version === version) ?? null;
  }

  /** Für Seitenleiste und Übersicht: gibt es eine neuere Version? (ohne Dateien zu lesen) */
  available(): { available: boolean; version: string | null } {
    const latest = this.newer()[0];
    return { available: !!latest, version: latest?.version ?? null };
  }

  blockers(): Blocker[] {
    const out: Blocker[] = [];
    const dir = this.config.projectDir;
    // Im Container wird das Image getauscht, nicht die Dateien – dort zählt nur dieser eine Grund
    // (Wächter, Schreibrechte usw. spielen dann keine Rolle und würden nur verwirren)
    if (process.env.ELYSIUM_DOCKER === '1' || fs.existsSync('/.dockerenv')) {
      out.push('docker');
      if (!this.config.updateCheck) out.push('check-disabled');
      return out;
    }
    // Nur der Quelltext von Elysium CMS aus Git wird mit „git pull“ aktualisiert. Ihn erkennt man am Installer, den kein
    // Release-Paket enthält. Eine Installation, die jemand selbst unter Git gestellt hat (etwa um eigene Extensions zu
    // versionieren), ist kein Klon – sie bekommt ihr Update wie jede andere.
    if (fs.existsSync(path.join(dir, '.git')) && fs.existsSync(path.join(dir, 'packages', 'create-elysium-cms', 'package.json'))) out.push('git');
    if (!this.config.launcher) out.push('no-launcher');
    try {
      fs.accessSync(dir, fs.constants.W_OK);
    } catch {
      out.push('readonly');
    }
    if (!this.config.updateCheck) out.push('check-disabled');
    return out;
  }

  /** Der Update-Ablauf meldet hier seinen Fortschritt an (siehe context.ts) */
  setProgressSource(fn: () => UpdateProgress | null): void {
    this.progressOf = fn;
  }

  /** Fortschritt des Update-Ablaufs (auch ein abgebrochener, mit Fehler) */
  private progress(): UpdateProgress | null {
    return this.progressOf();
  }

  /** Läuft gerade ein Update (ohne Fehler abgebrochene zählen nicht)? */
  private updating(): boolean {
    const p = this.progress();
    return !!p && !p.error;
  }

  /** Ergebnis des letzten Updates bzw. der letzten Rückkehr, vom Wächter in `data/updates/result.json` geschrieben */
  lastResult(): UpdateStatus['lastResult'] {
    const raw = readJson(path.join(updatesDirOf(this.config), 'result.json')) as Record<string, unknown> | null;
    if (!raw || typeof raw.ok !== 'boolean' || typeof raw.version !== 'string' || typeof raw.at !== 'string') return null;
    return { ok: raw.ok, version: raw.version, message: typeof raw.message === 'string' ? raw.message : '', at: raw.at };
  }

  /**
   * Eine eigene `.gitignore` gehört dem Nutzer – der Wächter ab 0.9 lässt sie stehen. Ältere Wächter (das Update von
   * 0.8 tauscht noch der alte) haben sie wie eine Programmdatei ersetzt und die bisherige nach `previous/` gelegt: Die
   * kommt hier einmal nach dem Update zurück, damit Regeln wie „secrets/“ oder „!admin/dist/“ nicht verloren gehen.
   * Nur, wenn sie wirklich geändert war: Die unveränderte mitgelieferte Fassung (laut Manifest der alten Installation
   * oder bekannter Prüfsumme) ersetzt die neue nicht. Die aufbewahrte Kopie wird dabei verbraucht – sonst käme sie
   * nach einer zurückgespielten Sicherung (die das „schon gemeldet“ vergisst) noch einmal und überschriebe neue Regeln.
   */
  private restoreOwnGitignore() {
    const previous = path.join(updatesDirOf(this.config), 'previous');
    const kept = path.join(previous, '.gitignore');
    const target = path.join(this.config.projectDir, '.gitignore');
    let own: Buffer;
    try {
      own = fs.readFileSync(kept);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.log.warn({ err }, 'Eigene .gitignore ließ sich nicht lesen');
      return;
    }
    try {
      const hash = crypto.createHash('sha256').update(own).digest('hex');
      const shipped = readManifest(path.join(previous, '.elysium', 'manifest.json'))?.files['.gitignore']?.toLowerCase();
      const untouched = hash === shipped || SHIPPED_GITIGNORE_HASHES.has(hash);
      const same = fs.existsSync(target) && fs.readFileSync(target).equals(own);
      if (!untouched && !same) {
        fs.writeFileSync(target, own);
        this.log.info('Update: eigene .gitignore wiederhergestellt');
      }
      fs.rmSync(kept, { force: true });
    } catch (err) {
      this.log.warn({ err }, 'Eigene .gitignore ließ sich nicht wiederherstellen');
    }
  }

  /** Aufbewahrte vorherige Version (`data/updates/previous/.version`) – dahin führt „Zurück zur vorherigen Version“ */
  previous(): string | null {
    try {
      const version = fs.readFileSync(path.join(updatesDirOf(this.config), 'previous', '.version'), 'utf8').trim();
      if (!version || !parseTag(version)) return null;
      // Bis 0.9 kannte Elysium CMS nur SQLite: Nach der Rückkehr stünden dort die Inhalte von vor dem Umzug
      if (this.config.database && compareVersions(version, '0.9.999') < 0) return null;
      return version;
    } catch {
      return null;
    }
  }

  /**
   * Schreibt das Ergebnis des letzten Updates (oder der Rückkehr) einmal ins Aktivitätsprotokoll – beim Start, bei
   * jeder Statusabfrage (mit genau dem Ergebnis, das sie zeigt) und regelmäßig von selbst (`start`): Der Wächter
   * schreibt `result.json` erst, wenn der neue Server schon läuft. Gemerkt wird der Zeitpunkt des Ergebnisses. Wirft nie.
   */
  report(latest?: UpdateStatus['lastResult']): void {
    try {
      const result = latest === undefined ? this.lastResult() : latest;
      if (!result || this.settings.get<string | null>(REPORTED_KEY, null) === result.at) return;
      this.settings.set(REPORTED_KEY, result.at);
      const run = readLastRun(this.config);
      const rollback = run?.mode === 'rollback' && run.version === result.version;
      const userId = run && run.version === result.version ? run.userId : null;
      const why = result.message ? `: ${result.message}` : '';
      const summary = rollback
        ? result.ok
          ? `Zurück zu Version ${result.version}`
          : `Zurück zu Version ${result.version} hat nicht geklappt${why}`
        : result.ok
          ? `Update auf Version ${result.version} abgeschlossen`
          : `Update auf Version ${result.version} hat nicht geklappt, die vorherige Version läuft wieder${why}`;
      this.audit(userId, rollback ? 'system.rollback' : result.ok ? 'system.update' : 'system.update.failed', summary);
      if (result.ok && !rollback) this.restoreOwnGitignore();
    } catch (err) {
      this.log.warn({ err }, 'Ergebnis des Updates ließ sich nicht protokollieren');
    }
  }

  /**
   * Kerndateien, die von `.elysium/manifest.json` abweichen. Teuer (liest und hasht alle Dateien), deshalb gemerkt:
   * neu berechnet erst bei geändertem Manifest, nach einer Prüfung oder nach ein paar Minuten – und nie, während ein
   * Update läuft (dann werden genau diese Dateien getauscht). Gleichzeitige Abfragen teilen sich eine Berechnung.
   * Wirft nie: Im Zweifel bleibt der letzte Stand.
   */
  private async changedFiles(): Promise<string[]> {
    // Während eines Updates nie neu berechnen – auch nicht, wenn das Manifest gerade erst auftaucht
    if (this.updating()) return this.changed?.files ?? [];
    const file = path.join(this.config.projectDir, '.elysium', 'manifest.json');
    let key: string | null;
    try {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      key = stat ? `${stat.mtimeMs}:${stat.size}` : null;
    } catch {
      return this.changed?.files ?? [];
    }
    if (!key) return [];
    if (this.changed?.key === key && Date.now() - this.changed.at < CHANGED_FILES_TTL) return this.changed.files;
    if (this.changing) return this.changing;
    this.changing = (async () => {
      try {
        const manifest = readManifest(file);
        const files = manifest ? await changedCoreFiles(this.config.projectDir, manifest) : [];
        this.changed = { key, at: Date.now(), files };
        return files;
      } catch (err) {
        this.log.warn({ err }, 'Geänderte Programmdateien ließen sich nicht ermitteln');
        return this.changed?.files ?? [];
      } finally {
        this.changing = null;
      }
    })();
    return this.changing;
  }

  async status(): Promise<UpdateStatus> {
    // Einmal lesen: Was die Abfrage als Ergebnis zeigt, kommt auch ins Protokoll (der Wächter kann es jederzeit schreiben)
    const lastResult = this.lastResult();
    this.report(lastResult);
    const newer = this.newer();
    return {
      installed: this.installed,
      latest: newer[0] ?? null,
      newer,
      checkedAt: this.cache()?.checkedAt ?? null,
      blockers: this.blockers(),
      changedFiles: await this.changedFiles(),
      hasManifest: fs.existsSync(path.join(this.config.projectDir, '.elysium', 'manifest.json')),
      keptDir: keptDirOf(this.config),
      progress: this.progress(),
      lastResult,
      previous: this.previous(),
      launcherOutdated: this.config.launcher && this.config.launcherOutdated,
    };
  }

  /**
   * Wie die Sicherungen: erste Prüfung nach 2 Minuten, dann stündlich nachsehen (geprüft wird höchstens täglich).
   * Dabei auch das Ergebnis eines Updates protokollieren, falls bis dahin niemand den Stand abgefragt hat.
   */
  start(): void {
    if (!this.config.updateCheck || this.closed || this.timer) return;
    const tick = () => {
      // Ein Fehler im Zeitgeber (Datenbank gerade weg) beendete sonst den ganzen Server
      try {
        this.report();
        this.check(false).catch((err) => this.log.error({ err }, 'Prüfung auf Updates fehlgeschlagen'));
      } catch (err) {
        this.log.error({ err }, 'Prüfung auf Updates fehlgeschlagen');
      }
    };
    this.first = setTimeout(tick, 2 * 60_000);
    this.first.unref();
    this.timer = setInterval(tick, HOUR);
    this.timer.unref();
  }

  close(): void {
    this.closed = true;
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
    this.first = this.timer = null;
    this.abort.abort();
  }
}
