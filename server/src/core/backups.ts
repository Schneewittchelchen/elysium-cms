import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { connectMysql, type DatabaseSettings } from '../db/mysql/open';
import type { FastifyBaseLogger } from 'fastify';
import type { DB } from '../db/connection';
import { HttpError, badRequest, conflict, notFound } from '../lib/errors';
import type { SettingsService } from './settings';

/**
 * Sicherungen der ganzen Installation: Datenbank und hochgeladene Dateien, als Ordner unter <Datenordner>/backups.
 *
 * - Die Datenbank wird im laufenden Betrieb konsistent kopiert (Online-Backup von SQLite).
 * - Hochgeladene Dateien ändern sich nie mehr, deshalb werden sie verknüpft statt kopiert (Hardlinks) – jede weitere
 *   Sicherung kostet so nur den Platz der Datenbank. Geht das nicht (anderes Laufwerk), wird kopiert.
 * - Jede Sicherung wird direkt geprüft: Die kopierte Datenbank muss sich öffnen lassen und vollständig sein, und jede
 *   darin verzeichnete Datei muss in der Sicherung liegen. Erst dann zählt sie.
 * - Zurückgespielt wird bei gestopptem Server über die CLI (`npm run cli -- restore <name>`).
 */
// auch Sicherungen aus der Zeit, als das Projekt noch „Mediend“ hieß
const NAME = /^(elysium|mediend)-\d{8}-\d{6}$/;
const HOUR = 60 * 60_000;
/** Sicherungen vor einem Update: die der letzten so vielen Updates bleiben, egal wie viele Sicherungen es sonst gibt */
const KEEP_UPDATE_BACKUPS = 2;

export interface BackupInfo {
  name: string;
  createdAt: string;
  /** `update`: vom Update-Assistenten vor dem Tausch angelegt (die der letzten beiden Updates räumt niemand weg) */
  kind: 'auto' | 'manual' | 'update';
  /** Kennzeichnung, z. B. „vor Update auf 0.6.0“ */
  label?: string;
  dbBytes: number;
  /** Hochgeladene Dateien in der Sicherung */
  files: number;
  fileBytes: number;
  pages: number;
  /**
   * Dateien, die schon vor der Sicherung fehlten (in der Datenbank verzeichnet, aber nicht mehr im Upload-Ordner –
   * z. B. von Hand gelöscht). Die Sicherung gilt trotzdem; diese Dateien sind darin eben nicht enthalten.
   */
  missing?: { filename: string; name: string }[];
}
export interface BackupSettings {
  /** Täglich von selbst sichern */
  auto: boolean;
  /** So viele Sicherungen bleiben erhalten (die ältesten weichen) */
  keep: number;
}

interface Paths {
  dataDir: string;
  dbFile: string;
  uploadsDir: string;
  /** MySQL/MariaDB statt SQLite */
  database?: DatabaseSettings;
}

const backupsDir = (p: Paths) => path.join(p.dataDir, 'backups');
const stamp = (d: Date) => {
  const two = (n: number) => String(n).padStart(2, '0');
  return `elysium-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
};

/** Prüfung fehlgeschlagen – mit deutschem Grund, der so in Oberfläche und Terminal erscheint */
const failed = (message: string) => new HttpError(500, 'BACKUP_FAILED', message);

/**
 * Öffnet eine gesicherte Datenbank nur lesend und prüft sie. Gibt Kennzahlen zurück oder wirft mit dem Grund.
 * `missingOk`: Dateien, deren Fehlen bekannt ist (sie fehlten schon vor der Sicherung) – alle anderen müssen da sein.
 * `missing`: alle verzeichneten Dateien, die nicht in der Sicherung liegen (samt ursprünglichem Namen).
 */
function verify(dbFile: string, uploads: string, missingOk: (filename: string) => boolean = () => false) {
  const copy = new Database(dbFile, { readonly: true, fileMustExist: true });
  try {
    const check = copy.pragma('integrity_check', { simple: true });
    if (check !== 'ok') throw failed(`Die gesicherte Datenbank ist beschädigt (${String(check).slice(0, 120)}).`);
    const missing: { filename: string; name: string }[] = [];
    const listed = copy.prepare('SELECT filename, original_name FROM media').all() as { filename: string; original_name: string }[];
    for (const m of listed) {
      if (fs.existsSync(path.join(uploads, m.filename))) continue;
      if (!missingOk(m.filename)) throw failed(`Die Datei „${m.original_name}“ (${m.filename}) fehlt in der Sicherung.`);
      missing.push({ filename: m.filename, name: m.original_name });
    }
    return { pages: (copy.prepare('SELECT COUNT(*) AS c FROM pages').get() as { c: number }).c, missing, listed: listed.length };
  } finally {
    copy.close();
  }
}

export function listBackups(p: Paths): BackupInfo[] {
  const dir = backupsDir(p);
  if (!fs.existsSync(dir)) return [];
  const out: BackupInfo[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!NAME.test(name)) continue;
    try {
      const info = JSON.parse(fs.readFileSync(path.join(dir, name, 'backup.json'), 'utf8')) as Omit<BackupInfo, 'name'>;
      out.push({ ...info, name });
    } catch {
      /* unvollständiger Ordner – zählt nicht als Sicherung */
    }
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

/** Freier Dateiname: `<basis>.bak.sqlite`, sonst `<basis>-2.bak.sqlite` … (ein zweites Zurückspielen überschreibt nichts) */
function freeName(base: string): string {
  let file = `${base}.bak.sqlite`;
  for (let i = 2; fs.existsSync(file); i++) file = `${base}-${i}.bak.sqlite`;
  return file;
}

/** Datenbankdatei austauschen. Gibt zurück, wo der bisherige Stand liegt. */
function restoreSqlite(p: Paths, name: string, source: string): string | null {
  let previous: string | null = null;
  if (fs.existsSync(p.dbFile)) {
    // Was nach einem unsauberen Ende (Absturz, Stromausfall) nur im Protokoll (-wal) steht, gehört zum bisherigen
    // Stand: erst in die Datei übernehmen, dann kopieren – sonst fehlten die letzten Änderungen in der Kopie
    try {
      const live = new Database(p.dbFile, { fileMustExist: true });
      try {
        live.pragma('wal_checkpoint(TRUNCATE)');
      } finally {
        live.close();
      }
    } catch {
      /* lässt sich nicht öffnen: dann die Dateien, wie sie sind (das Protokoll kommt unten mit) */
    }
    previous = freeName(`${p.dbFile.replace(/\.sqlite$/, '')}.vor-${name}`);
    // Reste unter dem freien Namen (z. B. von Hand gelöschte Kopie, Protokoll blieb liegen) gehören nicht dazu
    for (const suffix of ['-wal', '-shm']) fs.rmSync(previous + suffix, { force: true });
    fs.copyFileSync(p.dbFile, previous);
    fs.chmodSync(previous, 0o600);
    if (fs.existsSync(`${p.dbFile}-wal`)) {
      fs.copyFileSync(`${p.dbFile}-wal`, `${previous}-wal`);
      fs.chmodSync(`${previous}-wal`, 0o600);
    }
  }
  // Erst daneben fertigstellen, dann in einem Schritt austauschen: Bricht es vorher ab (Datenträger voll, Strom weg),
  // bleibt die bisherige Datenbank, wie sie ist
  fs.mkdirSync(path.dirname(p.dbFile), { recursive: true });
  const next = `${p.dbFile}.neu`;
  const dropNext = () => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(next + suffix, { force: true });
  };
  dropNext();
  try {
    fs.copyFileSync(source, next);
    fs.chmodSync(next, 0o600);
    // Wer seit der Sicherung abgemeldet oder hinausgeworfen wurde, darf nicht wieder angemeldet sein
    const restored = new Database(next, { fileMustExist: true });
    try {
      restored.prepare('DELETE FROM sessions').run();
      restored.pragma('wal_checkpoint(TRUNCATE)');
    } finally {
      restored.close();
    }
    const fd = fs.openSync(next, 'r+');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // Reste des laufenden Betriebs gehören zur alten Datenbank
    for (const suffix of ['-wal', '-shm']) fs.rmSync(p.dbFile + suffix, { force: true });
    fs.renameSync(next, p.dbFile);
  } catch (err) {
    dropNext();
    throw err;
  }
  return previous;
}

/** Inhalt der MySQL-Datenbank austauschen – der bisherige Stand bleibt als SQLite-Datei im Datenordner */
function restoreMysql(p: Paths, database: DatabaseSettings, name: string, source: string): string | null {
  fs.mkdirSync(path.dirname(p.dbFile), { recursive: true });
  const next = `${p.dbFile}.neu`;
  const drop = () => ['', '-wal', '-shm', '-journal'].forEach((s) => fs.rmSync(next + s, { force: true }));
  const db = connectMysql({ database, dbFile: p.dbFile }, 'tool');
  try {
    drop();
    let previous: string | null = null;
    if (!db.empty) {
      db.finishInterrupted();
      previous = freeName(`${p.dbFile.replace(/\.sqlite$/, '')}.vor-${name}`);
      db.exportSync(previous);
    }
    fs.copyFileSync(source, next);
    fs.chmodSync(next, 0o600);
    const restored = new Database(next, { fileMustExist: true });
    try {
      // Wer seit der Sicherung abgemeldet oder hinausgeworfen wurde, darf nicht wieder angemeldet sein
      restored.prepare('DELETE FROM sessions').run();
      db.replaceWith(restored);
    } finally {
      restored.close();
    }
    return previous;
  } finally {
    drop();
    db.close();
  }
}

/**
 * Sicherung zurückspielen – nur bei gestopptem Server (CLI, prüft das vorher). Der bisherige Stand der Datenbank
 * bleibt als Datei daneben erhalten; fehlende Dateien kommen zurück, neuere bleiben liegen.
 *
 * Danach sind alle abgemeldet (Sitzungen aus der Zeit der Sicherung gelten nicht wieder), und die zwischengespeicherten
 * Bildgrößen werden neu berechnet (Fokuspunkte können sich geändert haben).
 */
export function restoreBackup(p: Paths, name: string): { pages: number; filesRestored: number; previous: string | null } {
  if (!NAME.test(name)) throw new Error('Unbekannte Sicherung. `npm run cli -- backups` zeigt, welche es gibt.');
  const dir = path.join(backupsDir(p), name);
  const source = path.join(dir, 'elysium.sqlite');
  if (!fs.existsSync(source)) throw new Error(`Die Sicherung ${name} gibt es nicht.`);
  // Dateien, die schon beim Anlegen fehlten, stehen in backup.json – nur ihr Fehlen ist in Ordnung
  let known: string[] = [];
  try {
    known = ((JSON.parse(fs.readFileSync(path.join(dir, 'backup.json'), 'utf8')) as BackupInfo).missing ?? []).map((m) => m.filename);
  } catch {
    /* ältere oder unvollständige Angaben: alles muss da sein */
  }
  const { pages } = verify(source, path.join(dir, 'uploads'), (f) => known.includes(f));

  const previous = p.database ? restoreMysql(p, p.database, name, source) : restoreSqlite(p, name, source);

  fs.mkdirSync(p.uploadsDir, { recursive: true });
  let filesRestored = 0;
  const from = path.join(dir, 'uploads');
  for (const file of fs.existsSync(from) ? fs.readdirSync(from) : []) {
    const target = path.join(p.uploadsDir, file);
    // Kleiner als in der Sicherung: Rest eines abgebrochenen Zurückspielens
    const there = fs.statSync(target, { throwIfNoEntry: false });
    if (there && !(there.isFile() && there.size < fs.statSync(path.join(from, file)).size)) continue;
    // Erst fertig kopieren, dann einsetzen – sonst gälte nach einem Abbruch die halbe Datei als vorhanden
    const part = `${target}.teil`;
    fs.copyFileSync(path.join(from, file), part);
    fs.renameSync(part, target);
    filesRestored++;
  }
  // Zwischengespeicherte Bildgrößen passen womöglich nicht mehr (Fokuspunkt, Bild) – sie entstehen neu
  fs.rmSync(path.join(p.uploadsDir, '.variants'), { recursive: true, force: true });
  return { pages, filesRestored, previous };
}

export class BackupService {
  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private first: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly db: DB,
    private readonly store: SettingsService,
    private readonly paths: Paths,
    private readonly log: FastifyBaseLogger,
  ) {}

  get dir() {
    return backupsDir(this.paths);
  }

  /** Läuft gerade eine Sicherung? (Der Update-Ablauf wartet darauf, bevor er das Speichern sperrt.) */
  get busy(): boolean {
    return this.running;
  }

  settings(): BackupSettings {
    const s = this.store.get<Partial<BackupSettings>>('backups', {});
    return { auto: s.auto !== false, keep: Math.min(Math.max(Math.round(Number(s.keep) || 7), 1), 60) };
  }
  setSettings(next: BackupSettings) {
    this.store.set('backups', { auto: !!next.auto, keep: next.keep });
    this.prune();
  }

  list(): BackupInfo[] {
    return listBackups(this.paths);
  }

  async create(kind: BackupInfo['kind'], label?: string): Promise<BackupInfo> {
    if (this.running) throw conflict('Es läuft gerade schon eine Sicherung.');
    this.running = true;
    const createdAt = new Date();
    let name = stamp(createdAt);
    // Zwei Sicherungen in derselben Sekunde bekommen verschiedene Namen
    for (let i = 1; fs.existsSync(path.join(this.dir, name)); i++) name = stamp(new Date(createdAt.getTime() + i * 1000));
    const tmp = path.join(this.dir, `${name}.tmp`);
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      this.removeAbandoned();
      // Die Datenbank enthält Passwort-Hashes und Sitzungen: Ordner und Datei nur für den Server-Benutzer
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(this.dir, 0o700);
      fs.mkdirSync(path.join(tmp, 'uploads'), { recursive: true, mode: 0o700 });
      fs.chmodSync(tmp, 0o700);
      await this.db.backup(path.join(tmp, 'elysium.sqlite'));
      fs.chmodSync(path.join(tmp, 'elysium.sqlite'), 0o600);

      let files = 0;
      let fileBytes = 0;
      const uploads = this.paths.uploadsDir;
      for (const entry of fs.existsSync(uploads) ? fs.readdirSync(uploads, { withFileTypes: true }) : []) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue; // ohne erzeugte Bildvarianten (.variants)
        const from = path.join(uploads, entry.name);
        const to = path.join(tmp, 'uploads', entry.name);
        try {
          fs.linkSync(from, to);
        } catch {
          fs.copyFileSync(from, to);
        }
        files++;
        fileBytes += fs.statSync(to).size;
      }

      // Was schon vor der Sicherung im Upload-Ordner fehlte, kann sie nicht enthalten – das blockiert sie nicht
      // (sonst gäbe es ab einer verlorenen Datei keine Sicherung und kein Update mehr). Was da war, muss mit.
      const { pages, missing, listed } = verify(path.join(tmp, 'elysium.sqlite'), path.join(tmp, 'uploads'), (f) => !fs.existsSync(path.join(uploads, f)));
      // Fehlt der ganze Ordner oder ein größerer Teil, ist eher etwas kaputt (Laufwerk nicht eingebunden, Ordner
      // verschoben) als eine einzelne Datei verloren. Dann keine Sicherung – sonst würden die guten älteren nach
      // und nach weggeräumt.
      if (missing.length && (files === 0 || (missing.length > 5 && missing.length > listed * 0.1))) {
        throw failed(
          `Im Ordner für hochgeladene Dateien (${uploads}) fehlen ${missing.length} von ${listed} Dateien. Das sieht nach einem Fehler aus (z. B. Laufwerk nicht eingebunden oder Ordner verschoben) – die Sicherung wurde nicht angelegt, damit keine ältere, vollständige Sicherung weggeräumt wird.`,
        );
      }
      if (missing.length) {
        this.log.warn({ missing: missing.map((m) => m.filename) }, `Sicherung ${name}: ${missing.length} Datei(en) fehlten schon vorher im Upload-Ordner`);
      }
      const info: Omit<BackupInfo, 'name'> = {
        createdAt: createdAt.toISOString(),
        kind,
        ...(label ? { label: label.slice(0, 200) } : {}),
        dbBytes: fs.statSync(path.join(tmp, 'elysium.sqlite')).size,
        files,
        fileBytes,
        pages,
        ...(missing.length ? { missing } : {}),
      };
      fs.writeFileSync(path.join(tmp, 'backup.json'), JSON.stringify(info, null, 2), { mode: 0o600 });
      // Erst jetzt bekommt der Ordner seinen Namen – eine abgebrochene Sicherung taucht nie in der Liste auf
      fs.renameSync(tmp, path.join(this.dir, name));
      this.prune();
      return { ...info, name };
    } catch (err) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw err;
    } finally {
      this.running = false;
    }
  }

  /**
   * Halbfertige Sicherungen (`….tmp`) eines abgebrochenen Laufs (Absturz, Stromausfall) wegräumen – jede belegt so viel
   * Platz wie die Datenbank. Erst nach einer Stunde: So lange könnte noch ein anderer Prozess daran arbeiten (CLI).
   */
  private removeAbandoned() {
    if (!fs.existsSync(this.dir)) return;
    for (const entry of fs.readdirSync(this.dir)) {
      if (!entry.endsWith('.tmp') || !NAME.test(entry.slice(0, -4))) continue;
      const full = path.join(this.dir, entry);
      const st = fs.statSync(full, { throwIfNoEntry: false });
      if (st && Date.now() - st.mtimeMs > HOUR) fs.rmSync(full, { recursive: true, force: true });
    }
  }

  delete(name: string) {
    if (!NAME.test(name)) throw badRequest('Unbekannte Sicherung.');
    const dir = path.join(this.dir, name);
    if (!fs.existsSync(dir)) throw notFound('Diese Sicherung gibt es nicht (mehr).');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  /**
   * Über die eingestellte Anzahl hinaus weichen die ältesten. Ausgenommen sind die Sicherungen vor den letzten beiden
   * Updates: Mit ihnen stellt der Wächter bzw. „Zurück zur vorherigen Version“ die Datenbank wieder her.
   * Ebenso bleibt die jeweils neueste Sicherung, die eine Datei noch enthält, die in neueren Sicherungen fehlt – sonst
   * ginge mit ihr die letzte Kopie verloren.
   */
  private prune() {
    const all = this.list();
    const kept = new Set(all.filter((b) => b.kind === 'update').slice(0, KEEP_UPDATE_BACKUPS).map((b) => b.name));
    const rest = all.filter((b) => !kept.has(b.name));
    const doomed = new Set(rest.slice(this.settings().keep).map((b) => b.name));
    // Von neu nach alt: Dateien, die in neueren Sicherungen fehlen und noch in keiner gefunden wurden
    const wanted = new Set<string>();
    for (const b of all) {
      const found = [...wanted].filter((f) => fs.existsSync(path.join(this.dir, b.name, 'uploads', f)));
      if (found.length) {
        doomed.delete(b.name);
        for (const f of found) wanted.delete(f);
      }
      for (const m of b.missing ?? []) wanted.add(m.filename);
    }
    for (const name of doomed) fs.rmSync(path.join(this.dir, name), { recursive: true, force: true });
  }

  /** Stündlich nachsehen: Ist die neueste Sicherung älter als einen Tag, wird eine neue angelegt */
  start() {
    const failed = (err: unknown) => this.log.error({ err }, 'Automatische Sicherung fehlgeschlagen');
    const check = () => {
      // Ein Fehler im Zeitgeber (Datenbank gerade weg) beendete sonst den ganzen Server
      try {
        if (!this.db.open || !this.store.isInstalled() || !this.settings().auto || this.running) return;
        const newest = this.list()[0];
        if (newest && Date.now() - Date.parse(newest.createdAt) < 24 * HOUR) return;
        this.create('auto').catch(failed);
      } catch (err) {
        failed(err);
      }
    };
    this.first = setTimeout(check, 2 * 60_000);
    this.first.unref();
    this.timer = setInterval(check, HOUR);
    this.timer.unref();
  }
  stop() {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }
}
