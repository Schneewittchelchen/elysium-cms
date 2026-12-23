import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { databaseCommand } from '../src/core/database-cli';
import { restoreBackup } from '../src/core/backups';
import { loadConfig } from '../src/config';
import { openDatabase, type DB } from '../src/db/connection';
import { Bridge } from '../src/db/mysql/bridge';
import { readMeta, replaceContent, tablesOf, type Sql } from '../src/db/mysql/content';
import type { MysqlDatabase } from '../src/db/mysql/database';
import { connectMysql, databaseFromEnv, openMysql, parseDatabase } from '../src/db/mysql/open';
import { createTestApp } from './helpers';

describe('Adresse der Datenbank', () => {
  it('verschlüsselt außer zum eigenen Rechner – abschalten nur ausdrücklich', () => {
    const ssl = (url: string, extra = {}) => !!parseDatabase({ url, ...extra }).connection.ssl;
    expect(ssl('mysql://u:p@127.0.0.1/cms')).toBe(false);
    expect(ssl('mysql://u:p@localhost/cms')).toBe(false);
    expect(ssl('mysql://u:p@db.example.com/cms')).toBe(true);
    expect(ssl('mysql://u:p@db/cms')).toBe(true);
    expect(ssl('mysql://u:p@db/cms', { ssl: 'off' })).toBe(false);
    expect(parseDatabase({ url: 'mysql://u:p@db.example.com/cms' }).connection.ssl).toMatchObject({ rejectUnauthorized: true });
  });
  it('nennt in Namen und Meldungen nie Zugangsdaten', () => {
    expect(parseDatabase({ url: 'mysql://nutzer:geheim%40@db/cms' })).toMatchObject({ label: 'mysql://db:3306/cms', connection: { password: 'geheim@' } });
    for (const url of ['nutzer:geheim@db', 'http://nutzer:geheim@db/x', 'mysql://nutzer:geheim@db', 'mysql://nutzer:geheim@db/x?ssl=0']) {
      let message = '';
      try {
        parseDatabase({ url });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain('ELYSIUM_DATABASE_URL');
      expect(message).not.toMatch(/geheim|nutzer/);
    }
  });
  it('kommt aus der Umgebung', () => {
    expect(databaseFromEnv({})).toBeUndefined();
    expect(() => databaseFromEnv({ ELYSIUM_DATABASE_URL: 'mysql://a@b/c', ELYSIUM_DATABASE_SSL: 'vielleicht' })).toThrow('ELYSIUM_DATABASE_SSL');
  });
});

const server = process.env.ELYSIUM_TEST_DATABASE_URL;

describe.skipIf(!server)('MySQL/MariaDB', () => {
  let dir: string;
  let name: string;
  let opened: { close(): unknown }[];
  const admin = (sql: string) => {
    const { connection } = parseDatabase({ url: `${server}/x`, ssl: 'off' });
    const bridge = new Bridge({ ...connection, database: undefined });
    const r = bridge.call({ op: 'text', sql });
    bridge.close();
    if (r.error) throw new Error(r.error.message);
    return r.rows ?? [];
  };
  const target = () => ({ database: { url: `${server}/${name}`, ssl: 'off' as const }, dbFile: path.join(dir, 'elysium.sqlite') });
  const keep = <T extends { close(): unknown }>(x: T) => (opened.push(x), x);
  const open = (role: 'server' | 'tool' = 'server') => keep(openMysql(target(), role) as DB);
  const raw = (db: DB) => db as unknown as MysqlDatabase;
  /** Trennt die Verbindung vom Datenbankserver aus */
  const kill = (db: DB) => admin(`KILL ${raw(db).query('SELECT CONNECTION_ID() AS id')[0]!.id}`);
  const addPage = (db: DB, title: string) =>
    Number(db.prepare("INSERT INTO pages (title, slug, created_at, updated_at) VALUES (?, ?, '2026', '2026')").run(title, title.toLowerCase()).lastInsertRowid);
  const count = (db: DB) => (db.prepare('SELECT COUNT(*) AS n FROM pages').get() as { n: number }).n;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-mysql-'));
    name = `el_test_${crypto.randomBytes(6).toString('hex')}`;
    opened = [];
    admin(`CREATE DATABASE ${name}`);
  });
  afterEach(() => {
    for (const x of opened) x.close();
    admin(`DROP DATABASE IF EXISTS ${name}`);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('behandelt ß/ss, das Kelvin-Zeichen und Leerzeichen am Ende als verschieden – A–Z egal', () => {
    const db = open();
    const add = (email: string) => db.prepare("INSERT INTO users (email, name, password_hash, created_at, updated_at) VALUES (?, 'x', 'x', '', '')").run(email);
    const find = (email: string) => db.prepare('SELECT email FROM users WHERE email = ?').get(email);
    add('Kim@strasse.de');
    expect(find('kim@STRASSE.de')).toEqual({ email: 'Kim@strasse.de' });
    for (const other of ['kim@straße.de', '\u212Aim@strasse.de', 'kim@strasse.de ', 'kím@strasse.de']) expect(find(other)).toBeUndefined();
    expect(() => add('KIM@strasse.de')).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_UNIQUE' }));
    add('kim@straße.de');
  });

  it('nimmt Transaktionen ganz oder gar nicht – auch verschachtelt', () => {
    const db = open();
    expect(() =>
      db.transaction(() => {
        addPage(db, 'A');
        throw new Error('Abbruch');
      })(),
    ).toThrow('Abbruch');
    expect(count(db)).toBe(0);
    db.transaction(() => {
      addPage(db, 'B');
      try {
        db.transaction(() => {
          addPage(db, 'C');
          throw new Error('innen');
        })();
      } catch {
        /* nur der innere Teil ist zurückgenommen */
      }
    })();
    expect(db.prepare('SELECT title FROM pages').all()).toEqual([{ title: 'B' }]);
    expect(db.inTransaction).toBe(false);
  });

  it('verbindet nach einem Abbruch neu – die Transaktion gilt dann nicht, auch wenn der Fehler verschluckt wird', async () => {
    const db = open();
    addPage(db, 'Vorher');
    kill(db);
    expect(count(db)).toBe(1);
    expect(() =>
      db.transaction(() => {
        addPage(db, 'Verloren');
        kill(db);
        try {
          addPage(db, 'Auch');
        } catch {
          /* verschluckt */
        }
        try {
          addPage(db, 'Danach');
        } catch {
          /* verschluckt */
        }
      })(),
    ).toThrow(/nicht erreichbar/);
    await new Promise((r) => setTimeout(r, 300));
    expect(db.prepare('SELECT title FROM pages').all()).toEqual([{ title: 'Vorher' }]);
    db.transaction(() => addPage(db, 'Wieder da'))();
    expect(count(db)).toBe(2);
  });

  it('nur ein Server je Datenbank – auch nach neuer Verbindung; Befehle im Terminal dürfen daneben lesen', () => {
    const db = open();
    expect(() => keep(connectMysql(target(), 'server', 0, 1))).toThrow('schon von einem anderen');
    const tool = open('tool');
    expect(count(tool)).toBe(0);
    expect(() => raw(tool).replaceWith(new Database(':memory:'))).toThrow('kein Elysium CMS');
    kill(db);
    expect(count(db)).toBe(0);
    expect(() => keep(connectMysql(target(), 'server', 0, 1))).toThrow('schon von einem anderen');
  }, 60_000);

  it('rührt eine Datenbank mit fremden Tabellen nicht an', () => {
    admin(`CREATE TABLE ${name}.wp_posts (id INT PRIMARY KEY)`);
    expect(() => open()).toThrow('wp_posts');
    expect(admin(`SHOW TABLES IN ${name}`)).toHaveLength(1);
  });

  it('startet nicht leer, wenn die Inhalte noch in SQLite liegen', () => {
    const old = openDatabase(target().dbFile);
    old.prepare("INSERT INTO users (email, name, password_hash, created_at, updated_at) VALUES ('a@b.de', 'x', 'x', '', '')").run();
    old.close();
    expect(() => open()).toThrow('database to-mysql');
  });

  describe('Austausch des Inhalts', () => {
    /** Inhalt mit einer zusätzlichen Seite – als neuer Stand */
    const next = () => {
      const source = keep(openDatabase(path.join(dir, 'neu.sqlite')));
      addPage(source, 'Neu');
      return source;
    };
    /** Bricht vor (`after: false`) oder nach der ersten passenden Anweisung ab, wie bei einem Absturz */
    const crashing = (db: MysqlDatabase, match: RegExp, after: boolean): Sql => {
      let dead = false;
      const guard = <T>(sql: string, run: () => T): T => {
        if (dead) throw new Error('Absturz');
        if (!match.test(sql)) return run();
        dead = true;
        if (after) run();
        throw new Error('Absturz');
      };
      return { info: db.info, query: (s, p) => guard(s, () => db.query(s, p)), text: (s) => guard(s, () => db.text(s)) };
    };

    it.each([
      ['beim Kopieren', /^INSERT INTO "n\w+_pages"/, false, 'Alt'],
      ['vor dem Umbenennen', /^RENAME/, false, 'Neu'],
      ['nach dem Umbenennen', /^RENAME/, true, 'Neu'],
      ['beim Aufräumen', /^DROP TABLE/, false, 'Neu'],
    ])('Absturz %s: danach gilt genau ein vollständiger Stand', (_, match, after, expected) => {
      const db = open();
      addPage(db, 'Alt');
      expect(() => replaceContent(crashing(raw(db), match, after), next())).toThrow('Absturz');
      db.close();
      const again = open();
      expect(again.prepare('SELECT title FROM pages').all()).toEqual([{ title: expected }]);
      expect(tablesOf(raw(again)).filter((t) => /^[no][0-9a-f]{8}_/.test(t))).toEqual([]);
      expect(readMeta(raw(again), 'journal')).toBeNull();
      // Verweise zeigen auf die neuen Tabellen: Löschen räumt mit auf, falsche Verweise werden abgelehnt
      expect(() => again.prepare("INSERT INTO comments (page_id, body, created_at) VALUES (999, 'x', '')").run()).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }));
      const id = addPage(again, 'Mit Kommentar');
      again.prepare("INSERT INTO comments (page_id, body, created_at) VALUES (?, 'x', '')").run(id);
      again.prepare('DELETE FROM pages WHERE id = ?').run(id);
      expect(again.prepare('SELECT COUNT(*) AS n FROM comments').get()).toEqual({ n: 0 });
    });
  });

  it('Extensions ändern Tabellen wie gewohnt, auch mit Umbau', () => {
    const db = open();
    db.exec('CREATE TABLE IF NOT EXISTS ext_x (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)');
    db.prepare('INSERT INTO ext_x (title) VALUES (?)').run('Hallo 👋');
    db.exec("ALTER TABLE ext_x ADD COLUMN state TEXT NOT NULL DEFAULT 'neu'; CREATE INDEX IF NOT EXISTS ext_x_state ON ext_x (state)");
    db.exec('ALTER TABLE ext_x RENAME COLUMN title TO name');
    db.exec('CREATE UNIQUE INDEX ext_x_name ON ext_x (name)');
    expect(db.prepare('SELECT * FROM ext_x').all()).toEqual([{ id: 1, name: 'Hallo 👋', state: 'neu' }]);
    expect(() => db.prepare('INSERT INTO ext_x (name) VALUES (?)').run('Hallo 👋')).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_UNIQUE' }));
    db.close();
    expect((open().prepare("SELECT name FROM pragma_table_info('ext_x')").all() as { name: string }[]).map((c) => c.name)).toEqual(['id', 'name', 'state']);
  });

  it('zieht um und wieder zurück, ohne dass sich etwas ändert', async () => {
    const t = await createTestApp({ demo: true, realExtensions: true, config: { database: undefined, dataDir: dir, dbFile: target().dbFile } });
    await t.close();
    // Eine gelöschte höchste ID wird auch nach dem Umzug nicht neu vergeben. (Mit gesetzter Test-Datenbank liegt der Inhalt dort.)
    const seed = openDatabase(target().dbFile);
    if (!count(seed)) for (const title of ['Eins', 'Zwei', 'Drei']) addPage(seed, title);
    const gone = addPage(seed, 'Weg');
    seed.prepare('DELETE FROM pages WHERE id = ?').run(gone);
    seed.prepare("INSERT OR IGNORE INTO users (email, name, password_hash, created_at, updated_at) VALUES ('u@b.de', ?, 'x', '', '')").run('Ü \u0000 👩‍👧');
    const dump = (db: DB) =>
      Object.fromEntries(
        (seedTables as string[]).map((table) => [table, (db.prepare(`SELECT * FROM "${table}"`).all() as object[]).map((r) => JSON.stringify(r)).sort()]),
      );
    const seedTables = (seed.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((r) => r.name);
    const before = dump(seed);
    seed.close();

    const config = loadConfig({ dataDir: dir, ...target() });
    const lines: string[] = [];
    const run = (...args: string[]) => databaseCommand(args, { config, say: (l) => lines.push(l), serverRunning: async () => false });
    expect(await run('to-mysql', '--yes'), lines.join('\n')).toBe(0);
    expect(await run('to-mysql', '--yes')).toBe(1);
    const db = open();
    expect(dump(db)).toEqual(before);
    expect(addPage(db, 'Nachher')).toBe(gone + 1);
    db.close();
    expect(await run('to-sqlite', '--yes'), lines.join('\n')).toBe(0);
    const back = keep(openDatabase(target().dbFile));
    expect(count(back)).toBe(before.pages!.length + 1);
    expect(back.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(addPage(back, 'Zuletzt')).toBe(gone + 2);
    expect(fs.statSync(target().dbFile).mode & 0o077).toBe(0);
    expect(fs.readdirSync(dir).filter((f) => f.includes('vor-umzug'))).toHaveLength(1);
  });

  it('Umzug nur bei gestopptem Server', async () => {
    const lines: string[] = [];
    const config = loadConfig({ dataDir: dir, ...target() });
    expect(await databaseCommand(['to-mysql', '--yes'], { config, say: (l) => lines.push(l), serverRunning: async () => true })).toBe(1);
    expect(lines[0]).toContain('zuerst den Server beenden');
  });

  it('Sicherung im laufenden Betrieb und Zurückspielen', async () => {
    const t = await createTestApp({ config: { dataDir: dir, uploadsDir: path.join(dir, 'uploads'), ...target() } });
    const id = addPage(t.ctx.db, 'Gesichert');
    const backup = await t.ctx.backups.create('manual');
    t.ctx.db.prepare('DELETE FROM pages WHERE id = ?').run(id);
    expect(() => restoreBackup(t.ctx.config, backup.name)).toThrow('Server beenden');
    await t.app.close();
    const res = restoreBackup(t.ctx.config, backup.name);
    expect(fs.statSync(res.previous!).mode & 0o077).toBe(0);
    const db = open();
    expect(db.prepare('SELECT title FROM pages WHERE id = ?').get(id)).toEqual({ title: 'Gesichert' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
  });

  it('antwortet mit 503, solange die Datenbank weg ist', async () => {
    const t = await createTestApp({ config: { dataDir: dir, uploadsDir: path.join(dir, 'uploads'), ...target() } });
    admin(`RENAME TABLE ${name}.sessions TO ${name}.sessions_weg`);
    expect((await t.req({ method: 'GET', url: '/api/auth/me', cookie: t.token })).statusCode).toBe(500);
    admin(`RENAME TABLE ${name}.sessions_weg TO ${name}.sessions`);
    (t.ctx.db as unknown as { broken: Error }).broken = new (await import('../src/db/mysql/bridge')).DatabaseUnavailable('Test');
    const res = await t.req({ method: 'GET', url: '/api/auth/me', cookie: t.token });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: 'DATABASE_UNAVAILABLE' });
    (t.ctx.db as unknown as { broken: null }).broken = null;
    await t.app.close();
  });
});
