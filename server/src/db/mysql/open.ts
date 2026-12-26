import fs from 'node:fs';
import net from 'node:net';
import Database from 'better-sqlite3';
import type { ConnectionOptions } from 'mysql2';
import type { DB } from '../connection';
import { MysqlDatabase } from './database';

/** Zugang zu MySQL/MariaDB aus der Umgebung (ELYSIUM_DATABASE_URL …) */
export interface DatabaseSettings {
  url: string;
  /** Verschlüsselt verbinden? Ohne Angabe: ja, außer zum eigenen Rechner */
  ssl?: 'on' | 'off';
  /** Zertifikat der Stelle, die den Datenbankserver beglaubigt (Datei) */
  ca?: string;
}

export function databaseFromEnv(env: NodeJS.ProcessEnv): DatabaseSettings | undefined {
  const url = env.ELYSIUM_DATABASE_URL?.trim();
  if (!url) return undefined;
  const ssl = env.ELYSIUM_DATABASE_SSL?.trim().toLowerCase();
  if (ssl && ssl !== 'on' && ssl !== 'off') throw new Error('ELYSIUM_DATABASE_SSL muss „on“ oder „off“ sein.');
  return { url, ssl: (ssl || undefined) as DatabaseSettings['ssl'], ca: env.ELYSIUM_DATABASE_CA?.trim() || undefined };
}

const LOCAL = /^(localhost|127(?:\.\d+){3}|::1)$/i;

/** Liest die Adresse. Meldungen nennen nie Benutzer oder Passwort. */
export function parseDatabase(settings: DatabaseSettings): { connection: ConnectionOptions; label: string } {
  let url: URL;
  try {
    url = new URL(settings.url);
  } catch {
    throw new Error('ELYSIUM_DATABASE_URL ist keine gültige Adresse. Erwartet: mysql://benutzer:passwort@rechner:3306/datenbank (Sonderzeichen im Passwort als %-Code, z. B. @ = %40).');
  }
  if (!['mysql:', 'mariadb:'].includes(url.protocol)) throw new Error('ELYSIUM_DATABASE_URL muss mit mysql:// oder mariadb:// beginnen.');
  const unknown = [...url.searchParams.keys()];
  if (unknown.length) throw new Error(`ELYSIUM_DATABASE_URL: unbekannte Angabe „${unknown[0]}“. Verschlüsselung stellen ELYSIUM_DATABASE_SSL und ELYSIUM_DATABASE_CA ein.`);
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!/^[\w$-]{1,64}$/.test(database)) throw new Error('ELYSIUM_DATABASE_URL: Am Ende fehlt der Name der Datenbank (…/datenbank).');
  if (!url.username) throw new Error('ELYSIUM_DATABASE_URL: Der Benutzer fehlt.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || 3306);
  const secure = settings.ssl ? settings.ssl === 'on' : !LOCAL.test(host);
  if (secure && net.isIP(host)) {
    throw new Error('ELYSIUM_DATABASE_URL: Bitte den Namen des Datenbankservers statt der IP-Adresse eintragen – nur so lässt sich prüfen, ob das Zertifikat zu ihm gehört. In einem abgeschotteten Netz: ELYSIUM_DATABASE_SSL=off.');
  }
  const decode = (part: string) => {
    try {
      return decodeURIComponent(part);
    } catch {
      throw new Error('ELYSIUM_DATABASE_URL: Sonderzeichen in Benutzer oder Passwort bitte umschreiben, % zum Beispiel als %25.');
    }
  };
  return {
    label: `mysql://${host}:${port}/${database}`,
    connection: {
      host,
      port,
      database,
      user: decode(url.username),
      password: decode(url.password),
      ...(secure ? { ssl: { rejectUnauthorized: true, verifyIdentity: true, minVersion: 'TLSv1.2', ...(settings.ca ? { ca: fs.readFileSync(settings.ca, 'utf8') } : {}) } } : { allowPublicKeyRetrieval: true }), // ohne TLS braucht MySQL 8 den Schlüssel des Servers, um das Passwort zu verschlüsseln
    },
  };
}

export interface MysqlTarget {
  database: DatabaseSettings;
  dbFile: string;
}

/** Verbinden, ohne am Inhalt etwas zu tun (Umzug, Zurückspielen) */
export function connectMysql(target: MysqlTarget, role: 'server' | 'tool', patience = 0, lockWait?: number): MysqlDatabase {
  const { connection, label } = parseDatabase(target.database);
  try {
    return new MysqlDatabase({ connection, label, dbFile: target.dbFile, role, patience, lockWait });
  } catch (err) {
    const e = err as Error & { reasonCode?: string };
    if (connection.ssl && /HANDSHAKE_|CERT|SSL|TLS|SELF_SIGNED|certificate/i.test(`${e.reasonCode} ${e.message}`)) {
      e.message += ' – Die Verbindung zum Datenbankserver muss verschlüsselt und sein Zertifikat gültig sein. Eigene Zertifikate: ELYSIUM_DATABASE_CA=/pfad/ca.pem. Nur in einem abgeschotteten Netz: ELYSIUM_DATABASE_SSL=off.';
    }
    throw e;
  }
}

/** Liegen in der SQLite-Datei schon Inhalte? */
export function sqliteHasContent(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const db = new Database(file, { readonly: true });
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get() && !!db.prepare('SELECT 1 FROM users LIMIT 1').get();
  } finally {
    db.close();
  }
}

export function openMysql(target: MysqlTarget, role: 'server' | 'tool'): DB {
  // Beim Neustart des Rechners ist die Datenbank oft einen Moment später da
  const db = connectMysql(target, role, role === 'server' ? 30_000 : 0);
  try {
    // Sonst stünde nach dem Eintragen der Adresse eine leere Website da, und die Inhalte wirkten verloren
    if (db.empty && sqliteHasContent(target.dbFile)) {
      throw new Error('Die eingestellte MySQL-Datenbank ist leer, die Inhalte liegen noch in SQLite. Zum Übertragen bei gestopptem Server: npm run cli -- database to-mysql. Um bei SQLite zu bleiben, ELYSIUM_DATABASE_URL entfernen.');
    }
    db.prepareContent();
  } catch (err) {
    db.close();
    throw err;
  }
  return db as unknown as DB;
}
