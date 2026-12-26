import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import type { ServerInfo } from './bridge';
import { columnsOf, createTableSql, readSchema, schemaSql, type Table } from './schema';

/**
 * Den gesamten Inhalt lesen (MySQL → SQLite-Datei) und ersetzen (SQLite → MySQL).
 *
 * Sicherungen, Umzüge, Migrationen und das Zurückspielen benutzen alle diese beiden Wege. Ersetzt wird nie an Ort und
 * Stelle: Die neuen Tabellen entstehen daneben, werden Zeile für Zeile verglichen und dann in einem Schritt umbenannt.
 */

export interface Sql {
  info: ServerInfo;
  /** Abfrage mit Parametern, SQL schon für MySQL */
  query(sql: string, params?: unknown[]): Record<string, unknown>[];
  /** Anweisung ohne Parameter und ohne Zeitlimit (Tabellen anlegen, umbenennen …) */
  text(sql: string): Record<string, unknown>[];
  /** Alles darin läuft auf ein und derselben Verbindung – bricht sie ab, schlägt es fehl, statt auf einer neuen weiterzulaufen */
  hold?<T>(fn: () => T): T;
}

/** Interne Tabelle: Schema (als SQLite-SQL) und der Stand eines begonnenen Austauschs */
export const META = 'elysium_meta';

const quote = (n: string) => `"${n.replaceAll('"', '""')}"`;
export const newTag = () => crypto.randomBytes(4).toString('hex');

export const readMeta = (db: Sql, key: string): string | null => (db.query(`SELECT v FROM ${META} WHERE k = ?`, [key])[0]?.v as string | undefined) ?? null;
export const writeMeta = (db: Sql, key: string, value: string) => void db.query(`INSERT INTO ${META} (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)`, [key, value]);

/** Kennzeichen aller Umbauten, von denen noch Tabellen daneben liegen können. Nur sie werden aufgeräumt – keine fremden, die zufällig ähnlich heißen. */
const sideTags = (db: Sql): string[] => JSON.parse(readMeta(db, 'side') ?? '[]') as string[];

export const tablesOf = (db: Sql): string[] =>
  db.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'").map((r) => String(r.name));

/** Prüfsumme über alle Zeilen einer Tabelle – unabhängig von ihrer Reihenfolge */
class RowSum {
  count = 0;
  private sum = 0n;
  add(values: unknown[]) {
    const text = JSON.stringify(values.map((v) => (ArrayBuffer.isView(v) ? ['b', Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64')] : typeof v === 'bigint' ? Number(v) : v)));
    this.sum = BigInt.asUintN(64, this.sum + crypto.createHash('sha256').update(text).digest().readBigUInt64LE());
    this.count++;
  }
  equals(other: RowSum) {
    return this.count === other.count && this.sum === other.sum;
  }
}

const CHUNK_BYTES = 1_000_000;

/** Alle Zeilen einer MySQL-Tabelle in Portionen */
function* readRows(db: Sql, table: Table, from: string): Generator<unknown[][]> {
  const names = table.columns.map((c) => c.name);
  const select = `SELECT ${names.map(quote).join(', ')} FROM ${quote(from)}`;
  const toArrays = (rows: Record<string, unknown>[]) => rows.map((r) => names.map((n) => r[n]));
  const key = table.primaryKey.length === 1 && table.columns.find((c) => c.name === table.primaryKey[0])!.type === 'BIGINT' ? table.primaryKey[0]! : null;
  const order = table.primaryKey.map(quote).join(', ');
  if (!order) {
    yield toArrays(db.query(select));
    return;
  }
  let limit = 50;
  let last: unknown = null;
  for (let offset = 0; ; ) {
    const rows = key
      ? db.query(`${select}${last === null ? '' : ` WHERE ${quote(key)} > ?`} ORDER BY ${order} LIMIT ?`, last === null ? [limit] : [last, limit])
      : db.query(`${select} ORDER BY ${order} LIMIT ? OFFSET ?`, [limit, offset]);
    if (rows.length) yield toArrays(rows);
    if (rows.length < limit) return;
    offset += rows.length;
    if (key) last = rows.at(-1)![key];
    // Große Zeilen (Seitenversionen) in kleinen, kleine in großen Portionen
    const bytes = rows.reduce((n, r) => n + Object.values(r).reduce<number>((m, v) => m + (typeof v === 'string' ? v.length : 8), 0), 0) / rows.length;
    limit = Math.min(Math.max(Math.floor(CHUNK_BYTES / Math.max(bytes, 1)), 5), 2000);
  }
}

/** Schreibt den Inhalt in eine leere SQLite-Datenbank. Macht nach jeder Portion Pause (`yield`), damit der Server weiter antworten kann. */
export function* exportContent(db: Sql, file: string): Generator<void> {
  const sql = JSON.parse(readMeta(db, 'schema') ?? '[]') as string[];
  const out = new Database(file);
  try {
    out.pragma('journal_mode = DELETE');
    out.pragma('synchronous = OFF');
    out.pragma('foreign_keys = OFF');
    const isTable = (s: string) => /^\s*CREATE\s+TABLE/i.test(s);
    for (const s of sql.filter(isTable)) out.exec(s);
    const next = new Map(
      db.query('SELECT TABLE_NAME AS name, AUTO_INCREMENT AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND AUTO_INCREMENT IS NOT NULL').map((r) => [String(r.name), Number(r.n)]),
    );
    for (const table of readSchema(out).values()) {
      const insert = out.prepare(`INSERT INTO ${quote(table.name)} (${table.columns.map((c) => quote(c.name)).join(', ')}) VALUES (${table.columns.map(() => '?').join(', ')})`);
      let count = 0;
      for (const rows of readRows(db, table, table.name)) {
        out.transaction(() => rows.forEach((r) => insert.run(...r)))();
        count += rows.length;
        yield;
      }
      const expected = Number(db.query(`SELECT COUNT(*) AS n FROM ${quote(table.name)}`)[0]!.n);
      if (count !== expected) throw new Error(`Tabelle „${table.name}“: ${expected} Zeilen erwartet, ${count} gelesen.`);
      // IDs gelöschter Zeilen werden nie neu vergeben – auch nicht nach einem Umzug
      const seq = (next.get(table.name) ?? 1) - 1;
      if (/\bAUTOINCREMENT\b/i.test(table.sql) && seq > 0) {
        out.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(table.name);
        out.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(table.name, seq);
      }
    }
    for (const s of sql.filter((x) => !isTable(x))) out.exec(s);
    const broken = out.pragma('foreign_key_check') as unknown[];
    if (broken.length) throw new Error(`Verweise zwischen Tabellen sind verletzt (${JSON.stringify(broken.slice(0, 3))}).`);
    out.pragma('synchronous = FULL');
    out.pragma('journal_mode = WAL');
  } finally {
    out.close();
  }
}

interface Journal {
  tag: string;
  tables: string[];
  old: string[];
  schema: string[];
}

/** Ein begonnener Austausch ließ sich weder abschließen noch zurücknehmen – bis das gelingt, darf nichts gelesen oder geändert werden */
export class UnfinishedReplace extends Error {}

const hold = <T>(db: Sql, fn: () => T): T => (db.hold ? db.hold(fn) : fn());

function withoutForeignKeys<T>(db: Sql, fn: () => T): T {
  db.text('SET SESSION foreign_key_checks = 0');
  try {
    return fn();
  } finally {
    db.text('SET SESSION foreign_key_checks = 1');
  }
}

/** Die Tabellen, die Elysium CMS und seine Extensions angelegt haben. Andere in derselben Datenbank gehen uns nichts an. */
function ownTables(db: Sql): string[] {
  const twin = new Database(':memory:');
  try {
    for (const sql of JSON.parse(readMeta(db, 'schema') ?? '[]') as string[]) twin.exec(sql);
    return [...readSchema(twin).keys()];
  } finally {
    twin.close();
  }
}

/** Ersetzt den gesamten Inhalt durch den einer SQLite-Datenbank */
export function replaceContent(db: Sql, source: Database.Database) {
  const broken = source.pragma('foreign_key_check') as unknown[];
  if (broken.length) throw new Error(`In der Ausgangsdatenbank sind Verweise zwischen Tabellen verletzt (${JSON.stringify(broken.slice(0, 3))}) – nichts geändert.`);
  const schema = readSchema(source);
  checkNames(schema.keys(), db.info);
  const columns = columnsOf(schema);
  const tag = newTag();
  const have = new Set(tablesOf(db));
  const old = ownTables(db).filter((t) => have.has(t));
  const foreign = [...schema.keys()].find((t) => have.has(t) && !old.includes(t));
  if (foreign) throw new Error(`Die Tabelle „${foreign}“ in der Datenbank gehört nicht zu Elysium CMS, wird aber gebraucht – nichts geändert.`);
  const side = (t: string) => `n${tag}_${t}`;
  writeMeta(db, 'side', JSON.stringify([...sideTags(db), tag]));
  try {
    hold(db, () => {
      withoutForeignKeys(db, () => {
        let n = 0;
        for (const t of schema.values()) db.text(createTableSql(t, db.info, columns, `${tag}_${n++}`, `n${tag}_`, nextId(source, t)));
        for (const t of schema.values()) copyTable(db, source, t, side(t.name));
        const journal: Journal = { tag, tables: [...schema.keys()], old, schema: schemaSql(source) };
        writeMeta(db, 'journal', JSON.stringify(journal));
      });
      finishReplace(db);
    });
  } catch (err) {
    // Auch wenn nur die Antwort verloren ging: Nachsehen, was wirklich gilt, statt es anzunehmen
    let done: boolean;
    try {
      done = settleReplace(db, tag);
    } catch {
      throw new UnfinishedReplace((err as Error).message, { cause: err });
    }
    if (!done) throw err;
  }
}

/** Nach einem Fehler: Ist schon umbenannt, wird abgeschlossen (true) – sonst gilt weiter der bisherige Stand (false) */
export function settleReplace(db: Sql, tag?: string): boolean {
  return hold(db, () => {
    const j = readJournal(db);
    if (!j) {
      // Kein Eintrag: nie so weit gekommen – oder schon fertig, dann fehlte höchstens das Aufräumen
      dropSideTables(db);
      return tag !== undefined && readMeta(db, 'replaced') === tag;
    }
    if (renamed(db, j)) {
      finishReplace(db);
      return true;
    }
    // Erst den Eintrag löschen: Bliebe er ohne die neuen Tabellen stehen, hielte der nächste Start sie für übernommen
    db.query(`DELETE FROM ${META} WHERE k = 'journal'`);
    dropSideTables(db);
    return false;
  });
}

const readJournal = (db: Sql): Journal | null => JSON.parse(readMeta(db, 'journal') ?? 'null') as Journal | null;

/** Hat das Umbenennen begonnen? */
function renamed(db: Sql, j: Journal): boolean {
  const have = new Set(tablesOf(db));
  return j.old.some((t) => have.has(`o${j.tag}_${t}`)) || (j.old.length === 0 && j.tables.some((t) => have.has(t)));
}

/** Manche Server speichern Tabellennamen klein – dann fänden wir „Ext_Foo“ nicht wieder */
export function checkNames(names: Iterable<string>, info: ServerInfo) {
  if (!info.lowercase) return;
  for (const n of names) if (n !== n.toLowerCase()) throw new Error(`Dieser Datenbankserver speichert Tabellennamen nur in Kleinbuchstaben (lower_case_table_names = 1) – die Tabelle „${n}“ geht hier nicht.`);
}

function copyTable(db: Sql, source: Database.Database, t: Table, to: string) {
  const names = t.columns.map((c) => quote(c.name)).join(', ');
  const tuple = `(${t.columns.map(() => '?').join(', ')})`;
  const maxBytes = Math.min(CHUNK_BYTES, db.info.maxPacket / 4);
  const before = new RowSum();
  let batch: unknown[][] = [];
  let bytes = 0;
  const flush = () => {
    if (!batch.length) return;
    try {
      db.query(`INSERT INTO ${quote(to)} (${names}) VALUES ${batch.map(() => tuple).join(', ')}`, batch.flat());
    } catch (err) {
      throw new Error(`Tabelle „${t.name}“ lässt sich nicht übernehmen: ${(err as Error).message}`, { cause: err });
    }
    batch = [];
    bytes = 0;
  };
  db.text('START TRANSACTION');
  try {
    for (const row of source.prepare(`SELECT ${names} FROM ${quote(t.name)}`).raw().iterate() as IterableIterator<unknown[]>) {
      const size = row.reduce<number>((n, v) => n + (typeof v === 'string' ? Buffer.byteLength(v) : ArrayBuffer.isView(v) ? v.byteLength : 9), 0);
      if (size + 1000 > db.info.maxPacket) {
        throw new Error(`Tabelle „${t.name}“ enthält eine Zeile mit ${Math.ceil(size / 1e6)} MB, der Datenbankserver nimmt höchstens ${Math.floor(db.info.maxPacket / 1e6)} MB an (max_allowed_packet erhöhen).`);
      }
      if (batch.length && (bytes + size > maxBytes || batch.length >= 200 || (batch.length + 1) * t.columns.length > 5000)) flush();
      batch.push(row);
      bytes += size;
      before.add(row);
    }
    flush();
    db.text('COMMIT');
  } catch (err) {
    db.text('ROLLBACK');
    throw err;
  }
  const after = new RowSum();
  for (const rows of readRows(db, t, to)) for (const r of rows) after.add(r);
  if (!before.equals(after)) throw new Error(`Tabelle „${t.name}“ kam nicht unverändert an (${before.count} Zeilen gelesen, ${after.count} geschrieben) – nichts geändert.`);
}

/** Nächste freie ID – auch die gelöschter Zeilen werden nie neu vergeben */
function nextId(source: Database.Database, t: Table): number {
  const auto = t.columns.find((c) => c.auto);
  if (!auto) return 1;
  const max = Number((source.prepare(`SELECT MAX(${quote(auto.name)}) AS n FROM ${quote(t.name)}`).get() as { n: number | null }).n ?? 0);
  const seq = /\bAUTOINCREMENT\b/i.test(t.sql) ? Number((source.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(t.name) as { seq: number } | undefined)?.seq ?? 0) : 0;
  return Math.max(max, seq, 0) + 1;
}

/** Bringt einen begonnenen Austausch zu Ende – beliebig oft wiederholbar, auch nach einem Absturz mittendrin */
export function finishReplace(db: Sql) {
  hold(db, () => {
    const j = readJournal(db);
    if (j) {
      const have = new Set(tablesOf(db));
      const [next, prev] = [(t: string) => `n${j.tag}_${t}`, (t: string) => `o${j.tag}_${t}`];
      // Jede neue Tabelle muss noch bereitstehen oder schon an ihrem Platz sein
      const missing = j.tables.filter((t) => !have.has(next(t)) && !(have.has(t) && (!j.old.includes(t) || have.has(prev(t)))));
      if (missing.length) {
        if (renamed(db, j)) throw new Error(`Ein unterbrochener Umbau der Datenbank lässt sich nicht abschließen – es fehlen Tabellen (${missing.slice(0, 5).join(', ')}). Bitte eine Sicherung zurückspielen.`);
        // Noch nichts umbenannt: Der bisherige Stand ist vollständig
        settleReplace(db);
        return;
      }
      const renames: string[] = [];
      for (const t of j.old) if (have.has(t) && !have.has(prev(t)) && (!j.tables.includes(t) || have.has(next(t)))) renames.push(`${quote(t)} TO ${quote(prev(t))}`);
      for (const t of j.tables) if (have.has(next(t))) renames.push(`${quote(next(t))} TO ${quote(t)}`);
      if (renames.length) withoutForeignKeys(db, () => db.text(`RENAME TABLE ${renames.join(', ')}`));
      db.text('START TRANSACTION');
      writeMeta(db, 'schema', JSON.stringify(j.schema));
      writeMeta(db, 'replaced', j.tag);
      // Auch eine unterbrochene Änderung an einer Tabelle: Sie galt dem bisherigen Inhalt
      db.query(`DELETE FROM ${META} WHERE k IN ('journal', 'change')`);
      db.text('COMMIT');
    }
    dropSideTables(db);
  });
}

/** Reste wegräumen: die bisherigen Tabellen nach dem Austausch oder halb aufgebaute nach einem Abbruch */
function dropSideTables(db: Sql) {
  const tags = sideTags(db);
  if (!tags.length) return;
  const rest = tablesOf(db).filter((t) => tags.some((tag) => t.startsWith(`n${tag}_`) || t.startsWith(`o${tag}_`)));
  if (rest.length) withoutForeignKeys(db, () => db.text(`DROP TABLE ${rest.map(quote).join(', ')}`));
  db.query(`DELETE FROM ${META} WHERE k = 'side'`);
}

/** Aufbau einer Tabelle als Text ('' = gibt es nicht) – zeigt, ob eine Änderung angekommen ist */
export const fingerprint = (db: Sql, table: string): string => {
  const cols = db.query('SELECT COLUMN_NAME AS n, COLUMN_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION', [table]);
  const keys = db.query('SELECT INDEX_NAME AS i, COLUMN_NAME AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY INDEX_NAME, SEQ_IN_INDEX', [table]);
  return cols.length ? crypto.createHash('sha256').update(JSON.stringify([cols.map(Object.values), keys.map(Object.values)])).digest('hex') : '';
};
