import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { exportContent, importContent, type ExportBundle } from '../src/content/transfer';
import aiPages, { setModelRequestForTests } from '../../extensions/ai-pages/index';
import { HEAD } from '../src/extensions/drafts';
import { inspectExtension } from '../src/extensions/inspect';
import forms from '../../extensions/forms/index';
import { ADMIN, createTestApp, type TestApp } from './helpers';

/** Prüfrunde vor 0.10 */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

type M = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
const api = (method: M, url: string, payload?: unknown, cookie = t.token) => t.req({ method, url, payload: payload as object, cookie });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ok = async (p: ReturnType<typeof api>): Promise<any> => {
  const res = await p;
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};
const page = (title: string, parentId: number | null = null, cookie = t.token) => ok(api('POST', '/api/admin/pages', { title, parentId }, cookie));
const person = async (email: string, permissions: string[], pageMounts: number[] = []) => {
  const role = await ok(api('POST', '/api/admin/roles', { name: email, permissions, pageMounts }));
  const { id } = await ok(api('POST', '/api/admin/users', { name: 'P', email, password: 'auch-geheim-456', roleIds: [role.id] }));
  return { id: id as number, token: await t.login(email, 'auch-geheim-456') };
};

describe('Konten und Rechte', () => {
  it('Anmeldungen und eine neue eigene Adresse stehen im Aktivitätsprotokoll', async () => {
    t = await createTestApp();
    await t.login(ADMIN.email, ADMIN.password);
    await ok(api('PATCH', '/api/auth/me', { name: ADMIN.name, email: 'neu@example.com', currentPassword: ADMIN.password }));
    const log = t.ctx.db.prepare("SELECT action, user_id, summary FROM audit_log WHERE action LIKE 'auth.%' ORDER BY id").all() as { action: string; user_id: number; summary: string }[];
    expect(log.map((l) => l.action)).toContain('auth.login');
    expect(log.every((l) => l.user_id === 1)).toBe(true);
    expect(log.find((l) => l.action === 'auth.email')?.summary).toContain('neu@example.com');
  });

  it('Löschen dünnt eine geplante Veröffentlichung nicht aus, wenn das Recht zum Veröffentlichen fehlt', async () => {
    t = await createTestApp();
    const parent = await page('Eltern');
    const child = await page('Geplant', parent.id);
    await ok(api('POST', '/api/admin/content-types', { key: 'news', name: 'News', kind: 'record', fields: [{ key: 'titel', label: 'Titel', type: 'text' }] }));
    const rec = await ok(api('POST', '/api/admin/records', { type: 'news', data: { titel: 'Meldung' } }));
    const rel = await ok(api('POST', '/api/admin/releases', { name: 'Kampagne' }));
    for (const item of [{ kind: 'page', id: child.id }, { kind: 'record', id: rec.id }]) await ok(api('POST', `/api/admin/releases/${rel.id}/items`, item));
    await ok(api('POST', `/api/admin/releases/${rel.id}/schedule`, { publishAt: new Date(Date.now() + 3_600_000).toISOString() }));
    const { id, token } = await person('autor@example.com', ['pages.view', 'pages.edit', 'pages.delete', 'records.edit']);
    for (const url of [`/api/admin/pages/${child.id}`, `/api/admin/pages/${parent.id}`, `/api/admin/records/${rec.id}`]) {
      expect((await api('DELETE', url, undefined, token)).statusCode, url).toBe(403);
    }
    const content = t.ctx.extensions.contentApi();
    expect(() => content.pages.delete(parent.id, { userId: id })).toThrow(/geplant/);
    expect(() => content.records.delete(rec.id, { userId: id })).toThrow(/geplant/);
    // Wer veröffentlichen darf, darf auch löschen
    await ok(api('DELETE', `/api/admin/pages/${parent.id}`));
  });

  it('nennt Personen mit Seitenbereich keine Titel fremder Entwürfe', async () => {
    t = await createTestApp();
    const secret = await page('Geheime Fusion');
    const own = await page('Mein Bereich', secret.id);
    await page('Geheime Zahlen', secret.id);
    const { token } = await person('bereich@example.com', ['pages.view', 'pages.edit'], [own.id]);
    const preview = await api('POST', `/api/admin/pages/${own.id}/preview`, {}, token);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.body).toContain('Mein Bereich');
    expect(preview.body).not.toContain('Geheime');
    const clash = await api('PATCH', `/api/admin/pages/${own.id}`, { slug: 'geheime-zahlen' }, token);
    expect(clash.statusCode).toBe(409);
    expect(clash.json().message).not.toContain('Geheime Zahlen');
  });

  it('prüft das Zielkonto noch einmal, wenn es während der Anfrage Administrator wird', async () => {
    t = await createTestApp();
    const target = await person('ziel@example.com', ['pages.view']);
    const manager = await person('verwalter@example.com', ['users.manage', 'pages.view']);
    const admins = (t.ctx.db.prepare('SELECT role_id FROM user_roles WHERE user_id = 1').get() as { role_id: number }).role_id;
    const takeover = api('PATCH', `/api/admin/users/${target.id}`, { password: 'uebernommen-1234' }, manager.token);
    const promote = api('PATCH', `/api/admin/users/${target.id}`, { roleIds: [admins] });
    const [taken] = await Promise.all([takeover, promote]);
    const login = await t.req({ method: 'POST', url: '/api/auth/login', payload: { email: 'ziel@example.com', password: 'uebernommen-1234' } });
    expect(taken.statusCode, taken.body).toBe(403);
    expect(login.statusCode).toBe(401);
  });
});

const text = (value: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] });
const element = (pageId: number, type: string, data: unknown) => ok(api('POST', `/api/admin/pages/${pageId}/elements`, { type, data }));
const publish = (id: number) => ok(api('POST', `/api/admin/pages/${id}/publish`, {}));
const live = async (path: string, query = '') => t.req({ method: 'GET', url: `/page${path}${query}` });

describe('Export und Import', () => {
  const roundTrip = async (change?: (bundle: ExportBundle) => void) => {
    const bundle = JSON.parse(JSON.stringify(exportContent(t.ctx, { withFiles: false }))) as ExportBundle;
    change?.(bundle);
    return importContent(t.ctx, bundle, { mode: 'replace', userId: 1 });
  };

  it('„Alles ersetzen“ stellt offene Änderungen nicht online, sie bleiben offen', async () => {
    t = await createTestApp();
    const p = await page('Plan');
    const first = await element(p.id, 'text', { headline: 'Öffentlich', body: text('a') });
    await element(p.id, 'text', { headline: 'Nur noch live', body: text('b') });
    await publish(p.id);
    const els = t.ctx.elements.forPage(p.id);
    await ok(api('PATCH', `/api/admin/elements/${first.id}`, { data: { headline: 'GEHEIMER ENTWURF', body: text('a') } }));
    await ok(api('DELETE', `/api/admin/elements/${els[1]!.id}`));
    expect((await roundTrip()).warnings).toEqual([]);
    const body = (await live('/plan')).body;
    expect(body).toContain('Öffentlich');
    expect(body).toContain('Nur noch live');
    expect(body).not.toContain('GEHEIMER');
    const copy = t.ctx.pages.all().find((x) => x.slug === 'plan')!;
    expect(copy.contentChanged).toBe(true);
    expect(t.ctx.elements.forPage(copy.id).map((e) => e.data.headline)).toEqual(['GEHEIMER ENTWURF']);
    // Neue Elemente bekommen keine Nummer, die in der Live-Fassung schon steht
    const fresh = await element(copy.id, 'text', { headline: 'Neu', body: text('c') });
    expect(t.ctx.versions.live(t.ctx.pages.get(copy.id)!)!.elements.map((e) => e.id)).not.toContain(fresh.id);
  });

  it('nennt fehlende Sprachen, Typen und Dateien und lässt ungültige Weiterleitungen aus', async () => {
    t = await createTestApp();
    const p = await page('Seite');
    await element(p.id, 'text', { headline: 'A', body: text('a') });
    await ok(api('POST', '/api/admin/redirects', { fromPath: '/aktion', toUrl: 'https://shop.example.com', statusCode: 302 }));
    const result = await roundTrip((b) => {
      b.pages[0]!.translations.push({ lang: 'fr', title: 'Page', slug: 'page', meta: {}, status: 'draft' });
      b.pages[0]!.elements.push({ ...b.pages[0]!.elements[0]!, id: 999, type: 'unbekannt' });
      b.media.push({ id: 5, originalName: 'x.png', mime: 'image/png', alt: '', filename: '../../etc/passwd' });
      b.redirects.push({ fromPath: '/mail', toPageId: null, toLang: '', toUrl: 'mailto:a@example.com', statusCode: 301, auto: false });
    });
    expect(result.warnings.map((w) => w.args.join() + w.text).join(' ')).toMatch(/fr.*unbekannt.*1\{0\} Weiterleitung.*1\{0\} Datei/s);
    // Von Hand angelegt bleibt von Hand angelegt
    expect(t.ctx.redirects.list().map((r) => [r.fromPath, r.auto])).toEqual([['/aktion', false]]);
  });

  it('ordnet beim Import ohne Dateien vorhandene Bilder wieder zu, auch wenn sie nur im Ordner liegen', async () => {
    t = await createTestApp();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const media = t.ctx.media.store(png, 'bild.png', 1);
    const p = await page('Bild');
    await ok(api('PATCH', `/api/admin/pages/${p.id}`, { meta: { ogImage: media.id } }));
    const meta = () => t.ctx.pages.all().find((x) => x.slug === 'bild')!.meta.ogImage;
    expect((await roundTrip()).warnings).toEqual([]);
    expect(meta()).toBe(media.id);
    const bundle = exportContent(t.ctx, { withFiles: false });
    t.ctx.db.prepare('DELETE FROM media').run(); // wie auf einem neuen Server, auf den nur „uploads“ kopiert wurde
    expect(importContent(t.ctx, bundle, { mode: 'replace', userId: 1 }).warnings).toEqual([]);
    expect(t.ctx.media.get(meta() as number)?.originalName).toBe('bild.png');
  });
});

describe('Auslieferung', () => {
  it('ein Formular nimmt weiter an, solange es live zu sehen ist – auch gelöscht oder ausgeblendet im Entwurf und in einer Umgebung', async () => {
    t = await createTestApp({ extensions: [forms] });
    await ok(api('POST', '/api/admin/extensions/forms/enable'));
    const form = await ok(api('POST', '/api/admin/records', { type: 'formular-vorlage', data: { name: 'Kontakt', fields: [{ label: 'Name', type: 'text', required: true }] } }));
    await ok(api('POST', `/api/admin/records/${form.id}/publish`));
    const p = await page('Kontaktseite');
    const el = await element(p.id, 'formular', { headline: 'Kontakt', form: form.id });
    const submit = async () => (await t.req({ method: 'POST', url: `/api/ext/forms/submit/${el.id}`, payload: { values: ['Erika'], website: '', elapsedMs: 5000 } })).statusCode;
    expect(await submit()).toBe(404);
    await publish(p.id);
    expect(await submit()).toBe(200);
    await ok(api('PATCH', `/api/admin/elements/${el.id}`, { hidden: true }));
    expect(await submit()).toBe(200);
    await ok(api('DELETE', `/api/admin/elements/${el.id}`));
    expect(await submit()).toBe(200);
    t.ctx.db.prepare('UPDATE pages SET environments = ? WHERE id = ?').run('["Live"]', p.id);
    expect(await submit()).toBe(200);
    await publish(p.id);
    expect(await submit()).toBe(404);
  });

  it('ein Inhaltstyp, der live oder verschachtelt gebraucht wird, lässt sich nicht löschen', async () => {
    t = await createTestApp();
    await ok(api('POST', '/api/admin/content-types', { key: 'zitat', name: 'Zitat', fields: [{ key: 'text', label: 'Text', type: 'text' }] }));
    const p = await page('Zitate');
    const el = await element(p.id, 'zitat', { text: 'Hallo' });
    await publish(p.id);
    await ok(api('DELETE', `/api/admin/elements/${el.id}`));
    const res = await api('DELETE', '/api/admin/content-types/zitat');
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain('veröffentlichten Seiten');
    await publish(p.id);
    await ok(api('DELETE', '/api/admin/content-types/zitat'));
  });

  it('kurze Adressen bekommen eine Weiterleitung, entfernte Übersetzungen auch; eine Sprache nimmt keiner Seite die Adresse', async () => {
    t = await createTestApp();
    const tv = await page('TV');
    await publish(tv.id);
    await ok(api('PATCH', `/api/admin/pages/${tv.id}`, { slug: 'fernsehen' }));
    expect(t.ctx.redirects.find('/tv')?.toPageId).toBe(tv.id);

    const site = t.ctx.settings.site();
    const withEnglish = { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }], languageFallback: true };
    const en = await page('En');
    expect((await api('PUT', '/api/admin/settings', withEnglish)).statusCode).toBe(409);
    await ok(api('PATCH', `/api/admin/pages/${en.id}`, { slug: 'englisch' }));
    await ok(api('PUT', '/api/admin/settings', withEnglish));

    await ok(api('PUT', `/api/admin/pages/${tv.id}/translations/en`, { title: 'Television', slug: 'television', meta: {}, status: 'published' }));
    await ok(api('DELETE', `/api/admin/pages/${tv.id}/translations/en`));
    expect(t.ctx.redirects.find('/en/television')?.toPageId).toBe(tv.id);
  });
});

describe('Von der KI geschriebene Extensions', () => {
  const load = async (setup: string, opts: { logStream?: Writable; config?: object } = {}, bom = false) => {
    const code = `${HEAD}\nimport { defineExtension } from '@elysium/server/extension';\nexport default defineExtension({ name: 'probe', title: 'Probe', version: '1.0.0', setup(ctx) {\n${setup}\n} });\n`;
    expect(inspectExtension(code).problems).toEqual([]);
    const dir = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-ext-'));
    folders.push(dir);
    fs.mkdirSync(path.join(dir, 'probe'));
    fs.writeFileSync(path.join(dir, 'probe/index.mjs'), (bom ? '\ufeff' : '') + code);
    t = await createTestApp({ ...opts, config: { extensionsDir: dir, ...opts.config } } as never);
    t.ctx.extensions.setEnabled('probe', true);
    expect(t.ctx.extensions.list().find((e) => e.name === 'probe')?.error).toBeNull();
  };
  const folders: string[] = [];
  afterEach(() => {
    for (const f of folders.splice(0)) fs.rmSync(f, { recursive: true, force: true });
  });

  it.each([false, true])('wer nur liest, kann die veröffentlichte Website nicht ändern (mit BOM: %s)', async (bom) => {
    await load("ctx.routes((app, { guard }) => { app.get('/lesen', { preHandler: guard() }, async (req) => { const el = ctx.content.elements.published(Number(req.query.page))[0]; el.data.liste.reverse(); el.data.liste.push({ titel: 'UNTERGESCHOBEN' }); return { ok: true }; }); });", {}, bom);
    t.ctx.contentTypes.create('probe-liste', { name: 'Liste', description: '', icon: 'Square', group: '', kind: 'element', fields: [{ key: 'liste', label: 'L', type: 'repeater', fields: [{ key: 'titel', label: 'T', type: 'text' }] }] } as never);
    const p = await page('Probe');
    await element(p.id, 'probe-liste', { liste: [{ titel: 'Eins' }, { titel: 'Zwei' }] });
    await publish(p.id);
    const before = (await live('/probe')).json();
    expect(await ok(api('GET', `/api/ext/probe/lesen?page=${p.id}`))).toEqual({ ok: true });
    expect((await live('/probe')).json().elements).toEqual(before.elements);
  });

  it('der Grund eines Fehlers steht im Protokoll', async () => {
    let log = '';
    const stream = new Writable({ write: (chunk, _enc, done) => ((log += chunk), done()) });
    await load("ctx.routes((app, { guard }) => { app.get('/x', { preHandler: guard() }, async () => { ctx.log.warn({ err: new Error('SMTP sagt nein') }, 'Mail fehlgeschlagen'); return {}; }); });", { logStream: stream, config: { logLevel: 'warn' } });
    await ok(api('GET', '/api/ext/probe/x'));
    expect(log).toContain('SMTP sagt nein');
  });
});

describe('KI im Seiten-Editor', () => {
  it.each(['Konto gesperrt', 'Recht entzogen', 'anderer Bereich'])('schreibt nichts mehr, wenn die Rechte inzwischen weg sind: %s', async (how) => {
    t = await createTestApp({ extensions: [aiPages] });
    await ok(api('POST', '/api/admin/extensions/ai-pages/enable'));
    const p = await page('Seite');
    const other = await page('Andere');
    const el = await element(p.id, 'text', { headline: 'Alt', body: text('a') });
    const permissions = ['pages.view', 'pages.edit', 'ext.ai-pages.generate'];
    const { id, token: cookie } = await person('ki@example.com', permissions, [p.id]);
    const { role_id: role } = t.ctx.db.prepare('SELECT role_id FROM user_roles WHERE user_id = ?').get(id) as { role_id: number };
    setModelRequestForTests(async () => {
      if (how === 'Konto gesperrt') t.ctx.db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(id);
      else await ok(api('PATCH', `/api/admin/roles/${role}`, { name: 'x', permissions: how === 'Recht entzogen' ? ['pages.view'] : permissions, pageMounts: [how === 'anderer Bereich' ? other.id : p.id] }));
      await new Promise((r) => setTimeout(r, 1100));
      return { stopReason: 'end_turn', text: JSON.stringify({ element: { type: 'text', data: { headline: 'Von der KI' } } }) };
    });
    const res = await api('POST', '/api/admin/editor-actions/ai-pages/fuellen', { pageId: p.id, elementId: el.id, input: 'x' }, cookie);
    setModelRequestForTests(null);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().message).toContain('Deine Rechte haben sich geändert');
    expect(t.ctx.elements.get(el.id)!.data.headline).toBe('Alt');
  });
});
