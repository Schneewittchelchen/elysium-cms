import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/connection';
import { migrate } from '../src/db/migrations';
import { parseTours } from '../src/auth/session';
import { DEFAULT_ROLES } from '../src/core/seed';

/** Bestehende Installationen: eine Datenbank auf älterem Stand wird beim Start auf den neuesten gebracht */
let dir = '';
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('Migrationen', () => {
  it('die mitgelieferten Rollen enthalten nur Rechte, die 0.8.0-beta kennt', () => {
    // Die Rollen-Verwaltung von 0.8 weist Rollen mit unbekannten Rechten beim Speichern ab – nach einer Rückkehr zu 0.8
    // ließen sich solche Rollen nicht mehr bearbeiten. (Liste aus server/src/auth/permissions.ts von v0.8.0-beta)
    const known = new Set(['*', 'pages.view', 'pages.create', 'pages.edit', 'pages.publish', 'pages.delete', 'records.edit', 'records.publish', 'contentTypes.manage', 'redirects.manage', 'stats.view', 'media.view', 'media.manage', 'users.manage', 'roles.manage', 'tokens.manage', 'extensions.manage', 'settings.manage', 'audit.view']);
    for (const role of DEFAULT_ROLES) expect(role.permissions.filter((p) => !known.has(p)), role.name).toEqual([]);
  });

  it('0.9 bringt keine neue Schema-Version: Stand 26 wie 0.8.0-beta', () => {
    // Der Update-Ablauf sieht eine höhere Schema-Version als „Datenbank umgebaut“: Zurück zur vorigen Version ginge dann
    // nur noch mit der Sicherung von vor dem Update – alles seitdem Geänderte wäre weg. Eine neue Migration also nur
    // bewusst (und diese Zahl mit ihr anheben); kleine Nachträge wie ein neues Recht gehören in Code beim Start.
    const db = new Database(':memory:');
    try {
      migrate(db);
      expect((db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v).toBe(26);
    } finally {
      db.close();
    }
  });

  it('v23 → current: one-time links for mails, invited_at empty, data intact', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-migrate-'));
    const file = path.join(dir, 'alt.sqlite');
    // Stand 23 nachbauen, mit einem Benutzer darin
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    migrate(old, 23);
    expect((old.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v).toBe(23);
    expect(old.prepare("SELECT 1 FROM sqlite_master WHERE name = 'auth_links'").get()).toBeUndefined();
    const ts = '2026-01-02T03:04:05.000Z';
    old
      .prepare('INSERT INTO users (email, name, password_hash, is_active, ui_language, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)')
      .run('ada@example.com', 'Ada Admin', 'scrypt$hash', 'en', ts, ts);
    old.close();

    // Mit dem aktuellen Stand öffnen
    const db = openDatabase(file);
    try {
      const max = (db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v;
      expect(max).toBeGreaterThanOrEqual(24);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'auth_links'").get()).toEqual({ name: 'auth_links' });
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'auth_links_user'").get()).toEqual({ name: 'auth_links_user' });
      const user = db.prepare('SELECT email, name, password_hash, is_active, ui_language, created_at, invited_at FROM users').all();
      expect(user).toEqual([
        { email: 'ada@example.com', name: 'Ada Admin', password_hash: 'scrypt$hash', is_active: 1, ui_language: 'en', created_at: ts, invited_at: null },
      ]);
      // Die neue Tabelle funktioniert samt Fremdschlüssel
      const id = (db.prepare('SELECT id FROM users').get() as { id: number }).id;
      db.prepare("INSERT INTO auth_links (user_id, kind, token_hash, created_at, expires_at) VALUES (?, 'reset', 'h', ?, ?)").run(id, ts, ts);
      expect(() => db.prepare("INSERT INTO auth_links (user_id, kind, token_hash, created_at, expires_at) VALUES (999, 'reset', 'h2', ?, ?)").run(ts, ts)).toThrow(/FOREIGN KEY/);
    } finally {
      db.close();
    }
  });

  it('v24 → current: people who have signed in before are not offered tours, everyone else is', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-migrate-'));
    const file = path.join(dir, 'alt.sqlite');
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    migrate(old, 24);
    const ts = '2026-01-02T03:04:05.000Z';
    const insert = 'INSERT INTO users (email, name, password_hash, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)';
    old.prepare(insert).run('ada@example.com', 'Ada Admin', 'scrypt$hash', ts, ts);
    old.prepare("UPDATE users SET last_login_at = ? WHERE email = 'ada@example.com'").run(ts);
    // Eingeladen, aber noch nie angemeldet: kennt die Oberfläche noch nicht
    old.prepare(insert).run('ida@example.com', 'Ida Eingeladen', 'scrypt$hash', ts, ts);
    old.close();

    const db = openDatabase(file);
    try {
      expect(parseTours((db.prepare("SELECT tours FROM users WHERE email = 'ada@example.com'").get() as { tours: string | null }).tours)).toEqual({ offers: false, seen: [] });
      expect(parseTours((db.prepare("SELECT tours FROM users WHERE email = 'ida@example.com'").get() as { tours: string | null }).tours)).toEqual({ offers: true, seen: [] });
      // Wer danach dazukommt, bekommt sie angeboten
      db.prepare(insert).run('neu@example.com', 'Nora Neu', 'scrypt$hash', ts, ts);
      expect(parseTours((db.prepare("SELECT tours FROM users WHERE email = 'neu@example.com'").get() as { tours: string | null }).tours)).toEqual({ offers: true, seen: [] });
    } finally {
      db.close();
    }
  });

  it('v25 → current: wer Seiten ansehen durfte, sieht weiterhin die Statistiken', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-migrate-'));
    const file = path.join(dir, 'alt.sqlite');
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    migrate(old, 25);
    const ts = '2026-01-02T03:04:05.000Z';
    const insert = old.prepare('INSERT INTO roles (name, description, permissions, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
    insert.run('Administrator', '', JSON.stringify(['*']), 1, ts, ts);
    insert.run('Redaktion', '', JSON.stringify(['pages.view', 'pages.edit', 'media.view']), 0, ts, ts);
    insert.run('Nur Medien', '', JSON.stringify(['media.view', 'media.manage']), 0, ts, ts);
    insert.run('Leer', '', '[]', 0, ts, ts);
    old.close();

    const db = openDatabase(file);
    try {
      const of = (name: string) => JSON.parse((db.prepare('SELECT permissions FROM roles WHERE name = ?').get(name) as { permissions: string }).permissions) as string[];
      // Bisher hing die Statistik an „Seiten ansehen“ – beim Update verliert niemand etwas
      expect(of('Redaktion')).toEqual(['pages.view', 'pages.edit', 'media.view', 'stats.view']);
      expect(of('Administrator')).toEqual(['*']);
      expect(of('Nur Medien')).toEqual(['media.view', 'media.manage']);
      expect(of('Leer')).toEqual([]);
    } finally {
      db.close();
    }
  });
});
