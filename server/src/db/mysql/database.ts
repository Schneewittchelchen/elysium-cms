import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { ConnectionOptions } from 'mysql2';
import { migrate, latestVersion } from '../migrations';
import { Bridge, DatabaseUnavailable, type Reply, type ServerInfo } from './bridge';
import { checkNames, exportContent, fingerprint, finishReplace, META, newTag, readMeta, replaceContent, settleReplace, tablesOf, UnfinishedReplace, writeMeta, type Sql } from './content';
import { changeSql, columnsOf, readSchema, schemaSql, type Schema } from './schema';
import { splitStatements, tokenize, translate, UnsupportedSql, type Columns, type Translated } from './translate';

/** Für lange Schritte (Tabellen umbauen, große Tabellen kopieren) */
const LONG = 30 * 60_000;

/** Fehlernummern von MySQL → Codes, die Extensions von SQLite kennen */
const CODES: Record<number, string> = {
  1062: 'SQLITE_CONSTRAINT_UNIQUE',
  1451: 'SQLITE_CONSTRAINT_FOREIGNKEY',
  1452: 'SQLITE_CONSTRAINT_FOREIGNKEY',
  1048: 'SQLITE_CONSTRAINT_NOTNULL',
  1364: 'SQLITE_CONSTRAINT_NOTNULL',
  3819: 'SQLITE_CONSTRAINT_CHECK',
  4025: 'SQLITE_CONSTRAINT_CHECK',
  1406: 'SQLITE_TOOBIG',
  1153: 'SQLITE_TOOBIG',
};

const isDdl = (sql: string) => /^(CREATE|ALTER|DROP)$/i.test(tokenize(sql)[0]?.v ?? '');
/** Fragen nach dem Schema beantwortet der Zwilling */
const asksSchema = (sql: string) => {
  const words = tokenize(sql).filter((t) => t.t === 'word' || t.t === 'name').map((t) => t.v);
  if (/^PRAGMA$/i.test(words[0] ?? '')) return true;
  if (!words.some((v) => /^(sqlite_master|sqlite_schema|pragma_\w+)$/i.test(v))) return false;
  // Der Zwilling enthält keine Zeilen: Schreiben ginge dort spurlos verloren
  if (!/^(SELECT|WITH)$/i.test(words[0] ?? '') || words.some((v) => /^(INSERT|UPDATE|DELETE)$/i.test(v))) throw new UnsupportedSql('Schreiben mit Blick auf sqlite_master', sql);
  return true;
};

/** Wirkt bei MySQL nicht, ändert aber auch kein Ergebnis */
const HARMLESS = /^(journal_mode|synchronous|busy_timeout|cache_size|temp_store|mmap_size|wal_autocheckpoint|journal_size_limit|optimize|wal_checkpoint)$/i;
/** Einstellungen, die still nichts täten, ablehnen – sonst löschte etwa ein Umbau mit `foreign_keys = OFF` abhängige Zeilen mit */
function checkPragma(source: string) {
  const m = /^\s*(?:PRAGMA\s+)?(?:\w+\.)?(\w+)\s*(?:=\s*|\(\s*)'?(\w+)/i.exec(source);
  if (!m || HARMLESS.test(m[1]!)) return;
  const [, name, value] = m as unknown as [string, string, string];
  if (/^foreign_keys$/i.test(name) ? /^(on|1|true|yes)$/i.test(value) : !source.includes('=')) return;
  throw new UnsupportedSql(`PRAGMA ${name}`, source);
}

export interface MysqlOptions {
  connection: ConnectionOptions;
  /** Name für Meldungen, ohne Zugangsdaten */
  label: string;
  /** Hier entstehen Kopien (vor Migrationen) und Zwischenstände */
  dbFile: string;
  /** `server`: allein auf dieser Datenbank. `tool`: Befehle im Terminal, auch neben dem laufenden Server. */
  role: 'server' | 'tool';
  /** So lange (ms) beim Start auf den Datenbankserver warten */
  patience?: number;
  /** So lange (s) auf einen Server warten, der diese Datenbank gerade noch benutzt (Neustart) */
  lockWait?: number;
}

/** Dieselbe Schnittstelle wie better-sqlite3, dahinter MySQL oder MariaDB. Siehe docs/en/database.md. */
export class MysqlDatabase implements Sql {
  readonly memory = false;
  readonly readonly = false;
  readonly name: string;
  open = true;
  info: ServerInfo;
  /** Leere SQLite-Datenbank mit demselben Schema: prüft SQL und beantwortet Fragen nach Tabellen und Spalten */
  private twin = new Database(':memory:');
  private columns: Columns = new Map();
  private schema: Schema = new Map();
  private cache = new Map<string, { reader: boolean; translated: Translated | null }>();
  private readonly bridge: Bridge;
  private depth = 0;
  /** Verbindung, auf der die laufende Transaktion begonnen hat */
  private session: number | undefined;
  private broken: Error | null = null;
  private locked = false;
  /** Verbindung, auf der zusammengehörige Schritte laufen (siehe `hold`) */
  private held: number | undefined;
  /** Ein Austausch oder eine Änderung an Tabellen ist in der Schwebe: Vor allem anderen klären, was gilt */
  private unsettled: 'replace' | 'change' | null = null;
  /** Laufende Sicherungen: Sie halten Tabellen fest, die sonst niemand ändern könnte */
  private readonly backups = new Set<{ interrupted: boolean; bridge: Bridge }>();

  constructor(private readonly opts: MysqlOptions) {
    this.name = opts.label;
    this.bridge = new Bridge(opts.connection);
    try {
      this.info = this.connect(opts.patience ?? 0);
      this.locked = this.lock(opts.role === 'server' ? (opts.lockWait ?? 15) : 0);
      if (!this.locked && opts.role === 'server') {
        throw new Error('Diese Datenbank wird schon von einem anderen Elysium CMS benutzt. Bitte nur einen Server je Datenbank starten.');
      }
    } catch (err) {
      this.close();
      throw err;
    }
  }

  private connect(patience: number): ServerInfo {
    const until = Date.now() + patience;
    for (;;) {
      const r = this.bridge.call({ op: 'connect' }, 15_000);
      if (r.info) return r.info;
      const temporary = r.error?.lost && !/^(ER_ACCESS_DENIED|ER_DBACCESS|ER_BAD_DB|ELYSIUM_|HANDSHAKE_)/.test(r.error.code ?? '') && !/certificate|SSL|TLS|Access denied/i.test(r.error.message);
      if (!temporary || Date.now() >= until) throw new DatabaseUnavailable(r.error?.message ?? 'keine Antwort', r.error?.code);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }

  private lock(wait: number): boolean {
    const db = this.opts.connection.database ?? '';
    return this.bridge.call({ op: 'lock', name: `elysium:${db}`.slice(0, 64), wait }, (wait + 10) * 1000).ok === true;
  }

  // ---------------------------------------------------------------- Einrichten

  /** Ist noch nichts von Elysium CMS darin? */
  get empty(): boolean {
    const tables = tablesOf(this);
    if (tables.includes(META)) return readMeta(this, 'schema') === null && readMeta(this, 'journal') === null;
    if (tables.length) {
      throw new Error(`Die Datenbank „${this.opts.connection.database}“ enthält schon andere Tabellen (${tables.slice(0, 5).join(', ')}). Elysium CMS braucht eine eigene, leere Datenbank.`);
    }
    return true;
  }

  needLock(what: string) {
    if (!this.locked) this.locked = this.lock(0);
    if (!this.locked) throw new Error(`${what} geht nur, wenn kein Elysium CMS mit dieser Datenbank läuft. Bitte zuerst den Server beenden.`);
  }

  /** Nach dem Öffnen: begonnenen Austausch abschließen, leere Datenbank füllen, Migrationen anwenden */
  prepareContent() {
    if (this.empty) {
      const fresh = new Database(':memory:');
      try {
        migrate(fresh);
        this.replaceWith(fresh);
      } finally {
        fresh.close();
      }
      return;
    }
    this.finishInterrupted();
    if (readMeta(this, 'change') !== null) {
      this.needLock('Eine unterbrochene Änderung an Tabellen abschließen');
      this.settleChange();
    }
    this.loadSchema();
    const version = Number(this.query('SELECT MAX(version) AS v FROM schema_migrations')[0]?.v ?? 0);
    if (version >= latestVersion()) return;
    this.needLock('Die Datenbank auf den Stand dieser Version bringen');
    // Umgebaut wird eine SQLite-Kopie: Dort gelten Migrationen ganz oder gar nicht, MySQL kann das bei Tabellen nicht
    this.rebuild((copy) => migrate(copy), `${this.opts.dbFile.replace(/\.sqlite$/, '')}.vor-v${latestVersion()}-mysql.bak.sqlite`);
  }

  /** Einen Austausch zu Ende bringen, den ein Absturz unterbrochen hat */
  finishInterrupted() {
    if (readMeta(this, 'journal') !== null) this.needLock('Einen unterbrochenen Umbau abschließen');
    if (this.locked) finishReplace(this);
  }

  /** Inhalt als SQLite-Datei holen, ändern und zurückschreiben. `keep`: Hier bleibt der Stand davor liegen. */
  private rebuild(change: (copy: Database.Database) => void, keep?: string) {
    const file = `${this.opts.dbFile}.umbau`;
    let kept = keep;
    let copied = false;
    // Jeder Umbau behält seinen eigenen Stand davor – auch wenn eine Kopie von früher daliegt
    for (let i = 2; kept && fs.existsSync(kept); i++) kept = keep!.replace(/\.bak\.sqlite$/, `-${i}.bak.sqlite`);
    // Auch Kopien, die eine Migration neben der Arbeitsdatei anlegt
    const dir = path.dirname(file);
    const clean = () => fs.existsSync(dir) && fs.readdirSync(dir).filter((f) => f.startsWith(path.basename(file))).forEach((f) => fs.rmSync(path.join(dir, f), { force: true }));
    clean();
    try {
      this.exportSync(file);
      if (kept) {
        fs.copyFileSync(file, kept, fs.constants.COPYFILE_EXCL);
        copied = true;
        fs.chmodSync(kept, 0o600);
      }
      const copy = new Database(file);
      try {
        copy.pragma('foreign_keys = ON');
        change(copy);
        this.replaceWith(copy);
      } finally {
        copy.close();
      }
    } catch (err) {
      // Am Inhalt hat sich nichts geändert: Sonst legte jeder weitere Startversuch noch eine volle Kopie ab
      if (kept && copied && !(err instanceof UnfinishedReplace)) fs.rmSync(kept, { force: true });
      throw err;
    } finally {
      clean();
    }
  }

  /** Ersetzt alles durch den Inhalt einer SQLite-Datenbank (Umzug, Zurückspielen) */
  replaceWith(source: Database.Database) {
    if (this.depth) throw new Error('Der Inhalt lässt sich nicht innerhalb einer Transaktion ersetzen.');
    this.needLock('Den Inhalt der Datenbank ersetzen');
    this.text(`CREATE TABLE IF NOT EXISTS ${META} (k VARCHAR(64) PRIMARY KEY, v LONGTEXT NOT NULL) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE ${this.info.binary}`);
    this.stopBackups();
    try {
      replaceContent(this, source);
    } catch (err) {
      if (err instanceof UnfinishedReplace) this.unsettled = 'replace';
      throw err;
    }
    this.loadSchema();
  }

  exportSync(file: string) {
    if (this.depth) throw new Error('Eine Kopie der Datenbank lässt sich nicht innerhalb einer Transaktion anlegen.');
    this.createPrivate(file);
    try {
      this.hold(() => {
        this.text('START TRANSACTION WITH CONSISTENT SNAPSHOT');
        try {
          for (const _ of exportContent(this, file));
        } finally {
          this.text('ROLLBACK');
        }
      });
    } catch (err) {
      // Eine halbe Kopie sähe aus wie eine ganze
      for (const s of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + s, { force: true });
      throw err;
    }
  }

  /** Passwort-Hashes und Schlüssel stehen auch in der Kopie: von Anfang an nur für den eigenen Benutzer lesbar */
  private createPrivate(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '', { mode: 0o600, flag: 'wx' });
  }

  private loadSchema() {
    const twin = new Database(':memory:');
    for (const sql of JSON.parse(readMeta(this, 'schema') ?? '[]') as string[]) twin.exec(sql);
    this.twin.close();
    this.twin = twin;
    this.schemaChanged();
  }
  private schemaChanged() {
    this.schema = readSchema(this.twin);
    this.columns = columnsOf(this.schema);
    this.cache.clear();
  }

  // ---------------------------------------------------------------- Abfragen

  private send(message: Record<string, unknown>, timeout?: number): Reply {
    if (!this.open) throw new TypeError('The database connection is not open');
    if (this.broken) throw this.broken;
    if (this.unsettled === 'replace') this.settleReplace();
    const tx = this.depth ? this.session : this.held;
    const r = this.bridge.call({ ...message, ...(tx !== undefined ? { tx } : {}) }, timeout);
    if (!r.error) return r;
    const { error } = r;
    let err: Error;
    if (error.lost) err = new DatabaseUnavailable(error.message, error.code);
    else if (error.errno === 1406) err = new Database.SqliteError(`Der Wert ist zu lang (${error.message}).`, CODES[1406]!);
    else err = new Database.SqliteError(error.message, CODES[error.errno ?? 0] ?? 'SQLITE_ERROR');
    // Die Transaktion gibt es auf dem Server nicht mehr: Bis sie auch hier beendet ist, darf nichts mehr hinein
    if (this.depth && (error.lost || error.rolledBack)) this.broken = err;
    throw err;
  }

  query(sql: string, params: unknown[] = []) {
    return this.send({ op: 'query', sql, params, retry: !this.depth && this.held === undefined && /^\s*SELECT\b/i.test(sql) }, this.held === undefined ? undefined : LONG).rows ?? [];
  }
  text(sql: string) {
    return this.send({ op: 'text', sql }, LONG).rows ?? [];
  }

  private lookup(sql: string) {
    let entry = this.cache.get(sql);
    if (!entry) {
      // SQLite prüft Schreibweise, Tabellen und Spalten – mit denselben Meldungen wie sonst
      const checked = this.twin.prepare(sql);
      if (this.cache.size > 2000) this.cache.clear();
      entry = { reader: checked.reader, translated: null };
      this.cache.set(sql, entry);
    }
    entry.translated ??= this.checkConflict(sql, translate(sql, this.columns));
    return { reader: entry.reader, translated: entry.translated };
  }

  /** MySQL kennt kein Ziel bei ON CONFLICT(x): Es griffe bei jedem eindeutigen Schlüssel und änderte still eine fremde Zeile */
  private checkConflict(sql: string, t: Translated): Translated {
    if (!t.conflict) return t;
    const { table, target, columns } = t.conflict;
    const found = [...this.schema.values()].find((x) => x.name.toLowerCase() === table);
    if (!found) return t;
    const same = (key: string[]) => key.length === target.length && key.every((c) => target.includes(c.toLowerCase()));
    const reachable = (key: string[]) =>
      key.every((name) => {
        const c = found.columns.find((x) => x.name === name)!;
        return columns.includes(name.toLowerCase()) || (!c.auto && c.default !== null && !/^null$/i.test(c.default));
      });
    const keys = [found.primaryKey, ...found.indexes.filter((i) => i.unique).map((i) => i.columns.map((c) => c.name))].filter((k) => k.length);
    const other = keys.find((k) => !same(k) && reachable(k));
    if (other) throw new UnsupportedSql(`ON CONFLICT(${target.join(', ')}), obwohl auch ${other.join(', ')} eindeutig ist`, sql);
    return t;
  }

  /** @internal für `Statement` */
  execute(sql: string, args: unknown[]): Reply & { reader: boolean } {
    const { reader, translated } = this.lookup(sql);
    const params = bindParams(args, translated.names);
    for (const i of translated.compared) {
      const v = params[i];
      if (typeof v === 'bigint' || (typeof v === 'number' && Number.isFinite(v))) params[i] = String(v);
    }
    try {
      const text = translated.sql.replaceAll('__EL_CI__', this.info.insensitive);
      const r = this.send({ op: 'query', sql: text, params, retry: reader && !this.depth && this.held === undefined });
      return { ...r, reader, changes: translated.upsert ? Math.min(r.changes ?? 0, 1) : r.changes };
    } catch (err) {
      if (translated.ignoreDuplicate && (err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return { id: 0, reader, changes: 0, insertId: 0 };
      throw err;
    }
  }

  /** Fragt nur nach dem Schema? Zusammen mit echten Tabellen ginge es nicht: Im Zwilling sind sie leer */
  private schemaOnly(sql: string): boolean {
    if (!asksSchema(sql)) return false;
    checkPragma(/^\s*PRAGMA\b/i.test(sql) ? sql : '');
    const tokens = tokenize(sql);
    const names = new Set([...this.schema.keys()].map((t) => t.toLowerCase()));
    if (tokens.some((t, i) => t.t !== 'string' && names.has(t.v.toLowerCase()) && /^(FROM|JOIN)$/i.test(tokens[i - 1]?.v ?? ''))) throw new UnsupportedSql('sqlite_master zusammen mit anderen Tabellen', sql);
    return true;
  }

  prepare(sql: string) {
    if (this.schemaOnly(sql)) return this.twin.prepare(sql);
    if (isDdl(sql)) return { reader: false, run: () => (this.exec(sql), { changes: 0, lastInsertRowid: 0 }) };
    this.lookup(sql);
    return new Statement(this, sql);
  }

  exec(sql: string) {
    for (const s of splitStatements(sql)) {
      if (isDdl(s)) this.change(s);
      else if (this.schemaOnly(s)) this.twin.exec(s);
      else if (/^\s*VACUUM\b/i.test(s)) {
        // VACUUM INTO legt eine Kopie an; aufräumen muss InnoDB nicht
        const file = /^\s*VACUUM\s+INTO\s+'((?:[^']|'')+)'\s*$/i.exec(s)?.[1]?.replaceAll("''", "'");
        if (file) this.exportSync(file);
      }
      else this.execute(s, []);
    }
    return this;
  }

  pragma(source: string, options?: Database.PragmaOptions) {
    checkPragma(source);
    return this.twin.pragma(source, options);
  }

  /** Alles darin auf derselben Verbindung: Ein fester Stand oder eine Einstellung der Sitzung gilt sonst plötzlich nicht mehr */
  hold<T>(fn: () => T): T {
    if (this.depth || this.held !== undefined) return fn();
    this.held = this.send({ op: 'text', sql: 'SELECT 1' }).session;
    try {
      return fn();
    } finally {
      this.held = undefined;
    }
  }

  private settleReplace() {
    this.unsettled = null;
    try {
      settleReplace(this);
      this.loadSchema();
    } catch (err) {
      this.unsettled = 'replace';
      throw err instanceof DatabaseUnavailable ? err : new DatabaseUnavailable(`Ein Umbau ist nicht abgeschlossen (${(err as Error).message})`);
    }
  }

  /** Eine Änderung an einer Tabelle ist in MySQL angekommen oder nicht – danach richtet sich das gespeicherte Schema */
  private settleChange(): boolean {
    const raw = readMeta(this, 'change');
    if (raw === null) return false;
    const c = JSON.parse(raw) as { tables: Record<string, string>; schema: string[] };
    const done = Object.entries(c.tables).some(([t, before]) => fingerprint(this, t) !== before);
    this.hold(() => {
      this.text('START TRANSACTION');
      if (done) writeMeta(this, 'schema', JSON.stringify(c.schema));
      this.query(`DELETE FROM ${META} WHERE k = 'change'`);
      this.text('COMMIT');
    });
    return done;
  }

  private stopBackups() {
    for (const b of this.backups) {
      b.interrupted = true;
      b.bridge.close();
    }
  }

  /** Tabellen anlegen und ändern: erst im Zwilling, dann mit dem Unterschied in MySQL */
  private change(sql: string) {
    if (/\bAS\s+(SELECT|WITH)\b/i.test(sql)) throw new UnsupportedSql('CREATE TABLE … AS SELECT', sql);
    if (this.unsettled === 'change') {
      this.settleChange();
      this.loadSchema();
      this.unsettled = null;
    }
    const before = readSchema(this.twin);
    const renames = /^\s*ALTER\s+TABLE\b[\s\S]*\bRENAME\b/i.test(sql);
    this.twin.exec('SAVEPOINT el_change');
    let steps: string[] | null = null;
    let started = false;
    try {
      this.twin.exec(sql);
      const after = readSchema(this.twin);
      checkNames(after.keys(), this.info);
      if (!renames) steps = changeSql(before, after, this.info, newTag);
      if (steps?.length) {
        this.stopBackups();
        // MySQL schließt bei Änderungen an Tabellen die laufende Transaktion ab – das lässt sich nicht verhindern
        if (this.depth) this.text('COMMIT');
        const touched = [...new Set([...before.keys(), ...after.keys()])].filter((t) => JSON.stringify(before.get(t)) !== JSON.stringify(after.get(t)));
        const next = schemaSql(this.twin);
        // Vorher notieren: Nach einem Abbruch lässt sich so feststellen, ob die Änderung angekommen ist
        started = true;
        writeMeta(this, 'change', JSON.stringify({ tables: Object.fromEntries(touched.map((t) => [t, fingerprint(this, t)])), schema: next }));
        for (const s of steps) this.text(s);
        writeMeta(this, 'schema', JSON.stringify(next));
        this.query(`DELETE FROM ${META} WHERE k = 'change'`);
        started = false;
        if (this.depth) {
          this.text('START TRANSACTION');
          for (let d = 2; d <= this.depth; d++) this.text(`SAVEPOINT el_${d}`);
        }
      }
    } catch (err) {
      this.twin.exec('ROLLBACK TO el_change');
      this.twin.exec('RELEASE el_change');
      if (started) {
        this.unsettled = 'change';
        if (!this.depth) {
          let done = false;
          try {
            done = this.settleChange();
            this.loadSchema();
            this.unsettled = null;
          } catch {
            /* Datenbank weg: vor der nächsten Änderung oder beim nächsten Start */
          }
          if (done) return;
        }
      }
      throw err;
    }
    if (steps === null) {
      this.twin.exec('ROLLBACK TO el_change');
      this.twin.exec('RELEASE el_change');
      if (this.depth) throw new UnsupportedSql('dieser Umbau innerhalb einer Transaktion', sql);
      this.rebuild((copy) => copy.exec(sql));
      return;
    }
    this.twin.exec('RELEASE el_change');
    if (steps.length) this.schemaChanged();
  }

  // ---------------------------------------------------------------- Transaktionen

  get inTransaction() {
    return this.depth > 0;
  }

  transaction<A extends unknown[], R>(fn: (...args: A) => R) {
    const db = this;
    const wrapped = function (this: unknown, ...args: A): R {
      const outer = db.depth === 0;
      const point = `el_${db.depth + 1}`;
      if (outer) db.session = db.send({ op: 'text', sql: 'START TRANSACTION' }).session;
      else db.send({ op: 'text', sql: `SAVEPOINT ${point}` });
      db.depth++;
      let result: R;
      try {
        result = fn.apply(this, args);
        if (result instanceof Promise) throw new TypeError('Transaction function cannot return a promise');
        // Eine abgebrochene Transaktion darf nicht als gelungen gelten, auch wenn der Fehler unterwegs abgefangen wurde
        if (db.broken) throw db.broken;
        db.send({ op: 'text', sql: outer ? 'COMMIT' : `RELEASE SAVEPOINT ${point}` });
      } catch (err) {
        if (!db.broken) {
          try {
            db.send({ op: 'text', sql: outer ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${point}` });
          } catch {
            /* Verbindung weg: Der Server verwirft die Transaktion selbst */
          }
        }
        throw err;
      } finally {
        db.depth--;
        if (outer) {
          db.broken = null;
          db.session = undefined;
        }
      }
      return result;
    };
    return Object.assign(wrapped, { default: wrapped, deferred: wrapped, immediate: wrapped, exclusive: wrapped, database: db });
  }

  // ---------------------------------------------------------------- Sicherung, Ende

  /** Wie bei better-sqlite3: schreibt den jetzigen Stand in eine SQLite-Datei, während der Server weiterläuft */
  async backup(file: string) {
    for (let attempt = 1; ; attempt++) {
      // Eigene Verbindung mit einem festen Stand – Änderungen währenddessen kommen nicht halb hinein
      const run = { interrupted: false, bridge: new Bridge(this.opts.connection) };
      this.backups.add(run);
      try {
        await this.backupOnce(run.bridge, file);
        return { totalPages: 0, remainingPages: 0 };
      } catch (err) {
        fs.rmSync(file, { force: true });
        // Eine Tabelle wurde geändert: Das ging vor, die Sicherung beginnt von vorn
        if (!run.interrupted || attempt >= 5 || !this.open) throw err;
      } finally {
        this.backups.delete(run);
        run.bridge.close();
      }
    }
  }

  private async backupOnce(bridge: Bridge, file: string) {
    const call = (message: Record<string, unknown>) => {
      const r = bridge.call(message, 60_000);
      if (r.error) throw r.error.lost ? new DatabaseUnavailable(r.error.message, r.error.code) : new Error(r.error.message);
      return r;
    };
    fs.rmSync(file, { force: true });
    const { info } = call({ op: 'connect' });
    const { session } = call({ op: 'text', sql: 'START TRANSACTION WITH CONSISTENT SNAPSHOT' });
    const sql: Sql = {
      info: info!,
      query: (s, params = []) => call({ op: 'query', sql: s, params, tx: session }).rows ?? [],
      text: (s) => call({ op: 'text', sql: s, tx: session }).rows ?? [],
    };
    this.createPrivate(file);
    for (const _ of exportContent(sql, file)) await new Promise((r) => setImmediate(r));
  }

  close() {
    if (!this.open) return this;
    this.stopBackups();
    this.open = false;
    this.bridge.close();
    this.twin.close();
    return this;
  }
}

/** Parameter wie better-sqlite3 annehmen: einzeln, als Liste oder – bei Namen – als Objekt */
function bindParams(args: unknown[], names: string[] | null): unknown[] {
  let values: unknown[];
  if (names) {
    const source = Object.assign({}, ...args) as Record<string, unknown>;
    values = names.map((n) => {
      if (!(n in source)) throw new RangeError(`Missing named parameter "${n}"`);
      return source[n];
    });
  } else values = args.flat();
  return values.map((v) => {
    if (v === undefined) return null;
    if (v === null || typeof v === 'string' || typeof v === 'bigint' || ArrayBuffer.isView(v)) return v;
    if (typeof v === 'number') return Number.isNaN(v) ? null : v;
    throw new TypeError('SQLite3 can only bind numbers, strings, bigints, buffers, and null');
  });
}

class Statement {
  private mode: 'object' | 'pluck' | 'raw' = 'object';
  private bound: unknown[] = [];
  readonly reader: boolean;
  constructor(
    readonly database: MysqlDatabase,
    readonly source: string,
  ) {
    this.reader = /^\s*(SELECT|WITH)\b/i.test(source);
  }
  private shape = (source: Record<string, unknown>) => {
    const row = source;
    // Zwischen den Threads wird aus Buffer ein Uint8Array
    for (const k in row) if (row[k] instanceof Uint8Array && !Buffer.isBuffer(row[k])) row[k] = Buffer.from((row[k] as Uint8Array).buffer, (row[k] as Uint8Array).byteOffset, (row[k] as Uint8Array).byteLength);
    return this.mode === 'object' ? row : this.mode === 'pluck' ? Object.values(row)[0] : Object.values(row);
  };
  run(...args: unknown[]) {
    const r = this.database.execute(this.source, [...this.bound, ...args]);
    if (r.reader) throw new TypeError('This statement returns data. Use get(), all(), or iterate() instead');
    return { changes: r.changes ?? 0, lastInsertRowid: r.insertId ?? 0 };
  }
  all(...args: unknown[]) {
    const r = this.database.execute(this.source, [...this.bound, ...args]);
    if (!r.reader) throw new TypeError('This statement does not return data. Use run() instead');
    return (r.rows ?? []).map(this.shape);
  }
  get(...args: unknown[]) {
    return this.all(...args)[0];
  }
  iterate(...args: unknown[]) {
    return this.all(...args)[Symbol.iterator]();
  }
  bind(...args: unknown[]) {
    this.bound = args;
    return this;
  }
  pluck(on = true) {
    this.mode = on ? 'pluck' : 'object';
    return this;
  }
  raw(on = true) {
    this.mode = on ? 'raw' : 'object';
    return this;
  }
}
