import type Database from 'better-sqlite3';

/**
 * IDs nie wiederverwenden.
 *
 * Ohne AUTOINCREMENT vergibt SQLite die ID einer gelöschten Zeile neu (höchste ID + 1). IDs stehen bei uns aber
 * auch in JSON (eingefrorene Seitenversionen, Verweise auf Medien/Seiten/Datensätze, Seitenbereiche von Rollen) und
 * in Caches. Würde eine ID neu vergeben, zeigten diese alten Verweise plötzlich auf ein fremdes Objekt – z. B. eine
 * veröffentlichte Seite auf ein später hochgeladenes Bild oder eine Rolle auf eine neue, vertrauliche Seite.
 *
 * Deshalb werden alle Tabellen mit `INTEGER PRIMARY KEY` einmalig mit AUTOINCREMENT neu aufgebaut (das empfohlene
 * SQLite-Vorgehen: neue Tabelle anlegen, Daten kopieren, alte löschen, umbenennen, Indizes neu anlegen).
 *
 * Voraussetzung: `PRAGMA foreign_keys = OFF` (sonst löst DROP TABLE die ON-DELETE-Regeln aus) – der Aufrufer
 * schaltet das außerhalb der Transaktion um und prüft danach mit `foreign_key_check`.
 */
export function rebuildWithAutoincrement(db: Database.Database): string[] {
  const tables = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name")
    .all() as { name: string; sql: string }[];
  const rebuilt: string[] = [];

  for (const t of tables) {
    if (!/\bINTEGER\s+PRIMARY\s+KEY\b/i.test(t.sql) || /\bAUTOINCREMENT\b/i.test(t.sql)) continue;
    const head = /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|\w+)/i;
    if (!head.test(t.sql)) throw new Error(`Tabellendefinition von „${t.name}“ nicht lesbar.`);
    const tmp = `${t.name}__neu`;
    const createSql = t.sql.replace(head, `CREATE TABLE "${tmp}"`).replace(/\bINTEGER\s+PRIMARY\s+KEY\b/i, 'INTEGER PRIMARY KEY AUTOINCREMENT');
    const extras = db
      .prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL")
      .all(t.name) as { sql: string }[];
    const before = (db.prepare(`SELECT COUNT(*) AS c FROM "${t.name}"`).get() as { c: number }).c;

    db.exec(createSql);
    db.exec(`INSERT INTO "${tmp}" SELECT * FROM "${t.name}"`);
    const after = (db.prepare(`SELECT COUNT(*) AS c FROM "${tmp}"`).get() as { c: number }).c;
    if (after !== before) throw new Error(`Umbau von „${t.name}“: ${before} Zeilen erwartet, ${after} kopiert.`);
    db.exec(`DROP TABLE "${t.name}"`);
    db.exec(`ALTER TABLE "${tmp}" RENAME TO "${t.name}"`);
    for (const e of extras) db.exec(e.sql);
    rebuilt.push(t.name);
  }
  return rebuilt;
}
