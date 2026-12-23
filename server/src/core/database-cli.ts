import fs from 'node:fs';
import Database from 'better-sqlite3';
import type { AppConfig } from '../config';
import { openDatabase } from '../db/connection';
import { connectMysql, sqliteHasContent } from '../db/mysql/open';
import { serverState } from './update-cli';

/**
 * `npm run cli -- database [to-mysql|to-sqlite] [--yes]`: zeigt die benutzte Datenbank oder überträgt die Inhalte.
 * Die Quelle bleibt immer unverändert. Rückgabe: Exit-Code.
 */
export interface DatabaseCliOptions {
  config: AppConfig;
  say?: (line: string) => void;
  confirm?: ((question: string) => Promise<boolean>) | null;
  serverRunning?: () => Promise<boolean | 'unknown'>;
}

export async function databaseCommand(args: string[], opts: DatabaseCliOptions): Promise<number> {
  const say = opts.say ?? ((line: string) => console.log(line));
  const { config } = opts;
  const command = args.find((a) => !a.startsWith('--'));
  const target = config.database ? { database: config.database, dbFile: config.dbFile } : null;
  try {
    if (!command) {
      if (!target) say(`Benutzt wird SQLite: ${config.dbFile}`);
      else {
        const db = connectMysql(target, 'tool');
        say(`Benutzt wird ${db.info.mariadb ? 'MariaDB' : 'MySQL'} ${db.info.version}: ${db.name}${db.empty ? ' (noch leer)' : ''}`);
        db.close();
      }
      return 0;
    }
    if (command !== 'to-mysql' && command !== 'to-sqlite') {
      say('Unbekannt. Möglich sind: npm run cli -- database, database to-mysql, database to-sqlite');
      return 1;
    }
    if (!target) {
      say('Zuerst ELYSIUM_DATABASE_URL=mysql://benutzer:passwort@rechner:3306/datenbank in die Datei .env eintragen.');
      return 1;
    }
    const running = await (opts.serverRunning ?? (async () => ({ running: true, stopped: false, unknown: 'unknown' as const })[await serverState(config)]))();
    if (running !== false) {
      say('Elysium CMS läuft (oder antwortet nicht rechtzeitig). Bitte zuerst den Server beenden – sonst fehlen Änderungen, die währenddessen entstehen.');
      return 1;
    }
    const ask = async (question: string) => {
      if (args.includes('--yes')) return true;
      if (opts.confirm) return opts.confirm(question);
      say('Ohne Rückfrage geht es mit --yes.');
      return false;
    };
    return command === 'to-mysql' ? await toMysql() : await toSqlite();

    async function toMysql() {
      if (!sqliteHasContent(config.dbFile)) {
        say(`In ${config.dbFile} liegen keine Inhalte.`);
        return 1;
      }
      const db = connectMysql(target!, 'tool');
      try {
        if (!db.empty) {
          say('Die MySQL-Datenbank enthält schon Inhalte von Elysium CMS. Übertragen wird nur in eine leere Datenbank.');
          return 1;
        }
        if (!(await ask(`Inhalte aus ${config.dbFile} nach ${db.name} übertragen?`))) return 1;
        // Öffnen bringt eine ältere Datenbank zuerst auf den heutigen Stand
        const source = openDatabase(config.dbFile);
        try {
          db.replaceWith(source);
        } finally {
          source.close();
        }
        say('Übertragen und Zeile für Zeile verglichen. Jetzt den Server starten.');
        say(`Die bisherige Datenbank bleibt unverändert liegen: ${config.dbFile}`);
        return 0;
      } finally {
        db.close();
      }
    }

    async function toSqlite() {
      const db = connectMysql(target!, 'tool');
      try {
        if (db.empty) {
          say('Die MySQL-Datenbank enthält keine Inhalte.');
          return 1;
        }
        db.needLock('Die Inhalte übertragen');
        db.prepareContent();
        if (!(await ask(`Inhalte aus ${db.name} nach ${config.dbFile} übertragen?`))) return 1;
        const next = `${config.dbFile}.neu`;
        for (const s of ['', '-wal', '-shm', '-journal']) fs.rmSync(next + s, { force: true });
        db.exportSync(next);
        if (fs.existsSync(config.dbFile)) {
          // Was nur im Protokoll (-wal) steht, gehört zum bisherigen Stand
          const old = new Database(config.dbFile);
          old.pragma('wal_checkpoint(TRUNCATE)');
          old.close();
          let keep = `${config.dbFile.replace(/\.sqlite$/, '')}.vor-umzug.bak.sqlite`;
          for (let i = 2; fs.existsSync(keep); i++) keep = `${config.dbFile.replace(/\.sqlite$/, '')}.vor-umzug-${i}.bak.sqlite`;
          fs.renameSync(config.dbFile, keep);
          for (const s of ['-wal', '-shm']) fs.rmSync(config.dbFile + s, { force: true });
          say(`Die bisherige SQLite-Datei liegt jetzt hier: ${keep}`);
        }
        fs.renameSync(next, config.dbFile);
        say('Übertragen. Jetzt ELYSIUM_DATABASE_URL aus der Datei .env entfernen und den Server starten.');
        say('Die MySQL-Datenbank bleibt unverändert.');
        return 0;
      } finally {
        db.close();
      }
    }
  } catch (err) {
    say(`Fehler: ${(err as Error).message}`);
    return 1;
  }
}
