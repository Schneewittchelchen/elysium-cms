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
}

/** Interne Tabelle: Schema (als SQLite-SQL) und der Stand eines begonnenen Austauschs */
export const META = 'elysium_meta';
const SIDE = /^[no][0-9a-f]{8}_/;

const quote = (n: string) => `"${n.replaceAll('"', '""')}"`;
export const newTag = () => crypto.randomBytes(4).toString('hex');

export const readMeta = (db: Sql, key: string): string | null => (db.query(`SELECT v FROM ${META} WHERE k = ?`, [key])[0]?.v as string | undefined) ?? null;
export const writeMeta = (db: Sql, key: string, value: string) => void db.query(`INSERT INTO ${META} (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)`, [key, value]);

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

/** Ersetzt den gesamten Inhalt durch den einer SQLite-Datenbank */
export function replaceContent(db: Sql, source: Database.Database) {
  const broken = source.pragma('foreign_key_check') as unknown[];
  if (broken.length) throw new Error(`In der Ausgangsdatenbank sind Verweise zwischen Tabellen verletzt (${JSON.stringify(broken.slice(0, 3))}) – nichts geändert.`);
  const schema = readSchema(source);
  const columns = columnsOf(schema);
  const tag = newTag();
  const old = tablesOf(db).filter((t) => t !== META && !SIDE.test(t));
  const side = (t: string) => `n${tag}_${t}`;
  try {
    db.text('SET SESSION foreign_key_checks = 0');
    let n = 0;
    for (const t of schema.values()) db.text(createTableSql(t, db.info, columns, `${tag}_${n++}`, `n${tag}_`, nextId(source, t)));
    for (const t of schema.values()) copyTable(db, source, t, side(t.name));
    const journal: Journal = { tag, tables: [...schema.keys()], old, schema: schemaSql(source) };
    writeMeta(db, 'journal', JSON.stringify(journal));
  } catch (err) {
    dropSideTables(db);
    throw err;
  }
  finishReplace(db);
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
  const raw = readMeta(db, 'journal');
  if (raw) {
    const j = JSON.parse(raw) as Journal;
    db.text('SET SESSION foreign_key_checks = 0');
    const have = new Set(tablesOf(db));
    const renames: string[] = [];
    for (const t of j.old) if (have.has(t) && !have.has(`o${j.tag}_${t}`) && (!j.tables.includes(t) || have.has(`n${j.tag}_${t}`))) renames.push(`${quote(t)} TO ${quote(`o${j.tag}_${t}`)}`);
    for (const t of j.tables) if (have.has(`n${j.tag}_${t}`)) renames.push(`${quote(`n${j.tag}_${t}`)} TO ${quote(t)}`);
    if (renames.length) db.text(`RENAME TABLE ${renames.join(', ')}`);
    db.text('START TRANSACTION');
    writeMeta(db, 'schema', JSON.stringify(j.schema));
    db.query(`DELETE FROM ${META} WHERE k = 'journal'`);
    db.text('COMMIT');
  }
  dropSideTables(db);
}

/** Reste wegräumen: die bisherigen Tabellen nach dem Austausch oder halb aufgebaute nach einem Abbruch */
function dropSideTables(db: Sql) {
  db.text('SET SESSION foreign_key_checks = 0');
  const rest = tablesOf(db).filter((t) => SIDE.test(t));
  if (rest.length) db.text(`DROP TABLE ${rest.map(quote).join(', ')}`);
  db.text('SET SESSION foreign_key_checks = 1');
}
