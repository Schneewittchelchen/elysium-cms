import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, ADMIN, type TestApp } from './helpers';

/** Prüfrunde 0.6.1: Tokens nach Kontowiederherstellung, Anmelde-Bremse bei IPv6, Übersetzungs-Status, Rollen, Token-Liste */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: string, url: string, payload?: unknown, cookie = t.token) => t.req({ method: method as 'GET', url, payload: payload as object, cookie });
const PW = 'auch-geheim-456';

async function role(name: string, permissions: string[], pageMounts: number[] = []) {
  const res = await api('POST', '/api/admin/roles', { name, permissions, pageMounts });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { id: number }).id;
}
async function user(email: string, roleIds: number[]) {
  const res = await api('POST', '/api/admin/users', { name: email, email, password: PW, roleIds });
  expect(res.statusCode, res.body).toBe(200);
  return { id: (res.json() as { id: number }).id, cookie: await t.login(email, PW) };
}
async function token(scope: 'mcp' | 'mcp-read' | 'delivery' | 'preview', cookie = t.token, currentPassword = ADMIN.password) {
  const res = await api('POST', '/api/admin/tokens', { name: `Token ${scope}`, scope, currentPassword }, cookie);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { id: number; token: string }).token;
}
const rpc = (bearer: string, method: string, params?: unknown) =>
  t.app.inject({
    method: 'POST',
    url: '/api/mcp',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
    payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
const agentWorks = async (bearer: string) => {
  const res = await rpc(bearer, 'tools/call', { name: 'list_pages', arguments: {} });
  return res.statusCode === 200 && res.json().result?.isError === false;
};
const delivery = (bearer: string, preview = false) =>
  t.app.inject({ method: 'GET', url: `/api/delivery/navigation${preview ? '?preview=1' : ''}`, headers: { authorization: `Bearer ${bearer}` } });

describe('AUTH-4: Übersetzung speichern ohne Status', () => {
  it('behält den bisherigen Status und die SEO-Angaben – über die API und über MCP', async () => {
    t = await createTestApp();
    t.ctx.settings.setSite({ ...t.ctx.settings.site(), languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] });
    const p = (await api('POST', '/api/admin/pages', { title: 'Seite' })).json().id;
    await api('PATCH', `/api/admin/pages/${p}`, { status: 'published' });
    const a = await api('PUT', `/api/admin/pages/${p}/translations/en`, { title: 'Page', slug: 'page', status: 'published', meta: { seoDescription: 'Desc' } });
    expect(a.statusCode, a.body).toBe(200);
    const status = async () => (await api('GET', `/api/admin/pages/${p}/translations/en`)).json().translation as { status: string; meta: Record<string, unknown> };

    const b = await api('PUT', `/api/admin/pages/${p}/translations/en`, { title: 'Page', slug: 'page', meta: { seoTitle: 'New SEO' } });
    expect(b.statusCode, b.body).toBe(200);
    expect((await status()).status).toBe('published');

    const agent = await token('mcp');
    const res = await rpc(agent, 'tools/call', { name: 'set_page_translation', arguments: { pageId: p, lang: 'en', title: 'Page 2', slug: 'page' } });
    expect(res.json().result?.isError, res.body).toBe(false);
    const after = await status();
    expect(after.status).toBe('published');
    expect(after.meta.seoTitle).toBe('New SEO');

    // Ausdrücklich zurück auf Entwurf geht weiterhin
    expect((await api('PUT', `/api/admin/pages/${p}/translations/en`, { title: 'Page 2', slug: 'page', status: 'draft' })).statusCode).toBe(200);
    expect((await status()).status).toBe('draft');
  });

  it('Ohne Veröffentlichungsrecht: Speichern ohne Status ist kein Versuch zu veröffentlichen', async () => {
    t = await createTestApp();
    t.ctx.settings.setSite({ ...t.ctx.settings.site(), languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] });
    const p = (await api('POST', '/api/admin/pages', { title: 'Seite' })).json().id;
    expect((await api('PUT', `/api/admin/pages/${p}/translations/en`, { title: 'Page', slug: 'page', status: 'published' })).statusCode).toBe(200);
    const r = await role('Übersetzung', ['pages.view', 'pages.edit']);
    const u = await user('red@example.com', [r]);
    const res = await api('PUT', `/api/admin/pages/${p}/translations/en`, { title: 'Page', slug: 'page' }, u.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('published');
  });
});

describe('AUTH-7: Rolle, deren Seitenbereich im Papierkorb liegt', () => {
  it('lässt sich weiter bearbeiten und bleibt eingeschränkt; neue fehlende Seiten werden abgelehnt', async () => {
    t = await createTestApp();
    const p = (await api('POST', '/api/admin/pages', { title: 'Bereich' })).json().id;
    const r = await role('R', ['pages.view'], [p]);
    expect((await api('DELETE', `/api/admin/pages/${p}`)).statusCode).toBe(200);
    const res = await api('PATCH', `/api/admin/roles/${r}`, { name: 'R neu', description: '', permissions: ['pages.view', 'pages.edit'], pageMounts: [p] });
    expect(res.statusCode, res.body).toBe(200);
    const saved = ((await api('GET', '/api/admin/roles')).json() as { id: number; pageMounts: number[] }[]).find((x) => x.id === r)!;
    expect(saved.pageMounts).toEqual([p]);
    expect((await api('PATCH', `/api/admin/roles/${r}`, { name: 'R neu', permissions: ['pages.view'], pageMounts: [p, 99999] })).statusCode).toBe(400);
    expect((await api('POST', '/api/admin/roles', { name: 'Neu', permissions: ['pages.view'], pageMounts: [p] })).statusCode).toBe(400);
  });
});
