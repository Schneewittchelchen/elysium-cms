import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import aiPages, { setModelRequestForTests } from '../../extensions/ai-pages/index';
import { restoreBackup } from '../src/core/backups';
import { openDatabase } from '../src/db/connection';
import { migrate } from '../src/db/migrations';
import { ADMIN, createTestApp, onMysql, type TestApp } from './helpers';

/** Prüfrunde vor 0.9.1 */
let t: TestApp;
const temps: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  setModelRequestForTests(null);
  await t?.close();
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-091-'));
  temps.push(dir);
  return dir;
};
const api = (method: string, url: string, payload?: unknown, cookie = t.token) => t.req({ method: method as 'GET', url, payload: payload as object, cookie });
const PW = 'auch-geheim-456';
async function user(email: string, permissions: string[], pageMounts: number[] = []) {
  const role = (await api('POST', '/api/admin/roles', { name: email, permissions, pageMounts })).json() as { id: number };
  const res = await api('POST', '/api/admin/users', { name: email, email, password: PW, roleIds: [role.id] });
  expect(res.statusCode, res.body).toBe(200);
  return t.login(email, PW);
}
const pageByPath = async (p: string) => ((await api('GET', '/api/admin/pages')).json() as { id: number; path: string; status: string }[]).find((x) => x.path === p)!;

describe('Passwort-Prüfungen, die gleichzeitig laufen', () => {
  it('viele gleichzeitige Versuche umgehen die Sperre nach fünf falschen Passwörtern nicht', async () => {
    t = await createTestApp();
    const guess = (currentPassword: string) => api('PATCH', '/api/auth/me', { name: ADMIN.name, email: 'neu@example.com', currentPassword });
    const codes = (await Promise.all([...Array.from({ length: 30 }, (_, i) => guess(`falsch-${i}-falsch`)), guess(ADMIN.password)])).map((r) => r.statusCode);
    expect(codes.filter((c) => c === 400).length).toBeLessThanOrEqual(5);
    expect(codes.at(-1)).toBe(429);
  });

  const login = () => t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: ADMIN.email, password: ADMIN.password }, headers: { 'x-requested-with': 'elysium' } });
  it.each([
    ['das Passwort geändert', "UPDATE users SET password_hash = 'neu'", 401],
    ['das Konto abgeschaltet', 'UPDATE users SET is_active = 0', 0],
    ['der zweite Faktor eingeschaltet', "UPDATE users SET totp_enabled_at = '2026-12-22T00:00:00.000Z'", 200],
  ])('wird während der Anmeldung %s, gibt es keine Sitzung', async (_, sql, status) => {
    t = await createTestApp();
    // Die Änderung landet genau zwischen dem Lesen des Kontos und dem Ende der Passwort-Prüfung
    const prepare = t.ctx.db.prepare.bind(t.ctx.db);
    let done = false;
    vi.spyOn(t.ctx.db, 'prepare').mockImplementation(((q: string) => {
      const stmt = prepare(q);
      if (!done && q.includes('totp_enabled_at FROM users WHERE email')) {
        done = true;
        queueMicrotask(() => prepare(sql).run());
      }
      return stmt;
    }) as never);
    const res = await login();
    expect(done).toBe(true);
    if (status) expect(res.statusCode).toBe(status);
    else expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.headers['set-cookie']).toBeUndefined();
    if (status === 200) expect(res.json()).toMatchObject({ ok: false, twoFactor: true });
  });
});

describe('Weiterleitungen', () => {
  it('ein Entwurf entfernt keine öffentliche Weiterleitung', async () => {
    t = await createTestApp();
    const page = (await api('POST', '/api/admin/pages', { title: 'Alpha', parentId: null })).json() as { id: number };
    expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/pages/${page.id}`, { slug: 'beta' })).statusCode).toBe(200);
    const status = async () => (await t.app.inject({ method: 'GET', url: '/page/alpha' })).statusCode;
    const before = await status();
    expect([200, 301, 302]).toContain(before);
    const author = await user('autor@example.com', ['pages.view', 'pages.edit', 'pages.create']);
    const draft = (await api('POST', '/api/admin/pages', { title: 'Entwurf', parentId: null }, author)).json() as { id: number };
    expect((await api('PATCH', `/api/admin/pages/${draft.id}`, { slug: 'alpha' }, author)).statusCode).toBe(200);
    expect(t.ctx.redirects.find('/alpha')?.toPageId).toBe(page.id);
    expect(await status()).toBe(before);
  });
});

describe('Reihenfolge veröffentlichter Seiten', () => {
  it('ändert nur, wer veröffentlichen darf – Entwürfe sortiert jeder Bearbeiter', async () => {
    t = await createTestApp();
    const page = async (title: string, publish: boolean) => {
      const p = (await api('POST', '/api/admin/pages', { title, parentId: null })).json() as { id: number };
      if (publish) expect((await api('POST', `/api/admin/pages/${p.id}/publish`, {})).statusCode).toBe(200);
      return p.id;
    };
    await page('Alpha', true);
    const beta = await page('Beta', true);
    const draft = await page('Entwurf', false);
    const editor = await user('autor@example.com', ['pages.view', 'pages.edit']);
    const publisher = await user('chef@example.com', ['pages.view', 'pages.edit', 'pages.publish']);
    const nav = async () => (await t.app.inject({ method: 'GET', url: '/api/delivery/navigation' })).body;
    const before = await nav();
    const move = (id: number, cookie: string) => api('POST', `/api/admin/pages/${id}/move`, { parentId: null, index: 0 }, cookie);
    expect((await move(beta, editor)).statusCode).toBe(403);
    expect((await move(draft, editor)).statusCode).toBe(200);
    expect(await nav()).toBe(before);
    expect((await move(beta, publisher)).statusCode).toBe(200);
    expect(await nav()).not.toBe(before);
  });
});

describe('Globale Blöcke aus fremden Seitenbereichen', () => {
  async function blocks() {
    t = await createTestApp();
    await api('POST', '/api/admin/content-types', { key: 'absatz', name: 'Absatz', kind: 'element', fields: [{ key: 'headline', label: 'Ü', type: 'text' }] });
    const page = async (title: string) => ((await api('POST', '/api/admin/pages', { title, parentId: null })).json() as { id: number }).id;
    const own = await page('Eigene');
    const foreign = await page('Fremde');
    const block = (await api('POST', '/api/admin/blocks', { name: 'Geheim', type: 'absatz' })).json() as { id: number };
    const insert = (pageId: number) => api('POST', `/api/admin/pages/${pageId}/elements/from-block`, { blockId: block.id });
    const editor = await user('bereich@example.com', ['pages.view', 'pages.edit', 'pages.publish'], [own]);
    const seen = async () => ((await api('GET', '/api/admin/blocks', undefined, editor)).json() as { id: number; locked?: boolean; data: { headline?: string } }[]).find((b) => b.id === block.id)!;
    const write = (headline: string) => api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline } });
    return { own, foreign, block, insert, editor, seen, write };
  }

  it('bleiben verborgen und gesperrt, wenn die fremde Seite im Papierkorb liegt', async () => {
    const { foreign, block, insert, editor, seen, write } = await blocks();
    expect((await insert(foreign)).statusCode).toBe(200);
    expect((await write('Entwurf')).statusCode).toBe(200);
    expect((await seen()).locked).toBe(true);
    expect((await api('DELETE', `/api/admin/pages/${foreign}`)).statusCode).toBe(200);
    expect(await seen()).toMatchObject({ locked: true, data: {} });
    expect((await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: 'x' } }, editor)).statusCode).toBe(403);
    expect((await api('DELETE', `/api/admin/blocks/${block.id}`, undefined, editor)).statusCode).toBe(403);
  });

  it('kommen nicht über eine alte Version der eigenen Seite herein', async () => {
    const { own, foreign, insert, editor, seen, write } = await blocks();
    // Früher stand der Block (mit harmlosem Inhalt) auf der eigenen Seite
    const el = (await insert(own)).json() as { id?: number; elements?: { id: number }[] };
    expect((await write('Harmlos')).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${own}/publish`, {})).statusCode).toBe(200);
    const version = ((await api('GET', `/api/admin/pages/${own}/versions`)).json() as { id: number }[])[0]!.id;
    const id = el.id ?? el.elements?.[0]?.id ?? ((await api('GET', `/api/admin/pages/${own}`)).json() as { elements: { id: number }[] }).elements[0]!.id;
    expect((await api('DELETE', `/api/admin/elements/${id}`)).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${own}/publish`, {})).statusCode).toBe(200);
    expect((await insert(foreign)).statusCode).toBe(200);
    expect((await write('Entwurf')).statusCode).toBe(200);
    expect((await seen()).locked).toBe(true);

    expect((await api('POST', `/api/admin/versions/${version}/restore`, {}, editor)).statusCode).toBe(200);
    const [restored] = ((await api('GET', `/api/admin/pages/${own}`, undefined, editor)).json() as { elements: { data: { headline: string }; settings: { blockId?: number } }[] }).elements;
    expect(restored!.data.headline).not.toBe('Entwurf');
    expect(restored!.settings.blockId).toBeUndefined();
    expect((await seen()).locked).toBe(true);
  });
});

describe('Seiten-Assistent', () => {
  const MODULE = '/api/admin/modules/ai-pages/assistent';
  const EMPTY = { read: [], createImages: [], createTypes: [], createPages: [], updatePages: [], deletePages: [], done: true, summary: '' };
  type View = { refresh?: number; blocks: { type: string; items?: { action: string; row?: string }[] }[] };
  const view = async (cookie = t.token) => ((await api('GET', MODULE, undefined, cookie)).json() as { view: View }).view;
  const act = (name: string, body: unknown = {}, cookie = t.token) => api('POST', `${MODULE}/actions/${name}`, body, cookie);
  const confirmRow = async () => (await view()).blocks.find((b) => b.type === 'actions')?.items?.find((i) => i.action === 'bestaetigen')?.row;
  async function start(confirm: boolean, steps: object[]) {
    t = await createTestApp({ demo: true, extensions: [aiPages] });
    expect((await api('POST', '/api/admin/extensions/ai-pages/enable')).statusCode).toBe(200);
    expect((await api('PUT', '/api/admin/extensions/ai-pages/settings', { confirm })).statusCode).toBe(200);
    setModelRequestForTests(async () => ({ stopReason: 'end_turn', text: JSON.stringify({ ...EMPTY, ...(steps.shift() ?? {}) }) }));
  }
  const idle = async (cookie = t.token) => vi.waitFor(async () => expect((await view(cookie)).refresh).toBeFalsy(), 5000);
  const newPage = (title: string) => ({ title, parent: '', seoTitle: '', seoDescription: '', elements: [] });

  it('eine Bestätigung gilt nur für den Vorschlag, der zu sehen war', async () => {
    await start(true, [
      { createPages: [newPage('Erste')], done: false },
      { createPages: [newPage('Zweite')] },
    ]);
    expect((await act('ausfuehren', { values: { prompt: 'x' } })).statusCode).toBe(200);
    const first = await vi.waitFor(async () => {
      const row = await confirmRow();
      expect(row).toBeTruthy();
      return row!;
    }, 5000);
    expect((await act('bestaetigen')).statusCode).toBe(422);
    expect((await act('bestaetigen', { row: first })).statusCode).toBe(200);
    await vi.waitFor(async () => {
      const row = await confirmRow();
      expect(row).toBeTruthy();
      expect(row).not.toBe(first);
    }, 5000);
    // Zweiter Klick aus einem alten Tab
    const stale = await act('bestaetigen', { row: first });
    expect(stale.statusCode).toBe(422);
    expect(await pageByPath('/zweite')).toBeUndefined();
    expect((await act('verwerfen')).statusCode).toBe(200);
    await idle();
  });

  it('Zurücknehmen nimmt keinen veröffentlichten Datensatz ohne das Recht dazu offline', async () => {
    await start(false, []);
    expect((await api('POST', '/api/admin/content-types', { key: 'news', name: 'News', kind: 'record', fields: [{ key: 'title', label: 'Titel', type: 'text', required: true }, { key: 'teaser', label: 'Teaser', type: 'textarea' }] })).statusCode).toBe(200);
    const steps: object[] = [{ createRecords: [{ type: 'news', data: { title: 'Neue Werkstatt', teaser: 'Wir sind umgezogen.' } }] }];
    setModelRequestForTests(async () => ({ stopReason: 'end_turn', text: JSON.stringify({ ...EMPTY, ...(steps.shift() ?? {}) }) }));
    expect((await act('ausfuehren', { values: { prompt: 'x' } })).statusCode).toBe(200);
    await idle();
    const rec = t.ctx.db.prepare("SELECT id FROM records WHERE type_key = 'news' AND data LIKE '%Neue Werkstatt%'").get() as { id: number };
    expect((await api('POST', `/api/admin/records/${rec.id}/publish`, {})).statusCode).toBe(200);
    const editor = await user('red@example.com', ['pages.view', 'pages.edit', 'records.edit', 'ext.ai-pages.generate']);
    expect((await act('zuruecknehmen', {}, editor)).statusCode).toBe(422);
    expect(t.ctx.db.prepare('SELECT 1 FROM records WHERE id = ?').get(rec.id)).toBeTruthy();
    expect((await act('zuruecknehmen')).statusCode).toBe(200);
  });

  it('Zurücknehmen holt kein Element von einer Seite außerhalb des eigenen Bereichs', async () => {
    await start(false, []);
    const produkte = await pageByPath('/produkte');
    const kontakt = await pageByPath('/kontakt');
    const editor = await user('bereich@example.com', ['pages.view', 'pages.edit', 'ext.ai-pages.generate'], [produkte.id]);
    const uid = (t.ctx.db.prepare("SELECT id FROM users WHERE email = 'bereich@example.com'").get() as { id: number }).id;
    const el = t.ctx.elements.forPage(produkte.id)[0]!;
    // Wie nach „Mit KI ausfüllen“: Der Auftrag kennt die Fassung davor – danach zieht das Element auf eine andere Seite um
    const columns = (t.ctx.db.prepare("SELECT name FROM pragma_table_info('ext_ai_pages_runs')").all() as { name: string }[]).map((c) => c.name);
    expect(columns).toContain('journal');
    const snapshot = t.ctx.elements.snapshot(el.id);
    expect((await act('ausfuehren', { values: { prompt: 'x' } }, editor)).statusCode).toBe(200);
    await idle(editor);
    t.ctx.db.prepare("UPDATE ext_ai_pages_runs SET status = 'done', journal = ? WHERE user_id = ?").run(JSON.stringify([{ t: 'element.reset', snapshot }]), uid);
    t.ctx.db.prepare('UPDATE content_elements SET page_id = ? WHERE id = ?').run(kontakt.id, el.id);
    expect((await act('zuruecknehmen', {}, editor)).statusCode).toBe(422);
    expect(t.ctx.elements.get(el.id)!.pageId).toBe(kontakt.id);
  });
});

describe('Datenbank-Kopien und Zurückspielen', () => {
  it.skipIf(process.platform === 'win32')('Kopien vor einem Umbau liest nur der eigene Benutzer – auch schon vorhandene', () => {
    const dir = tmp();
    const file = path.join(dir, 'elysium.sqlite');
    const old = new Database(file);
    migrate(old, 7);
    old.prepare("INSERT INTO users (name, email, password_hash, created_at, updated_at) VALUES ('A', 'a@example.com', 'x', '', '')").run();
    old.close();
    const earlier = path.join(dir, 'mediend.vor-v8.bak.sqlite');
    fs.writeFileSync(earlier, 'alt', { mode: 0o644 });
    fs.chmodSync(earlier, 0o644);
    openDatabase(file).close();
    const copies = fs.readdirSync(dir).filter((f) => f.endsWith('.bak.sqlite'));
    expect(copies.length).toBeGreaterThanOrEqual(2);
    for (const f of copies) expect((fs.statSync(path.join(dir, f)).mode & 0o777).toString(8), f).toBe('600');
  });

  it.skipIf(onMysql)('bricht das Zurückspielen ab, bleibt die laufende Datenbank unversehrt', async () => {
    const dir = tmp();
    t = await createTestApp({ config: { dataDir: dir, dbFile: path.join(dir, 'elysium.sqlite'), uploadsDir: path.join(dir, 'uploads') } });
    const backup = await t.ctx.backups.create('manual');
    t.ctx.db.prepare("UPDATE users SET name = 'Danach'").run();
    const paths = { dataDir: dir, dbFile: path.join(dir, 'elysium.sqlite'), uploadsDir: path.join(dir, 'uploads') };
    t.ctx.db.pragma('wal_checkpoint(TRUNCATE)');
    const copy = fs.copyFileSync;
    vi.spyOn(fs, 'copyFileSync').mockImplementation((from, to, mode) => {
      if (String(from).includes(backup.name) && String(from).endsWith('elysium.sqlite')) {
        fs.writeFileSync(to as string, fs.readFileSync(from as string).subarray(0, 50_000));
        throw Object.assign(new Error('kein Platz'), { code: 'ENOSPC' });
      }
      return copy(from, to, mode);
    });
    expect(() => restoreBackup(paths, backup.name)).toThrow('kein Platz');
    vi.restoreAllMocks();
    const db = new Database(paths.dbFile, { readonly: true });
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.prepare('SELECT name FROM users').get()).toEqual({ name: 'Danach' });
    db.close();
    expect(fs.readdirSync(dir).filter((f) => f.includes('.neu'))).toEqual([]);
  });
});
