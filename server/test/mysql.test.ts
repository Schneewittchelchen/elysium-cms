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
    expect(parseDatabase({ url: 'mysql://u:p@db.example.com/cms' }).connection.ssl).toMatchObject({ rejectUnauthorized: true, verifyIdentity: true });
    expect(() => parseDatabase({ url: 'mysql://u:p@10.0.0.5/cms' })).toThrow('Namen des Datenbankservers');
    expect(ssl('mysql://u:p@10.0.0.5/cms', { ssl: 'off' })).toBe(false);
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
  it('Probelauf eines Updates nimmt nie die echte Datenbank', () => {
    const before = { ...process.env };
    Object.assign(process.env, { ELYSIUM_DATABASE_URL: 'mysql://u:p@localhost/cms', ELYSIUM_TRIAL: '1' });
    try {
      expect(loadConfig().database).toBeUndefined();
      delete process.env.ELYSIUM_TRIAL;
      expect(loadConfig().database).toBeDefined();
    } finally {
      process.env = before;
    }
  });
  it('erklärt ein nicht umgeschriebenes % im Passwort', () => {
    expect(() => parseDatabase({ url: 'mysql://u:100%geheim@db/cms' })).toThrow('%25');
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
  /** Benutzer mit Passwort und diesen Rechten – auch @localhost, dort zieht MariaDB sonst einen Benutzer ohne Namen vor */
  const withUser = (rights: string, run: (t: ReturnType<typeof target>) => void) => {
    const user = `u${name.slice(-10)}`;
    const password = crypto.randomBytes(12).toString('hex');
    const hosts = ['%', 'localhost'];
    try {
      for (const host of hosts) {
        admin(`CREATE USER '${user}'@'${host}' IDENTIFIED BY '${password}'`);
        admin(`GRANT ${rights} ON ${name}.* TO '${user}'@'${host}'`);
      }
      const url = new URL(`${server}/${name}`);
      url.username = user;
      url.password = password;
      run({ ...target(), database: { url: url.href, ssl: 'off' } });
    } finally {
      for (const host of hosts) admin(`DROP USER IF EXISTS '${user}'@'${host}'`);
    }
  };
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

  it('eine Abfrage, die mitten im Warten abbricht, hält nichts an', () => {
    const db = open();
    const id = addPage(db, 'Vorher');
    const other = keep(new Bridge(parseDatabase(target().database).connection));
    other.call({ op: 'text', sql: 'START TRANSACTION' });
    other.call({ op: 'text', sql: `UPDATE pages SET title = 'x' WHERE id = ${id}` });
    // Aus einem zweiten Thread beenden – dieser hier wartet gleich auf die Zeile
    const later = keep(new Bridge(parseDatabase(target().database).connection)) as unknown as { port: { postMessage(m: unknown): void } };
    later.port.postMessage({ id: 0, op: 'text', sql: 'DO SLEEP(1)' });
    later.port.postMessage({ id: 0, op: 'text', sql: `KILL ${raw(db).query('SELECT CONNECTION_ID() AS id')[0]!.id}` });
    const start = Date.now();
    expect(() => db.prepare("UPDATE pages SET title = 'y' WHERE id = ?").run(id)).toThrow(/nicht erreichbar/);
    expect(count(db)).toBe(1);
    expect(Date.now() - start).toBeLessThan(10_000);
  });

  it('führt nichts mehr aus, worauf niemand mehr wartet', async () => {
    const db = open();
    const bridge = keep(new Bridge(parseDatabase(target().database).connection));
    bridge.call({ op: 'connect' });
    // Beschäftigt den Thread (1 ist die Nummer von „connect“) – sonst könnte er schneller anfangen, als hier aufgegeben wird
    (bridge as unknown as { port: { postMessage(m: unknown): void } }).port.postMessage({ id: 1, op: 'text', sql: 'DO SLEEP(1)' });
    expect(bridge.call({ op: 'text', sql: "INSERT INTO pages (title, slug, created_at, updated_at) VALUES ('Zu spät', 'x', '', '')" }, 0).error).toMatchObject({ lost: true });
    await new Promise((r) => setTimeout(r, 300));
    expect(count(db)).toBe(0);
    expect(bridge.call({ op: 'text', sql: 'SELECT 1 AS n' }).rows).toEqual([{ n: 1 }]);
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

  /** Die Anweisung schlägt einmal fehl – vor (`after: false`) oder nach dem Ausführen (nur die Antwort ging verloren) */
  const failOnce = (db: DB, method: 'text' | 'query', match: RegExp, after: boolean) => {
    const target = raw(db) as unknown as Record<string, (sql: string, params?: unknown[]) => unknown>;
    const original = target[method]!.bind(raw(db));
    target[method] = (sql, params) => {
      if (!match.test(sql) || (method === 'query' && !/journal/.test(String(params?.[0])))) return original(sql, params);
      delete target[method];
      if (after) original(sql, params);
      throw new Error('Antwort verloren');
    };
  };
  const titles = (db: DB) => (db.prepare('SELECT title FROM pages ORDER BY id').all() as { title: string }[]).map((r) => r.title);

  it.each([
    ['Eintrag geschrieben, Antwort verloren', 'query', /^INSERT INTO elysium_meta/, true, false],
    ['Umbenennen scheitert', 'text', /^RENAME/, false, false],
    ['umbenannt, Antwort verloren', 'text', /^RENAME/, true, true],
    ['Aufräumen scheitert', 'text', /^DROP TABLE/, false, true],
  ] as const)('Austausch im laufenden Betrieb – %s: Es gilt sofort ein Stand, und der nächste Start ändert nichts daran', (_, method, match, after, replaced) => {
    const db = open();
    addPage(db, 'Alt');
    const source = keep(openDatabase(path.join(dir, 'neu.sqlite')));
    addPage(source, 'Neu');
    source.exec('CREATE TABLE ext_neu (id INTEGER PRIMARY KEY)');
    failOnce(db, method, match, after);
    if (replaced) raw(db).replaceWith(source as never);
    else expect(() => raw(db).replaceWith(source as never)).toThrow('Antwort verloren');
    addPage(db, 'Danach');
    const expected = [replaced ? 'Neu' : 'Alt', 'Danach'];
    expect(titles(db)).toEqual(expected);
    db.close();
    const again = open();
    expect(titles(again)).toEqual(expected);
    expect(tablesOf(raw(again)).includes('ext_neu')).toBe(replaced);
  });

  it('lässt später dazugekommene fremde Tabellen in Ruhe', () => {
    const db = open();
    admin(`CREATE TABLE ${name}.shop_orders (id INT PRIMARY KEY)`);
    const source = keep(openDatabase(path.join(dir, 'neu.sqlite')));
    raw(db).replaceWith(source as never);
    expect(tablesOf(raw(db))).toContain('shop_orders');
    source.exec('CREATE TABLE shop_orders (id INTEGER PRIMARY KEY)');
    expect(() => raw(db).replaceWith(source as never)).toThrow('gehört nicht zu Elysium CMS');
  });

  it.each([true, false])('unterbrochene Änderung an einer Tabelle (ausgeführt: %s) wird geklärt – sofort und nach einem Absturz', (after) => {
    const db = open();
    failOnce(db, 'text', /^CREATE TABLE "ext_y"/, after);
    const create = 'CREATE TABLE IF NOT EXISTS ext_y (id INTEGER PRIMARY KEY, a TEXT)';
    if (after) db.exec(create);
    else expect(() => db.exec(create)).toThrow('Antwort verloren');
    db.exec(create);
    // Absturz: Auch danach antwortet nichts mehr
    const dead = raw(db) as unknown as Record<string, unknown>;
    const text = raw(db).text.bind(raw(db));
    dead.text = (sql: string) => {
      if (after) text(sql);
      dead.query = dead.text = () => {
        throw new Error('Absturz');
      };
      throw new Error('Absturz');
    };
    expect(() => db.exec('ALTER TABLE ext_y ADD COLUMN b TEXT')).toThrow('Absturz');
    delete dead.text;
    delete dead.query;
    db.close();
    const again = open();
    expect((again.prepare("SELECT name FROM pragma_table_info('ext_y')").all() as unknown[]).length).toBe(after ? 3 : 2);
    if (!after) again.exec('ALTER TABLE ext_y ADD COLUMN b TEXT');
    again.prepare('INSERT INTO ext_y (a, b) VALUES (?, ?)').run('1', undefined);
    expect(again.prepare('SELECT a, b FROM ext_y').get()).toEqual({ a: '1', b: null });
    expect(readMeta(raw(again), 'change')).toBeNull();
  });

  it('Tabellen lassen sich auch während einer Sicherung ändern – sie beginnt dann von vorn', async () => {
    const db = open();
    const file = path.join(dir, 'kopie.sqlite');
    const running = raw(db).backup(file);
    const start = Date.now();
    db.exec("ALTER TABLE settings ADD COLUMN extra TEXT DEFAULT 'x'");
    expect(Date.now() - start).toBeLessThan(5000);
    await running;
    const copy = keep(new Database(file));
    expect((copy.pragma('table_info(settings)') as { name: string }[]).map((c) => c.name)).toContain('extra');
  });

  it('rechnet und speichert wie SQLite – oder sagt, dass es nicht geht', () => {
    const db = open();
    db.exec('CREATE TABLE ext_u (id INTEGER PRIMARY KEY, a INTEGER UNIQUE, b INTEGER UNIQUE, c BLOB)');
    const add = db.prepare('INSERT INTO ext_u (a, b, c) VALUES (?, ?, ?)');
    for (const [a, b] of [[1, 1], [2, 2], [3, 2.0 + 1]]) add.run(a, b, Buffer.from('hi'));
    expect(() => db.prepare('INSERT INTO ext_u (a, b) VALUES (?, ?) ON CONFLICT(a) DO UPDATE SET b = 9').run(5, 1)).toThrow('auch b eindeutig');
    db.prepare('INSERT INTO ext_u (a) VALUES (?) ON CONFLICT(a) DO UPDATE SET c = NULL').run(3);
    expect(db.prepare('SELECT c FROM ext_u WHERE a = 1').get()).toEqual({ c: Buffer.from('hi') });
    expect((db.prepare('SELECT c FROM ext_u WHERE a = 1').get() as { c: Buffer }).c.toString('hex')).toBe('6869');
    expect(db.prepare('SELECT AVG(id) AS n FROM (SELECT 1 AS id UNION ALL SELECT 2 UNION ALL SELECT 2) t').get()).toEqual({ n: 5 / 3 });
    expect(db.prepare('WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) SELECT COUNT(*) AS c FROM n').get()).toEqual({ c: 5000 });
    expect(() => db.prepare("SELECT substr('hallo', 0, 3)").get()).toThrow('substr');
  });

  it('vergleicht Zahlen mit Text als Text – 0 findet nicht jede Zeile', () => {
    const db = open();
    db.exec('CREATE TABLE ext_n (id INTEGER PRIMARY KEY, token TEXT NOT NULL, n INTEGER, r REAL)');
    ['abc', 'def', '7xyz', '0'].forEach((t, i) => db.prepare('INSERT INTO ext_n (token, n, r) VALUES (?, ?, ?)').run(t, i + 8, 0.1));
    const ids = (sql: string, ...args: unknown[]) => (db.prepare(`SELECT id FROM ext_n WHERE ${sql} ORDER BY id`).all(...args) as { id: number }[]).map((r) => r.id);
    for (const sql of ['token = ?', '? = token', 'token IN (?)', 'token IN (?, ?)', '(token) = (?)', 'lower(token) = ?', "COALESCE(token, '') = ?", 'token IS ?', 'token BETWEEN ? AND ?', "token = COALESCE(?, 'x')"]) {
      const args = Array(sql.split('?').length - 1).fill(0);
      expect(ids(sql, ...args), sql).toEqual([4]);
    }
    expect(ids('token = :t', { t: 7 })).toEqual([]);
    expect(ids('token = ?', 0n)).toEqual([4]);
    // Zahlenspalten rechnen weiter wie gewohnt
    expect(ids('n = ?', 9)).toEqual([2]);
    expect(ids('n > ?', 9)).toEqual([3, 4]);
    expect(ids('n > ?', 9.5)).toEqual([3, 4]);
    expect(ids('n BETWEEN ? AND ?', 9, 10)).toEqual([2, 3]);
    expect(ids('r = ?', 0.1)).toEqual([1, 2, 3, 4]);
    expect(ids('n + ? = ?', 1, 10)).toEqual([2]);
    expect(ids('? < ?', 9, 10)).toEqual([1, 2, 3, 4]);
    expect(ids('(SELECT COUNT(*) FROM ext_n x WHERE x.n <= ext_n.n) > ?', 2)).toEqual([3, 4]);
    expect(db.prepare('UPDATE ext_n SET n = ? WHERE token = ?').run(1, 7).changes).toBe(0);
    expect(db.prepare('DELETE FROM ext_n WHERE token = ?').run(0).changes).toBe(1);
  });

  it('verliert nichts, wenn „sqlite_master“ nur im Text steht, und lehnt Wirkungsloses ab', () => {
    const db = open();
    db.exec('CREATE TABLE ext_t (id INTEGER PRIMARY KEY, t TEXT)');
    db.prepare("INSERT INTO ext_t (t) VALUES ('Tabelle sqlite_master lesen')").run();
    db.exec("INSERT INTO ext_t (t) VALUES ('aus pragma_table_info') -- sqlite_schema");
    expect(db.prepare('SELECT COUNT(*) AS n FROM ext_t').get()).toEqual({ n: 2 });
    expect(() => db.prepare('INSERT INTO ext_t (t) SELECT name FROM sqlite_master')).toThrow('nur mit SQLite');
    expect(() => db.prepare("SELECT name FROM sqlite_master WHERE EXISTS (SELECT 1 FROM ext_t)")).toThrow('zusammen mit anderen');
    expect(db.prepare("SELECT 1 AS da FROM sqlite_master WHERE type = 'table' AND name = 'ext_t'").get()).toEqual({ da: 1 });
    for (const bad of ['foreign_keys = OFF', 'foreign_keys(0)', 'user_version = 7']) {
      expect(() => db.pragma(bad), bad).toThrow('nur mit SQLite');
      expect(() => db.exec(`PRAGMA ${bad}`), bad).toThrow('nur mit SQLite');
    }
    for (const ok of ['foreign_keys = ON', 'busy_timeout = 5000', 'table_info(ext_t)', 'foreign_keys']) expect(() => db.pragma(ok), ok).not.toThrow();
  });

  it('Groß-/Kleinschreibung: Klammern ändern nichts, Unklares wird abgelehnt', () => {
    const db = open();
    db.exec("CREATE TABLE ext_c (id INTEGER PRIMARY KEY, mail TEXT COLLATE NOCASE)");
    db.prepare('INSERT INTO ext_c (mail) VALUES (?)').run('Kim@example.com');
    expect(db.prepare('SELECT id FROM ext_c WHERE (mail) = ?').get('kim@EXAMPLE.com')).toEqual({ id: 1 });
    for (const sql of ["mail BETWEEN 'a' AND 'z'", "NULLIF(mail, 'x') IS NULL", "CASE mail WHEN 'x' THEN 1 END = 1", "(SELECT MAX(mail) FROM ext_c) = 'x'"]) {
      expect(() => db.prepare(`SELECT id FROM ext_c WHERE ${sql}`), sql).toThrow('nur mit SQLite');
    }
  });

  it('Vorgabewerte und Regeln mit Sonderzeichen', () => {
    const db = open();
    db.exec("CREATE TABLE ext_d (id INTEGER PRIMARY KEY, a TEXT DEFAULT 'it''s', b TEXT DEFAULT 'C:\\neu', c TEXT DEFAULT 'x\ny', d TEXT CHECK (d LIKE 'a%'))");
    db.prepare("INSERT INTO ext_d (d) VALUES ('abc')").run();
    expect(db.prepare('SELECT a, b, c FROM ext_d').get()).toEqual({ a: "it's", b: 'C:\\neu', c: 'x\ny' });
    expect(() => db.prepare("INSERT INTO ext_d (d) VALUES ('b')").run()).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_CHECK' }));
  });

  it('Anmeldung mit Passwort ohne TLS, auch wenn MySQL sie noch nicht kennt', () => {
    open();
    withUser('ALL PRIVILEGES', (t) => {
      const db = keep(connectMysql(t, 'tool'));
      expect(db.query('SELECT 1 AS n')).toEqual([{ n: 1 }]);
    });
  });

  it('meldet ein falsches Passwort sofort, statt auf die Datenbank zu warten', () => {
    withUser('ALL PRIVILEGES', (t) => {
      const started = Date.now();
      expect(() => openMysql({ ...t, database: { ...t.database, url: t.database.url.replace(/:[^:@/]+@/, ':falsch@') } }, 'server')).toThrow('Access denied');
      expect(Date.now() - started).toBeLessThan(10_000);
    });
  });

  it('gescheiterte Starts häufen keine Kopien an', () => {
    const db = open();
    const latest = (db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v;
    db.prepare('DELETE FROM schema_migrations WHERE version = ?').run(latest);
    db.close();
    withUser('SELECT, INSERT, UPDATE, DELETE', (t) => {
      for (let i = 0; i < 2; i++) expect(() => openMysql(t, 'server')).toThrow();
      expect(fs.readdirSync(dir).filter((f) => f.includes('.bak.') || f.includes('umbau'))).toEqual([]);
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
    // Läuft er auf einem anderen Rechner, zeigt es die Sperre in der Datenbank
    const db = open();
    expect(await databaseCommand(['to-sqlite', '--yes'], { config, say: (l) => lines.push(l), serverRunning: async () => false })).toBe(1);
    expect(lines.pop()).toContain('zuerst den Server beenden');
    db.close();
    lines.length = 0;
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
