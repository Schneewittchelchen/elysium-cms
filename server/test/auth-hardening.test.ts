import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, ADMIN, type TestApp } from './helpers';
import { totpAt, totpStep } from '../src/auth/totp';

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

describe('AUTH-1: Tokens nach Passwortwechsel und Zurücksetzen', () => {
  it('Ein Token anzulegen braucht das aktuelle Passwort', async () => {
    t = await createTestApp();
    // Wie beim Ändern der E-Mail-Adresse: ohne Passwort 400 mit Hinweis
    const missing = await api('POST', '/api/admin/tokens', { name: 'x', scope: 'mcp' });
    const emailChange = await api('PATCH', '/api/auth/me', { name: ADMIN.name, email: 'neu@example.com' });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toBe(emailChange.json().error);
    expect(missing.statusCode).toBe(emailChange.statusCode);
    expect((await api('POST', '/api/admin/tokens', { name: 'x', scope: 'mcp', currentPassword: 'falsch-falsch' })).statusCode).toBe(400);
    expect((await api('POST', '/api/admin/tokens', { name: 'x', scope: 'mcp', currentPassword: ADMIN.password })).statusCode).toBe(200);
  });

  it('Eigenes Passwort ändern widerruft Agent- und Preview-Tokens – Delivery-Tokens und fremde Tokens bleiben', async () => {
    t = await createTestApp();
    const r = await role('Tokenverwalter', ['pages.view', 'pages.edit', 'tokens.manage']);
    const victim = await user('victim@example.com', [r]);
    const agent = await token('mcp', victim.cookie, PW);
    const reader = await token('mcp-read', victim.cookie, PW);
    const preview = await token('preview', victim.cookie, PW);
    const live = await token('delivery', victim.cookie, PW);
    const adminAgent = await token('mcp');
    expect(await agentWorks(agent)).toBe(true);
    expect((await delivery(preview, true)).statusCode).toBe(200);

    const pw = await api('POST', '/api/auth/password', { currentPassword: PW, newPassword: 'ganz-neues-pw-789' }, victim.cookie);
    expect(pw.statusCode, pw.body).toBe(200);
    expect(pw.json().revokedTokens).toBe(3);

    expect(await agentWorks(agent)).toBe(false);
    expect(await agentWorks(reader)).toBe(false);
    expect((await delivery(preview, true)).statusCode).toBe(401);
    expect((await delivery(live)).statusCode).toBe(200);
    expect(await agentWorks(adminAgent)).toBe(true);
  });

  it('Passwort durch einen Admin neu gesetzt: Agent-Token gilt nicht mehr', async () => {
    t = await createTestApp();
    const r = await role('Tokenverwalter', ['pages.view', 'pages.edit', 'tokens.manage']);
    const victim = await user('victim@example.com', [r]);
    const agent = await token('mcp', victim.cookie, PW);
    // Andere Änderungen am Konto (Name) lassen den Token in Ruhe
    expect((await api('PATCH', `/api/admin/users/${victim.id}`, { name: 'Neuer Name' })).statusCode).toBe(200);
    expect(await agentWorks(agent)).toBe(true);
    expect((await api('PATCH', `/api/admin/users/${victim.id}`, { password: 'admin-setzt-neu-1' })).statusCode).toBe(200);
    expect(await agentWorks(agent)).toBe(false);
  });

  it('Anmeldeschutz zurückgesetzt: Agent- und Preview-Token gelten nicht mehr', async () => {
    t = await createTestApp();
    const r = await role('Tokenverwalter', ['pages.view', 'pages.edit', 'tokens.manage']);
    const victim = await user('victim@example.com', [r]);
    const agent = await token('mcp', victim.cookie, PW);
    const preview = await token('preview', victim.cookie, PW);
    expect((await api('POST', `/api/admin/users/${victim.id}/reset-security`)).statusCode).toBe(200);
    expect(await agentWorks(agent)).toBe(false);
    expect((await delivery(preview, true)).statusCode).toBe(401);
  });

  it('Authenticator-App einschalten und einen Passkey entfernen widerrufen Agent- und Preview-Tokens', async () => {
    t = await createTestApp();
    const r = await role('Tokenverwalter', ['pages.view', 'pages.edit', 'tokens.manage']);
    const victim = await user('victim@example.com', [r]);
    const agent = await token('mcp', victim.cookie, PW);
    const preview = await token('preview', victim.cookie, PW);
    const setup = await api('POST', '/api/auth/totp/setup', { currentPassword: PW }, victim.cookie);
    expect(setup.statusCode, setup.body).toBe(200);
    const enable = await api('POST', '/api/auth/totp/enable', { code: totpAt(setup.json().secret, totpStep()) }, victim.cookie);
    expect(enable.statusCode, enable.body).toBe(200);
    expect(enable.json().revokedTokens).toBe(2);
    expect(await agentWorks(agent)).toBe(false);
    expect((await delivery(preview, true)).statusCode).toBe(401);

    // Ein Passkey (etwa einer, den ein Fremder angelegt hat) wird entfernt
    const agent2 = await token('mcp', victim.cookie, PW);
    t.ctx.db
      .prepare("INSERT INTO passkeys (user_id, credential_id, public_key, alg, rp_id, name, created_at) VALUES (?, 'cred-x', 'key', -7, 'localhost', 'Fremd', ?)")
      .run(victim.id, new Date().toISOString());
    const pk = (t.ctx.db.prepare('SELECT id FROM passkeys WHERE user_id = ?').get(victim.id) as { id: number }).id;
    const removed = await api('DELETE', `/api/auth/passkeys/${pk}`, { currentPassword: PW }, victim.cookie);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json().revokedTokens).toBe(1);
    expect(await agentWorks(agent2)).toBe(false);
  });
});

describe('AUTH-2: Anmelde-Bremse mit IPv6', () => {
  const login = (password: string, ip: string, email = ADMIN.email) =>
    t.app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: ip, headers: { 'x-requested-with': 'elysium' }, payload: { email, password } });
  const lockedUntil = () => (t.ctx.db.prepare('SELECT locked_until FROM users WHERE email = ?').get(ADMIN.email) as { locked_until: string | null }).locked_until;

  it('Ein einzelner IPv6-Anschluss (viele /64-Netze) kann das Konto nicht für alle sperren', async () => {
    t = await createTestApp();
    for (let net = 0; net < 16; net++) {
      for (let i = 0; i < 5; i++) expect((await login('falsch-falsch-1', `2001:db8:0:${net.toString(16)}::${i + 1}`)).statusCode).toBe(401);
    }
    expect(lockedUntil()).toBeNull();
    expect((await login(ADMIN.password, '203.0.113.7')).statusCode).toBe(200);
    // Der Anschluss selbst pausiert – auch aus einem frischen /64-Netz desselben /48
    expect((await login(ADMIN.password, '2001:db8:0:ff::1')).statusCode).toBe(401);
  });

  it('Verteiltes Raten aus vielen Netzen sperrt das Konto weiterhin', async () => {
    t = await createTestApp();
    for (let net = 1; net <= 10; net++) {
      for (let i = 0; i < 5; i++) expect((await login('falsch-falsch-1', `2001:db8:${net.toString(16)}::${i + 1}`)).statusCode).toBe(401);
    }
    expect(lockedUntil()).not.toBeNull();
    expect((await login(ADMIN.password, '203.0.113.7')).statusCode).toBe(401);
  });

  it('Mit wenigen /48-Netzen (9) bleibt es bei etwa 50 Versuchen – diese Netze pausieren, niemand sonst wird ausgesperrt', async () => {
    t = await createTestApp();
    // Jeder Versuch aus einem frischen /64 – so greift die Pause je /64 (5) und je /48 (20) noch nicht
    let tries = 0;
    for (let round = 0; tries < 50; round++) {
      for (let net = 1; net <= 9 && tries < 50; net++, tries++) {
        expect((await login('falsch-falsch-1', `2001:db8:${net.toString(16)}:${round.toString(16)}::1`)).statusCode).toBe(401);
      }
    }
    // Alle neun Netze pausieren jetzt für dieses Konto – auch aus frischen /64 und mit dem richtigen Passwort
    for (let net = 1; net <= 9; net++) expect((await login(ADMIN.password, `2001:db8:${net.toString(16)}:ff::9`)).statusCode).toBe(401);
    expect(lockedUntil()).toBeNull();
    // Ein Tippfehler der echten Person aus einem zehnten Netz sperrt das Konto nicht
    expect((await login('vertippt-1234', '2001:db8:a::1')).statusCode).toBe(401);
    expect(lockedUntil()).toBeNull();
    expect((await login(ADMIN.password, '2001:db8:a::1')).statusCode).toBe(200);
    expect((await login(ADMIN.password, '203.0.113.7')).statusCode).toBe(200);
  });

  for (const nets of [8, 9]) {
    it(`Tippfehler und danach richtig angemeldet: der nächste Angriff aus ${nets} /48-Netzen sperrt weder das Konto noch pausiert er das eigene Netz`, async () => {
      t = await createTestApp();
      const home = '198.51.100.7';
      expect((await login('vertippt-1234', home)).statusCode).toBe(401);
      expect((await login(ADMIN.password, home)).statusCode).toBe(200);
      let tries = 0;
      for (let round = 0; tries < 50; round++) {
        for (let net = 1; net <= nets && tries < 50; net++, tries++) {
          expect((await login('falsch-falsch-1', `2001:db8:${net.toString(16)}:${round.toString(16)}::1`)).statusCode).toBe(401);
        }
      }
      expect(lockedUntil()).toBeNull();
      expect((await login(ADMIN.password, '2001:db8:1:ff::9')).statusCode).toBe(401);
      expect((await login(ADMIN.password, home)).statusCode).toBe(200);
    });
  }

  it('Zugriffsbegrenzung zählt ein IPv6-/64-Netz als einen Absender', async () => {
    t = await createTestApp();
    const codes: number[] = [];
    for (let i = 1; i <= 11; i++) codes.push((await login('egal-egal-1', `2001:db8:5:5::${i.toString(16)}`, 'niemand@example.com')).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});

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

describe('AUTH-8: Token-Liste', () => {
  it('Ohne Administrator-Rechte nur die eigenen Tokens sehen und widerrufen', async () => {
    t = await createTestApp();
    const adminToken = await api('POST', '/api/admin/tokens', { name: 'Admin-Agent', scope: 'mcp', currentPassword: ADMIN.password });
    const adminTokenId = (adminToken.json() as { id: number }).id;
    const r = await role('Tokenverwalter', ['tokens.manage']);
    const u = await user('tok@example.com', [r]);
    const own = await api('POST', '/api/admin/tokens', { name: 'Mein Frontend', scope: 'delivery', currentPassword: PW }, u.cookie);
    const ownId = (own.json() as { id: number }).id;

    const list = (await api('GET', '/api/admin/tokens', undefined, u.cookie)).json() as { id: number; name: string }[];
    expect(list.map((x) => x.name)).toEqual(['Mein Frontend']);
    expect((await api('DELETE', `/api/admin/tokens/${adminTokenId}`, undefined, u.cookie)).statusCode).toBe(404);
    expect((await api('DELETE', `/api/admin/tokens/${ownId}`, undefined, u.cookie)).statusCode).toBe(200);

    // Administratoren sehen und verwalten alle
    await api('POST', '/api/admin/tokens', { name: 'Noch eins', scope: 'delivery', currentPassword: PW }, u.cookie);
    const all = (await api('GET', '/api/admin/tokens')).json() as { name: string }[];
    expect(all.map((x) => x.name).sort()).toEqual(['Admin-Agent', 'Noch eins']);
  });
});
