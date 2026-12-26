/**
 * Übersetzt das SQL, das Elysium CMS und seine Extensions für SQLite schreiben, nach MySQL/MariaDB.
 *
 * Grundsatz: Was sich nicht sicher gleichwertig ausdrücken lässt, wird mit einer klaren Meldung abgelehnt – nie still
 * anders ausgeführt. Ob das SQL überhaupt stimmt (Tabellen, Spalten), hat vorher schon SQLite selbst geprüft (siehe
 * `database.ts`); hier geht es nur um die Unterschiede.
 *
 * Voraussetzung ist der `sql_mode` aus `bridge-worker.mjs` ("…" sind Namen, || verkettet, \ ist ein gewöhnliches Zeichen).
 */

/** Spalten je Tabelle; `true` = ohne Unterscheidung von Groß- und Kleinschreibung (COLLATE NOCASE) */
export type Columns = Map<string, Map<string, boolean>>;

export interface Translated {
  sql: string;
  /** Eindeutigkeit verletzt → nichts tun statt Fehler (INSERT OR IGNORE, ON CONFLICT DO NOTHING) */
  ignoreDuplicate: boolean;
  /** ON CONFLICT DO UPDATE: MySQL zählt eine geänderte Zeile doppelt */
  upsert: boolean;
  /** Namen der Parameter (:name, @name, $name) in ihrer Reihenfolge – null bei `?` */
  names: string[] | null;
  /**
   * Stellen der Parameter, die mit etwas verglichen werden. Zahlen darin gehen als Text hinüber: MySQL macht sonst aus
   * jedem Text der Spalte eine Zahl, und `token = 0` fände fast alle Zeilen. Zahlenspalten vergleichen mit '7' wie mit 7.
   */
  compared: number[];
  /** ON CONFLICT(target) auf dieser Tabelle, eingefügt werden `columns` – ob MySQL dasselbe täte, prüft `database.ts` */
  conflict?: { table: string; target: string[]; columns: string[] };
}

export class UnsupportedSql extends Error {
  constructor(what: string, sql: string) {
    super(`Diese Abfrage läuft nur mit SQLite, nicht mit MySQL/MariaDB (${what}): ${sql.replace(/\s+/g, ' ').trim().slice(0, 300)}`);
    this.name = 'UnsupportedSql';
  }
}

/** Zusatz für die unsichtbare Spalte, die einen NOCASE-Wert in Kleinbuchstaben hält */
export const FOLDED = '__nocase';

/**
 * Kleinbuchstaben nur für A–Z – genau das tut SQLite bei NOCASE und lower(). LOWER() von MySQL kennt mehr Zeichen:
 * Damit wäre z. B. das Kelvin-Zeichen „K“ in einer E-Mail-Adresse dasselbe wie „k“ und fände ein fremdes Konto.
 */
export function fold(expr: string): string {
  let out = expr;
  for (let c = 65; c <= 90; c++) out = `REPLACE(${out}, '${String.fromCharCode(c)}', '${String.fromCharCode(c + 32)}')`;
  return out;
}

// ---------------------------------------------------------------- Zerlegen

type Token = { t: 'word' | 'name' | 'string' | 'number' | 'param' | 'op'; v: string };

const TOKEN =
  /(\s+|--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^']|'')*')|("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\])|(0x[0-9a-fA-F]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)|(\?\d*|[:@$][A-Za-z_]\w*)|([A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*)|(\|\||<=|>=|<>|!=|==|<<|>>|->>|->|[-+*/%(),.;<>=&|~])/gy;

export function tokenize(sql: string): Token[] {
  const out: Token[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < sql.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(sql);
    if (!m) throw new UnsupportedSql(`unbekanntes Zeichen an Stelle ${at + 1}`, sql);
    if (m[1] !== undefined) continue;
    if (m[2] !== undefined) out.push({ t: 'string', v: m[2] });
    else if (m[3] !== undefined) {
      const q = m[3][0]!;
      const raw = m[3].slice(1, -1);
      out.push({ t: 'name', v: q === '[' ? raw : raw.replaceAll(q + q, q) });
    } else if (m[4] !== undefined) out.push({ t: 'number', v: m[4] });
    else if (m[5] !== undefined) out.push({ t: 'param', v: m[5] });
    else if (m[6] !== undefined) out.push({ t: 'word', v: m[6] });
    else out.push({ t: 'op', v: m[7]! });
  }
  return out;
}

/** Mehrere Anweisungen (`db.exec`) an den Semikolons trennen – Text, Namen und Kommentare bleiben heil */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let from = 0;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < sql.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(sql);
    if (!m) throw new UnsupportedSql(`unbekanntes Zeichen an Stelle ${at + 1}`, sql);
    if (m[7] === ';') {
      out.push(sql.slice(from, at));
      from = at + 1;
    }
  }
  out.push(sql.slice(from));
  return out.filter((s) => tokenize(s).length > 0);
}

// ---------------------------------------------------------------- Baum

type Node =
  | { k: 'word'; v: string; up: string }
  | { k: 'op'; v: string }
  | { k: 'group'; items: Node[] }
  /** Ein Wert: Spalte, Text, Zahl, Parameter, Funktionsaufruf oder Klammer */
  | { k: 'value'; sql: string; column?: { table: string | null; name: string }; group?: Node[]; fold?: boolean; param?: number; args?: Node[] };

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Wörter der Sprache. Alles andere ist ein Name und wird in Anführungszeichen gesetzt (`key`, `rank` … sind in MySQL reserviert). */
const KEYWORDS = new Set(
  `SELECT DISTINCT ALL FROM WHERE GROUP BY HAVING ORDER LIMIT OFFSET ASC DESC NULLS FIRST LAST UNION EXCEPT INTERSECT WITH RECURSIVE AS
   JOIN LEFT INNER CROSS OUTER NATURAL ON USING AND OR NOT IN IS NULL LIKE ESCAPE BETWEEN EXISTS CASE WHEN THEN ELSE END COLLATE
   INSERT INTO VALUES DEFAULT UPDATE SET DELETE REPLACE CONFLICT DO NOTHING IGNORE ABORT FAIL ROLLBACK RETURNING CAST GLOB REGEXP MATCH
   TRUE FALSE CURRENT_TIMESTAMP CURRENT_DATE CURRENT_TIME INDEXED ISNULL NOTNULL OVER FILTER WINDOW PARTITION`.split(/\s+/),
);

/** Funktionen, die in beiden dasselbe tun */
const SAME = new Set(['COUNT', 'SUM', 'COALESCE', 'IFNULL', 'NULLIF', 'ABS', 'ROUND', 'REPLACE', 'INSTR', 'HEX']);

export function translate(sql: string, columns: Columns): Translated {
  const no = (what: string): never => {
    throw new UnsupportedSql(what, sql);
  };
  const tokens = tokenize(sql);
  while (tokens.at(-1)?.v === ';') tokens.pop();
  if (tokens.some((t) => t.t === 'op' && t.v === ';')) no('mehrere Anweisungen auf einmal');

  let ignoreDuplicate = false;
  let upsert = false;
  const names: string[] = [];
  let positional = false;
  let derived = 0;
  let params = 0;
  const compared = new Set<number>();

  // Verwendete Tabellen samt Kurznamen – um NOCASE-Spalten zu erkennen
  const used = new Map<string, Map<string, boolean>>();
  const ctes = new Set<string>();
  const isName = (t: Token | undefined) => !!t && (t.t === 'name' || (t.t === 'word' && !KEYWORDS.has(t.v.toUpperCase())));
  const word = (t: Token | undefined, v: string) => t?.t === 'word' && t.v.toUpperCase() === v;
  tokens.forEach((t, i) => {
    if (word(t, 'AS') && tokens[i + 1]?.v === '(') {
      // name AS ( … )  oder  name(spalten) AS ( … )
      let j = i - 1;
      if (tokens[j]?.v === ')') {
        while (j >= 0 && tokens[j]!.v !== '(') j--;
        j--;
      }
      if (isName(tokens[j])) ctes.add(tokens[j]!.v.toLowerCase());
    }
    if (!isName(t)) return;
    const table = columns.get(t.v.toLowerCase());
    const prev = tokens[i - 1];
    if (!table || !prev || !(['FROM', 'JOIN', 'INTO', 'UPDATE'].some((w) => word(prev, w)) || prev.v === ',')) return;
    used.set(t.v.toLowerCase(), table);
    const next = word(tokens[i + 1], 'AS') ? tokens[i + 2] : tokens[i + 1];
    if (isName(next)) used.set(next!.v.toLowerCase(), table);
  });

  const isNocase = (table: string | null, column: string): boolean => {
    const name = column.toLowerCase();
    if (table !== null) return used.get(table.toLowerCase())?.get(name) === true;
    const found = new Set([...used.values()].filter((t) => t.has(name)).map((t) => t.get(name)));
    if (found.size > 1) no(`„${column}“ ist mehrdeutig – bitte die Tabelle davorschreiben`);
    return found.has(true);
  };

  // ---- Klammern zu Gruppen
  let pos = 0;
  const parse = (nested: boolean): Node[] => {
    const items: Node[] = [];
    while (pos < tokens.length) {
      const t = tokens[pos++]!;
      if (t.t === 'op' && t.v === '(') items.push({ k: 'group', items: parse(true) });
      else if (t.t === 'op' && t.v === ')') {
        if (!nested) no('Klammern passen nicht zusammen');
        return items;
      } else if (t.t === 'op') items.push({ k: 'op', v: t.v });
      else if (t.t === 'string' || t.t === 'number') items.push({ k: 'value', sql: t.v });
      else if (t.t === 'param') {
        if (t.v === '?') positional = true;
        else if (/^\?\d/.test(t.v)) no('nummerierte Parameter');
        else names.push(t.v.slice(1));
        items.push({ k: 'value', sql: '?', param: params++ });
      } else if (t.t === 'name') items.push({ k: 'word', v: t.v, up: '' });
      else items.push({ k: 'word', v: t.v, up: KEYWORDS.has(t.v.toUpperCase()) ? t.v.toUpperCase() : '' });
    }
    if (nested) no('Klammern passen nicht zusammen');
    return items;
  };

  const kw = (n: Node | undefined, ...up: string[]) => n?.k === 'word' && up.includes(n.up);
  const op = (n: Node | undefined, ...v: string[]) => n?.k === 'op' && v.includes(n.v);
  /** Trennt an Kommas dieser Ebene */
  const commas = (items: Node[]): Node[][] => {
    const out: Node[][] = [[]];
    for (const n of items) op(n, ',') ? out.push([]) : out.at(-1)!.push(n);
    return out;
  };

  const call = (name: string, items: Node[]): string => {
    const up = name.toUpperCase();
    if (up === 'COUNT' && items.length === 1 && op(items[0], '*')) return 'COUNT(*)';
    const args = () => commas(items).map((a) => render(a));
    const one = () => (commas(items).length === 1 ? render(items) : no(`${name} mit mehreren Werten`));
    if (kw(items[0], 'DISTINCT') && ['COUNT', 'SUM'].includes(up)) return `${up}(${render(items)})`;
    if (up === 'NULLIF' && commas(items).some((a) => values(a).length === 1 && nocase(values(a)[0]))) return no('NULLIF ohne Groß-/Kleinschreibung');
    if (SAME.has(up)) return `${up}(${args().join(', ')})`;
    switch (up) {
      case 'MAX':
      case 'MIN':
        if (commas(items).some((a) => values(a).length === 1 && nocase(values(a)[0]))) return no(`${up} ohne Groß-/Kleinschreibung`);
        return commas(items).length === 1 ? `${up}(${render(items)})` : `${up === 'MAX' ? 'GREATEST' : 'LEAST'}(${args().join(', ')})`;
      case 'AVG':
        // Sonst rundet MySQL auf vier Stellen
        return `AVG((${one()}) + 0e0)`;
      case 'LOWER':
        return fold(one());
      case 'LENGTH':
        return `CHAR_LENGTH(${one()})`;
      case 'SUBSTR':
      case 'SUBSTRING':
        // Ab Stelle 0 zählen beide verschieden
        if (args()[1]?.trim() === '0') return no('substr() ab Stelle 0');
        return `SUBSTRING(${args().join(', ')})`;
      case 'TRIM':
        return `TRIM(${one()})`;
      case 'GROUP_CONCAT': {
        const [value, sep] = args();
        return `GROUP_CONCAT(${value} SEPARATOR ${sep ?? "','"})`;
      }
      default:
        return no(`Funktion ${name}()`);
    }
  };

  /** Unterabfrage: MySQL erlaubt darin weder LIMIT (bei IN) noch die Tabelle, die gerade geändert wird – eine Ebene mehr löst beides */
  const subquery = (items: Node[], wrapForLimit: boolean): string => {
    const inner = render(items);
    const touches = target !== null && JSON.stringify(items).toLowerCase().includes(`"v":"${target}"`);
    const limited = wrapForLimit && items.some((n) => kw(n, 'LIMIT'));
    return touches || limited ? `(SELECT * FROM (${inner}) AS "_el${++derived}")` : `(${inner})`;
  };

  /** Fasst Spalten (a.b), Funktionen und Klammern zu Werten zusammen */
  const values = (items: Node[]): Node[] => {
    const out: Node[] = [];
    for (let i = 0; i < items.length; i++) {
      const n = items[i]!;
      const prev = out.at(-1);
      if (n.k === 'word' && !n.up) {
        const next = items[i + 1];
        const afterInto = kw(prev, 'INTO', 'UPDATE') || (ctes.has(n.v.toLowerCase()) && (!prev || kw(prev, 'WITH', 'RECURSIVE') || op(prev, ',')));
        if (op(next, '.')) {
          const col = items[i + 2];
          if (op(col, '*')) out.push({ k: 'value', sql: `${quote(n.v)}.*` });
          else if (col?.k === 'word') {
            if (upsertAt >= 0 && n.v.toLowerCase() === 'excluded') out.push({ k: 'value', sql: `VALUES(${quote(col.v)})` });
            else out.push({ k: 'value', sql: `${quote(n.v)}.${quote(col.v)}`, column: { table: n.v, name: col.v } });
          } else no('unvollständiger Name');
          i += 2;
        } else if (next?.k === 'group' && !afterInto) {
          out.push({ k: 'value', sql: call(n.v, next.items), args: next.items });
          i++;
        } else if (next?.k === 'group') {
          out.push({ k: 'value', sql: `${quote(n.v)} (${commas(next.items).map((c) => (c.length === 1 && c[0]!.k === 'word' ? quote(c[0]!.v) : no('Spaltenliste'))).join(', ')})` });
          i++;
        } else out.push({ k: 'value', sql: quote(n.v), column: { table: null, name: n.v } });
      } else if (kw(n, 'CAST', 'REPLACE') && items[i + 1]?.k === 'group') {
        const inner = (items[i + 1] as { items: Node[] }).items;
        if (kw(n, 'REPLACE')) out.push({ k: 'value', sql: call('REPLACE', inner) });
        else {
          const at = inner.findIndex((x) => kw(x, 'AS'));
          const type = inner.slice(at + 1).map((x) => (x.k === 'word' ? x.v.toUpperCase() : '?')).join(' ');
          const to = ({ INTEGER: 'SIGNED', INT: 'SIGNED', TEXT: 'CHAR', REAL: 'DOUBLE' } as Record<string, string>)[type] ?? no(`CAST AS ${type}`);
          out.push({ k: 'value', sql: `CAST(${render(inner.slice(0, at))} AS ${to})` });
        }
        i++;
      } else if (n.k === 'group') {
        const isIn = kw(prev, 'IN');
        if (kw(prev, 'VALUES') || (op(prev, ',') && inValues)) out.push({ k: 'value', sql: `(${render(n.items)})` });
        else if (kw(n.items[0], 'SELECT', 'WITH')) out.push({ k: 'value', sql: subquery(n.items, isIn), group: n.items });
        else {
          // (email) = ? vergleicht wie email = ?
          const inner = !isIn && !kw(prev, 'USING') ? values(n.items) : [];
          out.push(inner.length === 1 && nocase(inner[0]) ? inner[0]! : { k: 'value', sql: `(${render(n.items)})`, group: n.items });
        }
      } else out.push(n);
    }
    return out;
  };

  const folded = (n: Node): string => {
    if (n.k !== 'value') return no('Vergleich ohne Groß-/Kleinschreibung');
    if (n.column && isNocase(n.column.table, n.column.name)) {
      return `${n.column.table ? `${quote(n.column.table)}.` : ''}${quote(n.column.name + FOLDED)}`;
    }
    return fold(n.sql);
  };
  const nocase = (n: Node | undefined) => n?.k === 'value' && (n.fold === true || (n.fold !== false && !!n.column && isNocase(n.column.table, n.column.name)));

  /** Parameter auf dieser Seite eines Vergleichs – null, wenn dort noch etwas anderes steht */
  const onlyParams = (n: Node | undefined): number[] | null => {
    if (n?.k !== 'value') return null;
    if (n.param !== undefined) return [n.param];
    if (!n.group || kw(n.group[0], 'SELECT', 'WITH')) return null;
    const all = commas(n.group).map((part) => (part.length === 1 ? onlyParams(part[0]) : null));
    return all.every((x) => x !== null) ? all.flat() : null;
  };
  const paramsIn = (n: Node | undefined): number[] => {
    if (n?.k === 'value' && n.param !== undefined) return [n.param];
    // Auch in Funktionen (COALESCE(?, 'x')) – aber nicht in Unterabfragen, dort zählt deren eigener Vergleich
    const inner = n?.k === 'value' ? (n.group ?? n.args) : n?.k === 'group' ? n.items : undefined;
    return inner && !kw(inner[0], 'SELECT', 'WITH') ? inner.flatMap(paramsIn) : [];
  };
  const noteCompared = (list: Node[]) => {
    list.forEach((n, i) => {
      if (n.k !== 'value') return;
      let at = i + 1;
      if (kw(list[at], 'NOT')) at++;
      let sides: (Node | undefined)[];
      if (op(list[at], '=', '==', '<>', '!=', '<', '>', '<=', '>=') && !assigning(list, i)) sides = [n, list[at + 1]];
      else if (kw(list[at], 'IN')) sides = [n, list[at + 1]];
      else if (kw(list[at], 'IS')) sides = [n, list[kw(list[at + 1], 'NOT') ? at + 2 : at + 1]];
      else if (kw(list[at], 'BETWEEN')) sides = [n, list[at + 1], list[at + 3]];
      else return;
      // Zwei Parameter miteinander bleiben Zahlen: Als Text wäre 10 kleiner als 9
      if (sides.every((s) => onlyParams(s) !== null)) return;
      for (const s of sides) for (const p of paramsIn(s)) compared.add(p);
    });
  };

  const render = (raw: Node[]): string => {
    const list = values(raw);
    // COLLATE gehört zum Wert davor
    for (let i = 0; i < list.length; i++) {
      if (!kw(list[i], 'COLLATE')) continue;
      const value = list[i - 1];
      const name = list[i + 1];
      const collation = name?.k === 'value' ? name.column?.name.toUpperCase() : undefined;
      if (value?.k !== 'value' || (collation !== 'NOCASE' && collation !== 'BINARY')) return no('COLLATE');
      value.fold = collation === 'NOCASE';
      list.splice(i, 2);
      i--;
    }
    noteCompared(list);
    const out: string[] = [];
    let ordering = false;
    const joined = (n: Node | undefined) => op(n, '||', '+', '-', '*', '/', '%', '->', '->>');
    for (let i = 0; i < list.length; i++) {
      const n = list[i]!;
      const next = list[i + 1];
      const after = list[i + 2];

      if (n.k === 'value') {
        // Wert, Vergleich, Wert
        const negated = kw(next, 'NOT') && kw(after, 'LIKE', 'IN');
        const operator = negated ? after : next;
        const right = list[i + (negated ? 3 : 2)];
        const compare = op(operator, '=', '==', '<>', '!=', '<', '>', '<=', '>=');
        const isOp = kw(operator, 'IS') && !kw(after, 'NULL') && !(kw(after, 'NOT') && kw(list[i + 3], 'NULL'));
        const isNot = isOp && kw(after, 'NOT');
        const other = isNot ? list[i + 3] : right;
        const insensitive = nocase(n) || ((compare || isOp) && nocase(other));

        if ((kw(next, 'BETWEEN') || (kw(next, 'NOT') && kw(after, 'BETWEEN'))) && nocase(n)) return no('BETWEEN ohne Groß-/Kleinschreibung');
        if (kw(list[i - 1], 'CASE') && nocase(n)) return no('CASE ohne Groß-/Kleinschreibung');
        if (kw(operator, 'LIKE')) {
          if (right?.k !== 'value') return no('LIKE');
          let end = i + (negated ? 3 : 2);
          let escape = "'\u0001'";
          if (kw(list[end + 1], 'ESCAPE')) {
            const e = list[end + 2];
            if (e?.k !== 'value') return no('ESCAPE');
            escape = e.sql;
            end += 2;
          }
          if (joined(list[i - 1]) || joined(list[end + 1])) return no('LIKE mit zusammengesetztem Wert – bitte Klammern setzen');
          // __EL_CI__ ersetzt der Server durch seine Sortierung ohne Groß-/Kleinschreibung (heißt überall anders)
          out.push(`${n.sql} COLLATE __EL_CI__ ${negated ? 'NOT ' : ''}LIKE ${right.sql} ESCAPE ${escape}`);
          i = end;
          continue;
        }
        if (isOp) {
          if (other?.k !== 'value') return no('IS');
          if (joined(list[i - 1]) || joined(list[i + (isNot ? 4 : 3)])) return no('IS mit zusammengesetztem Wert – bitte Klammern setzen');
          const pair = insensitive ? `${folded(n)} <=> ${folded(other)}` : `${n.sql} <=> ${other.sql}`;
          out.push(isNot ? `(NOT (${pair}))` : `(${pair})`);
          i += isNot ? 3 : 2;
          continue;
        }
        if (compare && insensitive) {
          // In der Liste von SET ist „=“ eine Zuweisung, kein Vergleich
          if (assigning(list, i)) {
            out.push(n.sql);
            continue;
          }
          if (joined(list[i - 1]) || joined(list[i + 3])) return no('Vergleich ohne Groß-/Kleinschreibung mit zusammengesetztem Wert');
          out.push(folded(n), (operator as { v: string }).v === '==' ? '=' : (operator as { v: string }).v, right ? folded(right) : no('Vergleich'));
          i += 2;
          continue;
        }
        if (kw(operator, 'IN') && insensitive) {
          if (right?.k !== 'value' || !right.group || kw(right.group[0], 'SELECT')) return no('IN ohne Groß-/Kleinschreibung');
          out.push(folded(n), negated ? 'NOT IN' : 'IN', `(${commas(right.group).map((c) => fold(render(c))).join(', ')})`);
          i += negated ? 3 : 2;
          continue;
        }
        if (n.fold === true && !ordering) return no('COLLATE NOCASE an dieser Stelle');
        out.push(ordering && nocase(n) ? folded(n) : n.sql);
        continue;
      }

      if (n.k === 'op') {
        if (n.v === '/') return no('Division – rechnet in SQLite und MySQL verschieden');
        if (n.v === '->' || n.v === '->>') return no('JSON-Zugriff');
        out.push(n.v === '==' ? '=' : n.v === '!=' ? '<>' : n.v);
        continue;
      }
      if (n.k === 'group') return no('Klammer');

      if (n.up === 'ORDER' || n.up === 'GROUP') ordering = true;
      if (['LIMIT', 'HAVING', 'UNION', 'SELECT', 'WHERE'].includes(n.up)) ordering = false;
      if (n.up === 'NULLS') {
        // MySQL ordnet NULL wie SQLite: aufsteigend zuerst, absteigend zuletzt
        const desc = kw(list[i - 1], 'DESC');
        if (!kw(next, desc ? 'LAST' : 'FIRST')) return no('NULLS FIRST/LAST gegen die übliche Reihenfolge');
        i++;
        continue;
      }
      if (n.up === 'LIMIT' && op(next, '-')) {
        if (after?.k !== 'value' || after.sql !== '1') return no('LIMIT');
        out.push('LIMIT 18446744073709551615');
        i += 2;
        continue;
      }
      if (['GLOB', 'REGEXP', 'MATCH', 'RETURNING', 'INDEXED', 'ISNULL', 'NOTNULL', 'OVER', 'FILTER', 'WINDOW', 'PARTITION', 'NATURAL', 'EXCEPT', 'INTERSECT', 'ESCAPE'].includes(n.up)) return no(n.up);
      out.push(n.v);
    }
    return out.join(' ').replace(/ ,/g, ',');
  };

  /** Steht dieser Wert links von einem „=“ in SET a = …, b = … (also nicht in WHERE)? */
  const assigning = (list: Node[], i: number): boolean => {
    let set = -1;
    for (let j = i - 1; j >= 0; j--) {
      if (kw(list[j], 'WHERE', 'SELECT', 'FROM', 'ON', 'HAVING')) return false;
      if (kw(list[j], 'SET')) {
        set = j;
        break;
      }
    }
    return set >= 0 && (set === i - 1 || op(list[i - 1], ','));
  };

  /** SQLite rechnet in SET überall mit den alten Werten, MySQL von links nach rechts mit den schon geänderten */
  const checkAssignments = (set: Node[]) => {
    const done = new Set<string>();
    for (const part of commas(set)) {
      const eq = part.findIndex((n) => op(n, '='));
      const text = JSON.stringify(part.slice(eq + 1)).toLowerCase();
      for (const name of done) if (text.includes(`"v":"${name}"`)) no(`„${name}“ wird in derselben Anweisung geändert und gelesen`);
      const col = part[eq - 1];
      if (col?.k === 'word') done.add(col.v.toLowerCase());
    }
  };

  // ---- Anweisung
  let items = parse(false);
  let target: string | null = null;
  let onConflict: Translated['conflict'];
  let upsertAt = -1;
  let inValues = false;
  let tail = '';
  const first = items[0];
  if (kw(first, 'REPLACE')) no('REPLACE INTO');
  if (kw(first, 'UPDATE')) {
    if (kw(items[1], 'OR')) no('UPDATE OR …');
    target = items[1]?.k === 'word' ? items[1].v.toLowerCase() : null;
    const set = items.findIndex((n) => kw(n, 'SET'));
    const where = items.findIndex((n) => kw(n, 'WHERE'));
    const body = items.slice(set + 1, where < 0 ? undefined : where);
    if (body.some((n) => kw(n, 'FROM'))) no('UPDATE … FROM');
    checkAssignments(body);
  } else if (kw(first, 'DELETE')) {
    target = items[2]?.k === 'word' ? items[2].v.toLowerCase() : null;
  } else if (kw(first, 'INSERT')) {
    if (kw(items[1], 'OR')) {
      if (!kw(items[2], 'IGNORE')) no('INSERT OR …');
      ignoreDuplicate = true;
      items.splice(1, 2);
    }
    inValues = items.some((n) => kw(n, 'VALUES'));
    const conflict = items.findIndex((n, i) => kw(n, 'ON') && kw(items[i + 1], 'CONFLICT'));
    if (conflict >= 0) {
      const rest = items.slice(conflict + 2);
      if (rest[0]?.k === 'group') {
        const words = (list: Node | undefined) => (list?.k === 'group' ? commas(list.items).map((c) => (c.length === 1 && c[0]!.k === 'word' ? c[0]!.v.toLowerCase() : no('ON CONFLICT mit Ausdruck'))) : no('INSERT ohne Spaltenliste'));
        onConflict = { table: items[2]?.k === 'word' ? items[2].v.toLowerCase() : no('ON CONFLICT'), target: words(rest[0]), columns: words(items[3]) };
        rest.shift();
      } else if (kw(rest[0], 'DO') && kw(rest[1], 'UPDATE')) no('ON CONFLICT DO UPDATE ohne Angabe der Spalte');
      if (kw(rest[0], 'WHERE')) no('ON CONFLICT … WHERE');
      if (!kw(rest[0], 'DO')) no('ON CONFLICT');
      items = items.slice(0, conflict);
      if (kw(rest[1], 'NOTHING')) ignoreDuplicate = true;
      else {
        const set = rest.slice(3);
        if (!kw(rest[1], 'UPDATE') || !kw(rest[2], 'SET')) no('ON CONFLICT');
        if (set.some((n) => kw(n, 'WHERE'))) no('ON CONFLICT DO UPDATE … WHERE');
        checkAssignments(set.filter((n, i) => !(n.k === 'word' && n.v.toLowerCase() === 'excluded') && !op(n, '.') && !op(set[i - 1], '.')));
        upsert = true;
        // Erst den vorderen Teil übersetzen – die Parameter behalten ihre Reihenfolge ohnehin
        const head = render(items);
        upsertAt = 0;
        inValues = false;
        tail = ` ON DUPLICATE KEY UPDATE ${render(set)}`;
        return { sql: head + tail, ignoreDuplicate, upsert, names: names.length ? names : null, compared: [...compared], ...(onConflict ? { conflict: onConflict } : {}) };
      }
    }
    if (ignoreDuplicate && !(inValues && items.filter((n) => n.k === 'group').length <= 2)) no('INSERT OR IGNORE nur mit einer einzelnen Zeile');
  } else if (!kw(first, 'SELECT', 'WITH')) no('Art der Anweisung');

  if (names.length && positional) no('benannte und unbenannte Parameter gemischt');
  const text = render(items);
  return { sql: text, ignoreDuplicate, upsert, names: names.length ? names : null, compared: [...compared], ...(onConflict ? { conflict: onConflict } : {}) };
}

/** Übersetzt einen einzelnen Ausdruck (CHECK-Bedingung) */
export function translateExpression(expr: string, columns: Columns): string {
  return translate(`SELECT ${expr}`, columns).sql.replace(/^SELECT /, '');
}
