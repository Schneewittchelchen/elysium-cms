import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** Führungen durch die Oberfläche: Was jemand schon gesehen hat und ob sie angeboten werden, gilt je Benutzer. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
interface Tours {
  offers: boolean;
  seen: string[];
}
const me = async (cookie = t.token) => ((await t.req({ method: 'GET', url: '/api/auth/me', cookie })).json() as { user: { tours: Tours } }).user.tours;
const put = (payload: unknown, cookie: string | null = t.token) => t.req({ method: 'PUT', url: '/api/auth/tours', payload: payload as object, cookie: cookie ?? undefined });

async function secondUser() {
  const role = await t.req({ method: 'POST', url: '/api/admin/roles', cookie: t.token, payload: { name: 'Nur lesen', description: '', permissions: ['pages.view'], pageMounts: [] } });
  expect(role.statusCode).toBe(200);
  const res = await t.req({
    method: 'POST',
    url: '/api/admin/users',
    cookie: t.token,
    payload: { name: 'Rita', email: 'rita@example.com', password: 'auch-geheim-456', roleIds: [role.json().id] },
  });
  expect(res.statusCode).toBe(200);
  return t.login('rita@example.com', 'auch-geheim-456');
}

describe('Führungen', () => {
  it('werden neuen Benutzern angeboten, gesehen ist noch keine', async () => {
    t = await createTestApp();
    expect(await me()).toEqual({ offers: true, seen: [] });
  });

  it('merkt sich je Führung, dass sie gesehen wurde – ohne Doppelte', async () => {
    t = await createTestApp();
    const first = await put({ seen: 'pages' });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ tours: { offers: true, seen: ['pages'] } });
    await put({ seen: 'visual' });
    await put({ seen: 'pages' });
    expect(await me()).toEqual({ offers: true, seen: ['pages', 'visual'] });
  });

  it('lässt sich ausschalten und wieder einschalten, ohne Gesehenes zu vergessen', async () => {
    t = await createTestApp();
    await put({ seen: 'pages' });
    expect((await put({ offers: false })).json()).toEqual({ tours: { offers: false, seen: ['pages'] } });
    expect(await me()).toEqual({ offers: false, seen: ['pages'] });
    await put({ offers: true });
    expect(await me()).toEqual({ offers: true, seen: ['pages'] });
  });

  it('kennt nur „gesehen“ und „anbieten“ – anderes ändert nichts', async () => {
    t = await createTestApp();
    await put({ seen: 'pages' });
    expect((await put({ reset: true })).json()).toEqual({ tours: { offers: true, seen: ['pages'] } });
  });

  it('gilt nur für die eigene Person', async () => {
    t = await createTestApp();
    const rita = await secondUser();
    await put({ seen: 'pages' });
    await put({ offers: false }, rita);
    expect(await me()).toEqual({ offers: true, seen: ['pages'] });
    expect(await me(rita)).toEqual({ offers: false, seen: [] });
  });

  it('nimmt nur Kennungen von Führungen an und wächst nicht beliebig', async () => {
    t = await createTestApp();
    for (const bad of ['', 'Seiten', '../x', 'a'.repeat(50), 7]) expect((await put({ seen: bad })).statusCode).toBe(422);
    expect((await put({ offers: 'nein' })).statusCode).toBe(422);
    for (let i = 0; i < 70; i++) await put({ seen: `tour-${i}` });
    const seen = (await me()).seen;
    expect(seen).toHaveLength(60);
    // Die neuesten bleiben
    expect(seen.at(-1)).toBe('tour-69');
  });

  it('übersteht kaputte gespeicherte Werte', async () => {
    t = await createTestApp();
    t.ctx.db.prepare('UPDATE users SET tours = ?').run('{"seen":"alles","offers":0');
    expect(await me()).toEqual({ offers: true, seen: [] });
    t.ctx.db.prepare('UPDATE users SET tours = ?').run(JSON.stringify({ seen: ['pages', 5, 'BAD ID'], offers: false }));
    expect(await me()).toEqual({ offers: false, seen: ['pages'] });
  });

  it('braucht eine Anmeldung', async () => {
    t = await createTestApp();
    expect((await put({ seen: 'pages' }, null)).statusCode).toBe(401);
  });
});
