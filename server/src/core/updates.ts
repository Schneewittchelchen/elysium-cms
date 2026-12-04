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
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Release-Notizen werden gekürzt gespeichert – sie landen in den Einstellungen */
const MAX_NOTES = 50_000;
/** So lange gilt die Liste geänderter Kerndateien, bevor sie neu berechnet wird (sonst: neues Manifest, Prüfung) */
const CHANGED_FILES_TTL = 5 * 60_000;

export type ReleaseInfo = {
  version: string;
  tag: string;
  name: string;
  notes: string;
  breaking: boolean;
  publishedAt: string;
  prerelease: boolean;
  assets: { tarball: string; sha256: string; manifest: string } | null;
};

/** Was gegen ein Update mit einem Klick spricht */
export type Blocker = 'docker' | 'git' | 'no-launcher' | 'readonly' | 'check-disabled';

export type UpdateStep = 'check' | 'download' | 'prepare' | 'trial' | 'backup' | 'handover';

/** Fortschritt eines laufenden Updates (gefüllt vom Update-Ablauf) */
export type UpdateProgress = {
  version: string;
  step: UpdateStep;
  startedAt: string;
  error: { code: UpdateErrorCode; message: string } | null;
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
  progress: UpdateProgress | null;
  lastResult: { ok: boolean; version: string; message: string; at: string } | null;
  previous: string | null;
};

type Cache = { checkedAt: string; releases: ReleaseInfo[] };

export interface UpdateServiceDeps {
  settings: SettingsService;
  log: FastifyBaseLogger;
  config: AppConfig;
  /** Liefert die Releases wie die GitHub-API (für Tests austauschbar) */
  fetchReleases?: () => Promise<unknown[]>;
  /** Installierte Version (Standard: aus der package.json) */
  installed?: string;
}

/** Steht unter `### Breaking changes` (Groß/Klein egal) mindestens eine Zeile, bevor die nächste Überschrift kommt? */
export function hasBreakingChanges(notes: string): boolean {
  const lines = notes.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*###\s+breaking changes\s*#*\s*$/i.test(lines[i]!)) continue;
    for (const line of lines.slice(i + 1)) {
      if (/^\s*#{1,6}\s/.test(line)) break;
      if (line.trim()) return true;
    }
  }
  return false;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');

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
  const notes = text(r.body).slice(0, MAX_NOTES);
  return {
    version,
    tag,
    name: text(r.name).trim() || tag,
    notes,
    breaking: hasBreakingChanges(notes),
    publishedAt: text(r.published_at),
    prerelease: r.prerelease === true || isPrerelease(version),
    assets: { tarball, sha256, manifest },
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
    const feed = !deps.config.production ? deps.config.updateFeed : null;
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

  /** Für Seitenleiste und Übersicht: gibt es eine neuere Version? (ohne Dateien zu lesen) */
  available(): { available: boolean; version: string | null } {
    const latest = this.newer()[0];
    return { available: !!latest, version: latest?.version ?? null };
  }

  blockers(): Blocker[] {
    const out: Blocker[] = [];
    const dir = this.config.projectDir;
    if (fs.existsSync('/.dockerenv')) out.push('docker');
    if (fs.existsSync(path.join(dir, '.git'))) out.push('git');
    if (!this.config.launcher) out.push('no-launcher');
    try {
      fs.accessSync(dir, fs.constants.W_OK);
    } catch {
      out.push('readonly');
    }
    if (!this.config.updateCheck) out.push('check-disabled');
    return out;
  }

  /** Fortschritt eines laufenden Updates – kommt mit dem Update-Ablauf; bis dahin läuft nie eins */
  private progress(): UpdateProgress | null {
    return null;
  }

  /**
   * Kerndateien, die von `.elysium/manifest.json` abweichen. Teuer (liest und hasht alle Dateien), deshalb gemerkt:
   * neu berechnet erst bei geändertem Manifest, nach einer Prüfung oder nach ein paar Minuten – und nie, während ein
   * Update läuft (dann werden genau diese Dateien getauscht). Gleichzeitige Abfragen teilen sich eine Berechnung.
   * Wirft nie: Im Zweifel bleibt der letzte Stand.
   */
  private async changedFiles(): Promise<string[]> {
    const file = path.join(this.config.projectDir, '.elysium', 'manifest.json');
    let key: string | null;
    try {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      key = stat ? `${stat.mtimeMs}:${stat.size}` : null;
    } catch {
      return this.changed?.files ?? [];
    }
    if (!key) return [];
    if (this.changed && this.progress()) return this.changed.files;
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
    const newer = this.newer();
    return {
      installed: this.installed,
      latest: newer[0] ?? null,
      newer,
      checkedAt: this.cache()?.checkedAt ?? null,
      blockers: this.blockers(),
      changedFiles: await this.changedFiles(),
      progress: this.progress(),
      lastResult: null,
      previous: null,
    };
  }

  /** Wie die Sicherungen: erste Prüfung nach 2 Minuten, dann stündlich nachsehen (geprüft wird höchstens täglich) */
  start(): void {
    if (!this.config.updateCheck || this.closed || this.timer) return;
    const tick = () => void this.check(false);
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
