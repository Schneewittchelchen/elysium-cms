import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { migrate } from './migrations';
import { openMysql, type DatabaseSettings } from './mysql/open';

export type DB = Database.Database;

export function openDatabase(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  // In der Datenbank stehen Passwort-Hashes, Webhook-Schlüssel und Entwürfe: nur der eigene Benutzer darf sie lesen
  // (sonst könnte das auf einem geteilten Server jedes andere Konto). SQLite legt -wal/-shm mit denselben Rechten an.
  if (file !== ':memory:') {
    // Kopien daneben (vor einem Umbau, vor dem Zurückspielen) enthalten dasselbe – ältere Versionen legten sie offen ab
    const dir = path.dirname(file);
    const base = path.basename(file).replace(/\.sqlite$/, '');
    const copies = fs.readdirSync(dir).filter((f) => /\.bak\.sqlite(-wal|-shm)?$/.test(f) && [`${base}.vor-`, 'mediend.vor-'].some((start) => f.startsWith(start)));
    for (const f of [file, `${file}-wal`, `${file}-shm`, ...copies.map((c) => path.join(dir, c))]) {
      try {
        if (fs.existsSync(f)) fs.chmodSync(f, 0o600);
      } catch {
        /* z. B. Windows oder fremder Besitzer – dann bleibt es beim Stand des Systems */
      }
    }
  }
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  migrate(db);
  return db;
}

/**
 * Öffnet die eingestellte Datenbank: SQLite oder – mit ELYSIUM_DATABASE_URL – MySQL/MariaDB. Beide verhalten sich gleich.
 * `tool`: Befehle im Terminal, die neben dem laufenden Server arbeiten dürfen.
 */
export function openConfigured(config: { dbFile: string; database?: DatabaseSettings }, role: 'server' | 'tool' = 'tool'): DB {
  return config.database ? openMysql({ database: config.database, dbFile: config.dbFile }, role) : openDatabase(config.dbFile);
}

/** Name und Version der Datenbank für Anzeigen */
export function databaseInfo(db: DB): { name: string; version: string } {
  const info = (db as unknown as { info?: { mariadb: boolean; version: string } }).info;
  if (info) return { name: info.mariadb ? 'MariaDB' : 'MySQL', version: info.version };
  return { name: 'SQLite', version: (db.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v };
}

export const now = () => new Date().toISOString();

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (value == null) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
