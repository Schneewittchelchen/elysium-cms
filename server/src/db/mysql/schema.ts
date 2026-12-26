import type Database from 'better-sqlite3';
import type { ServerInfo } from './bridge';
import { fold, FOLDED, tokenize, translateExpression, UnsupportedSql, type Columns } from './translate';

/**
 * Das Schema steht weiter als SQLite-SQL fest (Migrationen, Extensions). Ein leeres SQLite im Speicher – der „Zwilling“ –
 * führt es aus, und aus dem Ergebnis entstehen hier die Tabellen für MySQL. So gibt es nur eine Quelle.
 */

export interface Column {
  name: string;
  /** MySQL-Typ, z. B. BIGINT, LONGTEXT, VARCHAR(500) */
  type: string;
  notNull: boolean;
  default: string | null;
  nocase: boolean;
  auto: boolean;
}
interface Index {
  name: string;
  unique: boolean;
  columns: { name: string; nocase: boolean; desc: boolean }[];
}
interface ForeignKey {
  columns: string[];
  table: string;
  to: string[];
  onDelete: string;
  onUpdate: string;
}
export interface Table {
  name: string;
  sql: string;
  columns: Column[];
  primaryKey: string[];
  indexes: Index[];
  foreignKeys: ForeignKey[];
  checks: string[];
}
export type Schema = Map<string, Table>;

const quote = (n: string) => `"${n.replaceAll('"', '""')}"`;
const list = (names: string[]) => names.map(quote).join(', ');

/** InnoDB erlaubt 3072 Bytes je Schlüssel = 768 Zeichen. Spalten mit bekannt kurzen Werten überlassen den Rest den anderen. */
const KEY_CHARS = 768;
const SHORT: Record<string, number> = { day: 32, lang: 32, kind: 64, visitor: 64, type: 64, status: 64 };

function baseType(declared: string, table: string, column: string): string {
  const t = declared.toUpperCase();
  if (t.includes('INT') || t === 'BOOLEAN' || t === 'BOOL') return 'BIGINT';
  if (/CHAR|CLOB|TEXT|JSON|DATE|TIME/.test(t)) return 'LONGTEXT';
  if (t.includes('BLOB')) return 'LONGBLOB';
  if (/REAL|FLOA|DOUB|NUMERIC|DECIMAL/.test(t)) return 'DOUBLE';
  throw new UnsupportedSql(`Spalte ohne bekannten Typ: ${table}.${column} ${declared || '(ohne Angabe)'}`, `CREATE TABLE ${table}`);
}

export function readSchema(twin: Database.Database): Schema {
  const master = twin.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all() as { type: string; name: string; tbl_name: string; sql: string | null }[];
  const out: Schema = new Map();
  for (const m of master) {
    if (m.type === 'trigger' || m.type === 'view') throw new UnsupportedSql(m.type === 'view' ? 'Views' : 'Trigger', m.sql ?? m.name);
    if (m.type !== 'table') continue;
    const sql = m.sql!;
    if (/^\s*CREATE\s+VIRTUAL/i.test(sql)) throw new UnsupportedSql('virtuelle Tabellen', sql);
    if (/\bDEFERRABLE\b/i.test(sql)) throw new UnsupportedSql('DEFERRABLE', sql);
    const pragma = <T>(name: string, arg = m.name) => twin.pragma(`${name}(${quote(arg)})`) as T[];
    const info = pragma<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number; hidden: number }>('table_xinfo');
    if (info.some((c) => c.hidden)) throw new UnsupportedSql('berechnete Spalten', sql);
    const primaryKey = info.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    const auto = primaryKey.length === 1 && info.find((c) => c.name === primaryKey[0])!.type.toUpperCase() === 'INTEGER';

    const indexes: Index[] = [];
    for (const ix of pragma<{ name: string; unique: number; origin: string; partial: number }>('index_list')) {
      const cols = pragma<{ cid: number; name: string | null; desc: number; coll: string; key: number }>('index_xinfo', ix.name).filter((c) => c.key);
      if (ix.origin === 'pk') continue;
      if (ix.partial || cols.some((c) => c.name === null)) {
        // Ein gewöhnlicher Index macht nur schneller; ein eindeutiger ist eine Regel
        if (ix.unique) throw new UnsupportedSql('eindeutiger Index mit Bedingung oder Ausdruck', sql);
        continue;
      }
      indexes.push({ name: ix.name, unique: !!ix.unique, columns: cols.map((c) => ({ name: c.name!, nocase: c.coll.toUpperCase() === 'NOCASE', desc: !!c.desc })) });
    }
    indexes.sort((a, b) => a.name.localeCompare(b.name));

    const fks = new Map<number, ForeignKey>();
    for (const f of pragma<{ id: number; seq: number; table: string; from: string; to: string | null; on_update: string; on_delete: string }>('foreign_key_list')) {
      const fk = fks.get(f.id) ?? { columns: [], table: f.table, to: [], onDelete: f.on_delete, onUpdate: f.on_update };
      fk.columns.push(f.from);
      fk.to.push(f.to ?? 'id');
      if ([f.on_delete, f.on_update].includes('SET DEFAULT')) throw new UnsupportedSql('SET DEFAULT', sql);
      fks.set(f.id, fk);
    }

    // Länge der Textspalten, die in einem eindeutigen Schlüssel stehen
    const lengths = new Map<string, number>();
    const textColumn = (name: string) => baseType(info.find((c) => c.name === name)!.type, m.name, name) === 'LONGTEXT';
    const keys = [primaryKey, ...indexes.filter((i) => i.unique).map((i) => i.columns.map((c) => c.name)), ...[...fks.values()].map((f) => f.columns)];
    for (const key of keys) {
      const texts = key.filter(textColumn);
      const free = texts.filter((c) => !SHORT[c]);
      const rest = KEY_CHARS - (key.length - texts.length) * 2 - texts.reduce((n, c) => n + (SHORT[c] ?? 0), 0);
      for (const c of texts) lengths.set(c, Math.min(lengths.get(c) ?? KEY_CHARS, texts.length > 1 && SHORT[c] ? SHORT[c]! : Math.floor(rest / Math.max(free.length, 1)) || KEY_CHARS));
    }

    const nocase = (column: string): boolean => {
      if (!/\bNOCASE\b/i.test(sql)) return false;
      // SQLite nennt die Sortierung einer Spalte nur über einen Index
      twin.exec('SAVEPOINT el_probe');
      try {
        twin.exec(`CREATE INDEX el_probe_ix ON ${quote(m.name)} (${quote(column)})`);
        return (twin.pragma('index_xinfo(el_probe_ix)') as { key: number; coll: string }[]).some((c) => c.key && c.coll.toUpperCase() === 'NOCASE');
      } finally {
        twin.exec('ROLLBACK TO el_probe');
        twin.exec('RELEASE el_probe');
      }
    };

    out.set(m.name, {
      name: m.name,
      sql,
      primaryKey,
      indexes,
      foreignKeys: [...fks.values()],
      checks: readChecks(sql),
      columns: info.map((c) => ({
        name: c.name,
        type: lengths.has(c.name) ? `VARCHAR(${lengths.get(c.name)})` : baseType(c.type, m.name, c.name),
        notNull: !!c.notnull || !!c.pk,
        default: c.dflt_value,
        nocase: nocase(c.name),
        auto: auto && c.name === primaryKey[0],
      })),
    });
  }
  return out;
}

function readChecks(sql: string): string[] {
  const tokens = tokenize(sql);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]!.t !== 'word' || tokens[i]!.v.toUpperCase() !== 'CHECK') continue;
    let depth = 0;
    const body: string[] = [];
    do {
      const t = tokens[++i]!;
      if (t.t === 'op' && t.v === '(') depth++;
      if (t.t === 'op' && t.v === ')') depth--;
      body.push(t.t === 'name' ? quote(t.v) : t.v);
    } while (depth > 0);
    out.push(body.join(' '));
  }
  return out;
}

export const columnsOf = (schema: Schema): Columns => new Map([...schema].map(([name, t]) => [name.toLowerCase(), new Map(t.columns.map((c) => [c.name.toLowerCase(), c.nocase]))]));

/** Die Anweisungen, mit denen SQLite dasselbe Schema wieder anlegt */
export const schemaSql = (twin: Database.Database): string[] =>
  (twin.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'table' DESC, rowid").all() as { sql: string }[]).map((r) => r.sql);

/** MySQL 8 speichert Texte in Vorgaben und Prüfungen mit \-Schreibweise und liest sie unter NO_BACKSLASH_ESCAPES falsch zurück – als Bytes bleiben sie, wie sie sind */
const bytes = (sql: string, server: ServerInfo) => (server.mariadb ? sql : sql.replace(/'((?:[^']|'')*)'/g, (all, v: string) => (/['\\\x00-\x1f]/.test(v) ? `CONVERT(UNHEX('${Buffer.from(v.replaceAll("''", "'"), 'utf8').toString('hex')}') USING utf8mb4)` : all)));

function columnSql(c: Column, server: ServerInfo): string[] {
  const parts = [quote(c.name), c.type];
  if (c.notNull) parts.push('NOT NULL');
  if (c.auto) parts.push('AUTO_INCREMENT');
  if (c.default !== null) {
    if (!/^(?:[+-]?\d+(?:\.\d+)?|'(?:[^']|'')*'|NULL|CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME)$/i.test(c.default)) throw new UnsupportedSql('Vorgabewert', `${c.name} DEFAULT ${c.default}`);
    parts.push(`DEFAULT (${bytes(c.default, server)})`);
  }
  const out = [parts.join(' ')];
  if (c.nocase) out.push(`${quote(c.name + FOLDED)} ${c.type === 'LONGTEXT' ? 'LONGTEXT' : c.type} GENERATED ALWAYS AS (${fold(quote(c.name))}) STORED INVISIBLE`);
  return out;
}

function indexSql(t: Table, ix: Index): string {
  const cols = ix.columns.map((c) => {
    const type = t.columns.find((x) => x.name === c.name)!.type;
    const prefix = type === 'LONGTEXT' || type === 'LONGBLOB' ? '(191)' : '';
    return `${quote(c.nocase ? c.name + FOLDED : c.name)}${prefix}${c.desc ? ' DESC' : ''}`;
  });
  return `${ix.unique ? 'UNIQUE ' : ''}KEY ${quote(ix.name.slice(0, 64))} (${cols.join(', ')})`;
}

const foreignKeySql = (fk: ForeignKey, name: string, prefix: string) =>
  `CONSTRAINT ${quote(name)} FOREIGN KEY (${list(fk.columns)}) REFERENCES ${quote(prefix + fk.table)} (${list(fk.to)}) ON DELETE ${fk.onDelete} ON UPDATE ${fk.onUpdate}`;

/** `prefix`: für den Aufbau neben den bisherigen Tabellen. `tag` macht die Namen der Regeln in der Datenbank eindeutig. */
export function createTableSql(t: Table, server: ServerInfo, columns: Columns, tag: string, prefix = '', nextId = 1): string {
  if ((prefix + t.name).length > 64) throw new UnsupportedSql('Tabellenname zu lang', t.name);
  const parts = t.columns.flatMap((c) => columnSql(c, server));
  if (t.primaryKey.length) parts.push(`PRIMARY KEY (${list(t.primaryKey)})`);
  for (const ix of t.indexes) parts.push(indexSql(t, ix));
  t.foreignKeys.forEach((fk, i) => parts.push(foreignKeySql(fk, `fk_${tag}_${i}`, prefix)));
  t.checks.forEach((check, i) => parts.push(`CONSTRAINT "ck_${tag}_${i}" CHECK (${bytes(translateExpression(check, columns), server).replaceAll('__EL_CI__', server.insensitive)})`));
  return `CREATE TABLE ${quote(prefix + t.name)} (${parts.join(', ')}) ENGINE=InnoDB ROW_FORMAT=DYNAMIC${nextId > 1 ? ` AUTO_INCREMENT=${nextId}` : ''} DEFAULT CHARACTER SET utf8mb4 COLLATE ${server.binary}`;
}

/**
 * Was ist in MySQL zu tun, damit aus `before` `after` wird? null: lässt sich nicht mit einfachen Schritten erledigen –
 * dann wird der Inhalt über eine SQLite-Kopie neu aufgebaut (siehe `content.ts`).
 */
export function changeSql(before: Schema, after: Schema, server: ServerInfo, tag: () => string): string[] | null {
  const out: string[] = [];
  const columns = columnsOf(after);
  for (const t of before.values()) if (!after.has(t.name)) out.push(`DROP TABLE ${quote(t.name)}`);
  for (const t of after.values()) {
    const old = before.get(t.name);
    if (!old) {
      out.push(createTableSql(t, server, columns, tag()));
      continue;
    }
    if (old.sql === t.sql && JSON.stringify(old.indexes) === JSON.stringify(t.indexes)) continue;
    const same = old.columns.every((c, i) => JSON.stringify(c) === JSON.stringify(t.columns[i]));
    if (!same || JSON.stringify([old.primaryKey, old.checks]) !== JSON.stringify([t.primaryKey, t.checks])) return null;
    const oldKeys = old.foreignKeys.map((f) => JSON.stringify(f));
    if (oldKeys.some((f) => !t.foreignKeys.some((g) => JSON.stringify(g) === f))) return null;
    const changes: string[] = [];
    for (const ix of old.indexes) if (!t.indexes.some((x) => JSON.stringify(x) === JSON.stringify(ix))) changes.push(`DROP KEY ${quote(ix.name.slice(0, 64))}`);
    for (const c of t.columns.slice(old.columns.length)) for (const sql of columnSql(c, server)) changes.push(`ADD COLUMN ${sql}`);
    for (const ix of t.indexes) if (!old.indexes.some((x) => JSON.stringify(x) === JSON.stringify(ix))) changes.push(`ADD ${indexSql(t, ix)}`);
    const id = tag();
    t.foreignKeys.filter((f) => !oldKeys.includes(JSON.stringify(f))).forEach((fk, i) => changes.push(`ADD ${foreignKeySql(fk, `fk_${id}_${i}`, '')}`));
    if (changes.length) out.push(`ALTER TABLE ${quote(t.name)} ${changes.join(', ')}`);
  }
  return out;
}
