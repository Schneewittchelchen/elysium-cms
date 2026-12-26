import { afterEach, describe, expect, it } from 'vitest';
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
