import { describe, expect, it } from 'vitest';
import { fold, splitStatements, translate, type Columns } from '../src/db/mysql/translate';

const columns: Columns = new Map([
  ['users', new Map([['id', false], ['email', true], ['name', false]])],
  ['roles', new Map([['id', false], ['name', true]])],
  ['pages', new Map([['id', false], ['parent_id', false], ['title', false], ['sorting', false]])],
  ['settings', new Map([['key', false], ['value', false]])],
  ['visit_days', new Map([['day', false], ['views', false], ['bounces', false]])],
]);
const sql = (s: string) => translate(s, columns).sql;

describe('SQLite-SQL für MySQL', () => {
  it('setzt Namen in Anführungszeichen, damit reservierte Wörter gehen', () => {
    expect(sql('SELECT value FROM settings WHERE key = ?')).toBe('SELECT "value" FROM "settings" WHERE "key" = ?');
  });

  it('vergleicht mit IS auch NULL – IS NULL bleibt', () => {
    expect(sql('SELECT id FROM pages WHERE parent_id IS ? AND id IS NOT ?')).toBe('SELECT "id" FROM "pages" WHERE ("parent_id" <=> ?) AND (NOT ("id" <=> ?))');
    expect(sql('SELECT id FROM pages WHERE parent_id IS NULL AND title IS NOT NULL')).toBe('SELECT "id" FROM "pages" WHERE "parent_id" IS NULL AND "title" IS NOT NULL');
  });

  it('LIKE: Groß-/Kleinschreibung egal, Backslash nur mit ESCAPE besonders', () => {
    expect(sql("SELECT id FROM pages WHERE title LIKE ? ESCAPE '\\'")).toBe(`SELECT "id" FROM "pages" WHERE "title" COLLATE __EL_CI__ LIKE ? ESCAPE '\\'`);
    expect(sql('SELECT id FROM pages WHERE title NOT LIKE ?')).toContain("NOT LIKE ? ESCAPE '\u0001'");
  });

  it('NOCASE-Spalten vergleichen über die gefaltete Spalte – nur A–Z, nicht „ß“ oder das Kelvin-Zeichen', () => {
    expect(sql('SELECT id FROM users WHERE email = ? AND id != ?')).toBe(`SELECT "id" FROM "users" WHERE "email__nocase" = ${fold('?')} AND "id" <> ?`);
    expect(sql('SELECT u.id FROM users u WHERE u.email = ?')).toContain('"u"."email__nocase" = ');
    expect(sql('SELECT id FROM users WHERE name = ?')).toBe('SELECT "id" FROM "users" WHERE "name" = ?');
    expect(sql('SELECT id FROM roles ORDER BY id DESC, name')).toContain('ORDER BY "id" DESC, "name__nocase"');
    expect(sql('SELECT id FROM users ORDER BY name COLLATE NOCASE, id')).toBe(`SELECT "id" FROM "users" ORDER BY ${fold('"name"')}, "id"`);
  });

  it('SET ist eine Zuweisung, auch bei NOCASE-Spalten', () => {
    expect(sql('UPDATE users SET name = ?, email = ? WHERE id = ?')).toBe('UPDATE "users" SET "name" = ?, "email" = ? WHERE "id" = ?');
    expect(sql('UPDATE roles SET name = ? WHERE name = ?')).toBe(`UPDATE "roles" SET "name" = ? WHERE "name__nocase" = ${fold('?')}`);
  });

  it('INSERT … ON CONFLICT und OR IGNORE', () => {
    const up = translate('INSERT INTO visit_days (day, views) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET views = views + excluded.views, bounces = MAX(0, bounces + ?)', columns);
    expect(up.sql).toBe('INSERT INTO "visit_days" ("day", "views") VALUES (?, 1) ON DUPLICATE KEY UPDATE "views" = "views" + VALUES("views"), "bounces" = GREATEST(0, "bounces" + ?)');
    expect(up.upsert).toBe(true);
    const ignore = translate('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', columns);
    expect(ignore).toMatchObject({ sql: 'INSERT INTO "settings" ("key", "value") VALUES (?, ?)', ignoreDuplicate: true });
  });

  it('Unterabfragen mit LIMIT oder auf die geänderte Tabelle bekommen eine Ebene mehr', () => {
    expect(sql('DELETE FROM pages WHERE id NOT IN (SELECT id FROM pages ORDER BY id DESC LIMIT -1 OFFSET ?)')).toBe(
      'DELETE FROM "pages" WHERE "id" NOT IN (SELECT * FROM (SELECT "id" FROM "pages" ORDER BY "id" DESC LIMIT 18446744073709551615 OFFSET ?) AS "_el1")',
    );
    expect(sql('DELETE FROM pages WHERE id IN (SELECT id FROM users)')).toBe('DELETE FROM "pages" WHERE "id" IN (SELECT "id" FROM "users")');
  });

  it('rekursive Abfragen', () => {
    expect(sql('WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT p.id FROM pages p JOIN t ON p.parent_id = t.id) SELECT id FROM t')).toBe(
      'WITH RECURSIVE "t" ("id") AS (SELECT ? UNION ALL SELECT "p"."id" FROM "pages" "p" JOIN "t" ON "p"."parent_id" = "t"."id") SELECT "id" FROM "t"',
    );
  });

  it('benannte Parameter behalten ihre Reihenfolge', () => {
    expect(translate('SELECT id FROM pages WHERE id = :id OR parent_id = :id', columns)).toMatchObject({ names: ['id', 'id'] });
  });

  it.each([
    ["SELECT json_extract(value, '$.a') FROM settings", 'json_extract'],
    ["SELECT strftime('%Y', value) FROM settings", 'strftime'],
    ['SELECT id / 2 FROM pages', 'Division'],
    ['UPDATE pages SET sorting = id, id = sorting', 'sorting'],
    ['INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE key = 1', 'WHERE'],
    ['REPLACE INTO settings (key) VALUES (?)', 'REPLACE'],
    ["SELECT id FROM pages WHERE title GLOB 'a*'", 'GLOB'],
    ['SELECT 1; DELETE FROM pages', 'mehrere'],
  ])('lehnt ab, was sich nicht sicher übersetzen lässt: %s', (query, reason) => {
    expect(() => sql(query)).toThrow(reason);
  });

  it('trennt Anweisungen nicht in Text oder Kommentaren', () => {
    expect(splitStatements("INSERT INTO a VALUES (';'); -- ; hier nicht\nDELETE FROM b;")).toHaveLength(2);
  });
});
