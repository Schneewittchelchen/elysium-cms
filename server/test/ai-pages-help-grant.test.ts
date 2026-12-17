import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { openDatabase } from '../src/db/connection';
import { migrate } from '../src/db/migrations';
import { createContext } from '../src/core/context';
import aiPages from '../../extensions/ai-pages/index';
import { createTestApp, type TestApp } from './helpers';

/**
 * Hilfs-Assistent: Bis 0.8 durfte jede angemeldete Person fragen, seit 0.9 hängt er am Recht `ext.ai-pages.help`.
 * Die Extension gibt es beim ersten Start mit der neuen Version einmal allen bestehenden Rollen – ohne Migration der
 * Datenbank (eine neue Schema-Version machte die Rückkehr zu 0.8 nur mit der Sicherung von vor dem Update möglich).
 */
const HELP = 'ext.ai-pages.help';
let dir = '';
let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = '';
});

/** Ein Start des Servers an dieser Datenbank: Kontext bauen, Extension laden, wieder schließen */
async function start(file: string) {
  const db = openDatabase(file);
  const config = loadConfig({ dataDir: dir, dbFile: file, uploadsDir: path.join(dir, 'uploads'), extensionsDir: path.join(dir, 'keine'), logLevel: 'silent', smtp: undefined });
  const ctx = createContext(db, config, Fastify({ logger: false }).log);
  await ctx.extensions.register(aiPages);
  db.close();
}

function rolesOf(file: string) {
  const db = new Database(file, { readonly: true });
  try {
    const rows = db.prepare('SELECT name, permissions FROM roles').all() as { name: string; permissions: string }[];
    return Object.fromEntries(rows.map((r) => [r.name, r.permissions]));
  } finally {
    db.close();
  }
}

/** Eine Datenbank im Stand von 0.8 (Schema 26) mit eigenen Rollen */
function oldDatabase() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-help-'));
  const file = path.join(dir, 'alt.sqlite');
  const old = new Database(file);
  old.pragma('foreign_keys = ON');
  migrate(old, 26);
  const ts = '2026-01-02T03:04:05.000Z';
  const insert = old.prepare('INSERT INTO roles (name, description, permissions, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  insert.run('Administrator', '', JSON.stringify(['*']), 1, ts, ts);
  insert.run('Redaktion', '', JSON.stringify(['pages.view', 'pages.edit']), 0, ts, ts);
  insert.run('Schon da', '', JSON.stringify(['pages.view', HELP]), 0, ts, ts);
  insert.run('Leer', '', '[]', 0, ts, ts);
  insert.run('Kaputt', '', 'kein json', 0, ts, ts);
  old.close();
  return file;
}

describe('Hilfs-Assistent: Recht beim Update', () => {
  it('bestehende Rollen bekommen das Recht beim ersten Start einmal – auch wenn die Extension ausgeschaltet ist', async () => {
    const file = oldDatabase();
    await start(file);
    const roles = rolesOf(file);
    expect(JSON.parse(roles.Redaktion!)).toEqual(['pages.view', 'pages.edit', HELP]);
    expect(JSON.parse(roles['Schon da']!)).toEqual(['pages.view', HELP]);
    expect(JSON.parse(roles.Leer!)).toEqual([HELP]);
    expect(JSON.parse(roles.Administrator!)).toEqual(['*']);
    expect(roles.Kaputt).toBe('kein json');
  });

  it('wer das Recht danach einer Rolle wegnimmt, bekommt es beim nächsten Start nicht zurück', async () => {
    const file = oldDatabase();
    await start(file);
    const db = new Database(file);
    db.prepare('UPDATE roles SET permissions = ? WHERE name = ?').run(JSON.stringify(['pages.view', 'pages.edit']), 'Redaktion');
    db.close();
    await start(file);
    await start(file);
    expect(JSON.parse(rolesOf(file).Redaktion!)).toEqual(['pages.view', 'pages.edit']);
  });

  it('neue Installation: die mitgelieferten Rollen haben es, und später läuft nichts mehr nach', async () => {
    t = await createTestApp({ extensions: [aiPages] });
    const roles = (await t.req({ method: 'GET', url: '/api/admin/roles', cookie: t.token })).json() as { id: number; name: string; permissions: string[] }[];
    for (const name of ['Redaktion', 'Autor']) expect(roles.find((r) => r.name === name)!.permissions).toContain(HELP);
    // Eine danach angelegte Rolle ohne das Recht bleibt ohne – auch nach einem weiteren Laden der Extension
    const created = await t.req({ method: 'POST', url: '/api/admin/roles', cookie: t.token, payload: { name: 'Ohne Hilfe', permissions: ['pages.view'], pageMounts: [] } });
    expect(created.statusCode, created.body).toBe(200);
    const marker = t.ctx.db.prepare('SELECT COUNT(*) AS n FROM ext_ai_pages_state').get() as { n: number };
    expect(marker.n).toBe(1);
  });
});
