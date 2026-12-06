import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN, createTestApp, type TestApp } from './helpers';
import { SESSION_COOKIE } from '../src/auth/session';

let t: TestApp;
afterEach(async () => t?.close());

describe('Installation', () => {
  it('blockiert alles außer dem Wizard, solange nicht installiert', async () => {
    t = await createTestApp({ install: false });
    expect((await t.req({ method: 'GET', url: '/page' })).statusCode).toBe(503);
    expect((await t.req({ method: 'GET', url: '/api/admin/pages' })).statusCode).toBe(503);
    const meta = await t.req({ method: 'GET', url: '/api/meta' });
    expect(meta.json()).toMatchObject({ installed: false });
  });

  it('verlangt den richtigen Installations-Token', async () => {
    t = await createTestApp({ install: false });
    const res = await t.req({
      method: 'POST',
      url: '/api/install',
      payload: { token: 'falsch', site: { name: 'X' }, admin: ADMIN },
    });
    expect(res.statusCode).toBe(403);
    const verify = await t.req({ method: 'POST', url: '/api/install/verify', payload: { token: 'test-install-token' } });
    expect(verify.statusCode).toBe(200);
    expect(verify.json().checks.length).toBeGreaterThan(2);
  });

  it('lehnt schwache Passwörter ab', async () => {
    t = await createTestApp({ install: false });
    const res = await t.req({
      method: 'POST',
      url: '/api/install',
      payload: { token: 'test-install-token', site: { name: 'X' }, admin: { ...ADMIN, password: 'kurz' } },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().details.fields['admin.password']).toBeTruthy();
  });

  it('merkt sich je Benutzer die Sprache der Oberfläche', async () => {
    t = await createTestApp();
    const me = async () => (await t.req({ method: 'GET', url: '/api/auth/me', cookie: t.token })).json().user as { name: string; email: string; uiLanguage: string | null };
    const before = await me();
    expect(before.uiLanguage).toBeNull(); // noch nichts gewählt: Deutsch
    const save = (uiLanguage?: string) => t.req({ method: 'PATCH', url: '/api/auth/me', cookie: t.token, payload: { name: before.name, email: before.email, uiLanguage } });
    expect((await save('en')).statusCode).toBe(200);
    expect((await me()).uiLanguage).toBe('en');
    // Ohne Angabe bleibt die Wahl; eine Sprache, die es nicht gibt, wird abgelehnt
    expect((await save()).statusCode).toBe(200);
    expect((await me()).uiLanguage).toBe('en');
    expect((await save('xx')).statusCode).toBe(422);
    // In der Benutzerverwaltung lässt sich die Sprache für jede Person setzen
    const list = async () => (await t.req({ method: 'GET', url: '/api/admin/users', cookie: t.token })).json() as { id: number; uiLanguage: string | null }[];
    const own = (await list())[0]!;
    expect(own.uiLanguage).toBe('en');
    expect((await t.req({ method: 'PATCH', url: `/api/admin/users/${own.id}`, cookie: t.token, payload: { uiLanguage: 'de' } })).statusCode).toBe(200);
    expect((await list())[0]!.uiLanguage).toBe('de');
    expect((await me()).uiLanguage).toBe('de');
  });

  it('installiert genau einmal und meldet direkt an', async () => {
    t = await createTestApp();
    expect(t.token).toBeTruthy();
    const me = await t.req({ method: 'GET', url: '/api/auth/me', cookie: t.token });
    expect(me.json().user).toMatchObject({ email: ADMIN.email, permissions: ['*'] });
    const again = await t.req({
      method: 'POST',
      url: '/api/install',
      payload: { token: 'test-install-token', site: { name: 'X' }, admin: ADMIN },
    });
    expect(again.statusCode).toBe(409);
  });
});

describe('Anmeldung & Sicherheit', () => {
  it('meldet mit falschem Passwort generisch ab und sperrt nach 5 Fehlversuchen', async () => {
    t = await createTestApp();
    for (let i = 0; i < 5; i++) {
      const res = await t.req({ method: 'POST', url: '/api/auth/login', payload: { email: ADMIN.email, password: 'falsch-falsch' } });
      expect(res.statusCode).toBe(401);
    }
    // Gesperrt: auch das richtige Passwort scheitert – mit derselben Antwort wie sonst
    const locked = await t.req({ method: 'POST', url: '/api/auth/login', payload: { email: ADMIN.email, password: ADMIN.password } });
    expect(locked.statusCode).toBe(401);
    const unknown = await t.req({ method: 'POST', url: '/api/auth/login', payload: { email: 'nobody@example.com', password: 'egal-egal-egal' } });
    expect(locked.json().message).toBe(unknown.json().message);
  });

  it('antwortet bei unbekannter E-Mail identisch', async () => {
    t = await createTestApp();
    const res = await t.req({ method: 'POST', url: '/api/auth/login', payload: { email: 'nobody@example.com', password: 'egal-egal-egal' } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('INVALID_CREDENTIALS');
  });

  it('setzt ein httpOnly-, SameSite=Strict-Cookie', async () => {
    t = await createTestApp();
    const res = await t.req({ method: 'POST', url: '/api/auth/login', payload: { email: ADMIN.email, password: ADMIN.password } });
    const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE)!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Strict');
  });

  it('weist Admin-Requests ohne CSRF-Header ab', async () => {
    t = await createTestApp();
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/admin/pages',
      headers: { cookie: `${SESSION_COOKIE}=${t.token}` },
      payload: { title: 'Böse' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('CSRF');
  });

  it('verlangt Anmeldung für das Admin-API', async () => {
    t = await createTestApp();
    expect((await t.req({ method: 'GET', url: '/api/admin/pages' })).statusCode).toBe(401);
  });

  it('beendet die Session beim Logout', async () => {
    t = await createTestApp();
    await t.req({ method: 'POST', url: '/api/auth/logout', cookie: t.token });
    expect((await t.req({ method: 'GET', url: '/api/auth/me', cookie: t.token })).statusCode).toBe(401);
  });

  it('setzt Sicherheits-Header', async () => {
    t = await createTestApp();
    const res = await t.req({ method: 'GET', url: '/api/meta' });
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('Sperre unter Last', () => {
  it('zählt parallele Fehlversuche atomar und sperrt trotzdem', async () => {
    t = await createTestApp();
    await Promise.all(
      Array.from({ length: 9 }, () => t.req({ method: 'POST', url: '/api/auth/login', payload: { email: ADMIN.email, password: 'falsch-falsch' } })),
    );
    const res = await t.req({ method: 'POST', url: '/api/auth/login', payload: { email: ADMIN.email, password: ADMIN.password } });
    expect(res.statusCode).toBe(401);
  });
});

describe('Rollen & Rechte', () => {
  async function userWithRole(roleName: string, email: string) {
    const roles = (await t.req({ method: 'GET', url: '/api/admin/roles', cookie: t.token })).json() as { id: number; name: string }[];
    const role = roles.find((r) => r.name === roleName)!;
    const res = await t.req({
      method: 'POST',
      url: '/api/admin/users',
      cookie: t.token,
      payload: { name: roleName, email, password: 'auch-geheim-456', roleIds: [role.id] },
    });
    expect(res.statusCode).toBe(200);
    return t.login(email, 'auch-geheim-456');
  }

  it('Autoren dürfen bearbeiten, aber nicht veröffentlichen', async () => {
    t = await createTestApp();
    const author = await userWithRole('Autor', 'autor@example.com');
    const created = await t.req({ method: 'POST', url: '/api/admin/pages', cookie: author, payload: { title: 'Neu' } });
    expect(created.statusCode).toBe(200);
    const id = created.json().id;
    const publish = await t.req({ method: 'PATCH', url: `/api/admin/pages/${id}`, cookie: author, payload: { status: 'published' } });
    expect(publish.statusCode).toBe(403);
    const del = await t.req({ method: 'DELETE', url: `/api/admin/pages/${id}`, cookie: author });
    expect(del.statusCode).toBe(403);
  });

  it('verhindert Rechteausweitung durch Benutzerverwalter', async () => {
    t = await createTestApp();
    const role = await t.req({
      method: 'POST',
      url: '/api/admin/roles',
      cookie: t.token,
      payload: { name: 'HR', permissions: ['users.manage'] },
    });
    const roles = (await t.req({ method: 'GET', url: '/api/admin/roles', cookie: t.token })).json() as { id: number; name: string }[];
    const adminRole = roles.find((r) => r.name === 'Administrator')!;
    await t.req({
      method: 'POST',
      url: '/api/admin/users',
      cookie: t.token,
      payload: { name: 'HR', email: 'hr@example.com', password: 'auch-geheim-456', roleIds: [role.json().id] },
    });
    const hr = await t.login('hr@example.com', 'auch-geheim-456');

    const escalate = await t.req({
      method: 'POST',
      url: '/api/admin/users',
      cookie: hr,
      payload: { name: 'Evil', email: 'evil@example.com', password: 'auch-geheim-456', roleIds: [adminRole.id] },
    });
    expect(escalate.statusCode).toBe(403);

    const users = (await t.req({ method: 'GET', url: '/api/admin/users', cookie: hr })).json() as { id: number; email: string }[];
    const admin = users.find((u) => u.email === ADMIN.email)!;
    const takeover = await t.req({ method: 'PATCH', url: `/api/admin/users/${admin.id}`, cookie: hr, payload: { password: 'uebernahme-123' } });
    expect(takeover.statusCode).toBe(403);
  });

  it('ändert bei Teil-Updates keine Rollen und reaktiviert niemanden', async () => {
    t = await createTestApp();
    const author = await userWithRole('Autor', 'autor@example.com');
    void author;
    const users = (await t.req({ method: 'GET', url: '/api/admin/users', cookie: t.token })).json() as { id: number; email: string }[];
    const id = users.find((u) => u.email === 'autor@example.com')!.id;
    await t.req({ method: 'PATCH', url: `/api/admin/users/${id}`, cookie: t.token, payload: { isActive: false } });
    const rename = await t.req({ method: 'PATCH', url: `/api/admin/users/${id}`, cookie: t.token, payload: { name: 'Neuer Name' } });
    expect(rename.statusCode).toBe(200);
    const after = ((await t.req({ method: 'GET', url: '/api/admin/users', cookie: t.token })).json() as { id: number; isActive: boolean; roles: unknown[] }[]).find((u) => u.id === id)!;
    expect(after.isActive).toBe(false);
    expect(after.roles).toHaveLength(1);
    // Admin kann sich selbst umbenennen
    const self = users.find((u) => u.email === ADMIN.email)!.id;
    expect((await t.req({ method: 'PATCH', url: `/api/admin/users/${self}`, cookie: t.token, payload: { name: 'Ada' } })).statusCode).toBe(200);
  });

  it('Autoren können versteckte Inhalte nicht über Ordner oder Verschieben live schalten', async () => {
    t = await createTestApp();
    const author = await userWithRole('Autor', 'autor@example.com');
    const parent = (await t.req({ method: 'POST', url: '/api/admin/pages', cookie: t.token, payload: { title: 'Geheim' } })).json();
    const kid = (await t.req({ method: 'POST', url: '/api/admin/pages', cookie: t.token, payload: { title: 'Kind', parentId: parent.id } })).json();
    await t.req({ method: 'PATCH', url: `/api/admin/pages/${kid.id}`, cookie: t.token, payload: { status: 'published' } });
    expect((await t.req({ method: 'GET', url: '/page/geheim/kind' })).statusCode).toBe(404);
    const toFolder = await t.req({ method: 'PATCH', url: `/api/admin/pages/${parent.id}`, cookie: author, payload: { kind: 'folder' } });
    expect(toFolder.statusCode).toBe(403);
    const moveOut = await t.req({ method: 'POST', url: `/api/admin/pages/${kid.id}/move`, cookie: author, payload: { parentId: null, index: 0 } });
    expect(moveOut.statusCode).toBe(403);
    expect((await t.req({ method: 'GET', url: '/page/kind' })).statusCode).toBe(404);
  });

  it('Preview-Tokens nur mit Leserecht auf Seiten', async () => {
    t = await createTestApp();
    const role = (await t.req({ method: 'POST', url: '/api/admin/roles', cookie: t.token, payload: { name: 'Tokens', permissions: ['tokens.manage'] } })).json();
    await t.req({ method: 'POST', url: '/api/admin/users', cookie: t.token, payload: { name: 'T', email: 't@example.com', password: 'auch-geheim-456', roleIds: [role.id] } });
    const tk = await t.login('t@example.com', 'auch-geheim-456');
    expect((await t.req({ method: 'POST', url: '/api/admin/tokens', cookie: tk, payload: { name: 'x', scope: 'preview', currentPassword: 'auch-geheim-456' } })).statusCode).toBe(403);
    expect((await t.req({ method: 'POST', url: '/api/admin/tokens', cookie: tk, payload: { name: 'x', scope: 'delivery', currentPassword: 'auch-geheim-456' } })).statusCode).toBe(200);
  });

  it('lässt den letzten Administrator nicht verschwinden', async () => {
    t = await createTestApp();
    const users = (await t.req({ method: 'GET', url: '/api/admin/users', cookie: t.token })).json() as { id: number }[];
    const res = await t.req({ method: 'PATCH', url: `/api/admin/users/${users[0].id}`, cookie: t.token, payload: { roleIds: [] } });
    expect(res.statusCode).toBe(409);
  });
});
