import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/**
 * Inhalte: Seitenbereiche, Veröffentlichungsrecht und Auslieferung – Fälle aus der Sicherheitsprüfung von 0.6.1.
 * Jeder Block hält fest, was ein Benutzer mit eingeschränkten Rechten *nicht* (mehr) schafft.
 */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = t.token) =>
  t.req({ method, url, payload: payload as object, cookie });
const pub = (url: string) => t.req({ method: 'GET', url });
const doc = (s: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: s }] }] });

async function page(title: string, parentId: number | null = null, cookie = t.token) {
  const res = await api('POST', '/api/admin/pages', { title, parentId }, cookie);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { id: number; slug: string; path: string };
}
async function role(name: string, permissions: string[], pageMounts: number[] = []) {
  const res = await api('POST', '/api/admin/roles', { name, permissions, pageMounts });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { id: number }).id;
}
async function user(email: string, roleIds: number[]) {
  const res = await api('POST', '/api/admin/users', { name: email, email, password: 'auch-geheim-456', roleIds });
  expect(res.statusCode, res.body).toBe(200);
  return { id: (res.json() as { id: number }).id, token: await t.login(email, 'auch-geheim-456') };
}
async function textEl(pageId: number, headline: string, cookie = t.token) {
  const res = await api('POST', `/api/admin/pages/${pageId}/elements`, { type: 'text', data: { headline, body: doc(headline) } }, cookie);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { id: number };
}
async function languages() {
  const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
  const res = await api('PUT', '/api/admin/settings', { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] });
  expect(res.statusCode, res.body).toBe(200);
}
async function trashEntry(title: string, cookie = t.token) {
  const list = (await api('GET', '/api/admin/trash', undefined, cookie)).json() as { entries: { id: number; title: string }[] };
  return list.entries.find((e) => e.title === title)!;
}

describe('Papierkorb und Seitenbereiche (CONT-1)', () => {
  it('holt eine Seite nicht außerhalb des eigenen Bereichs zurück, wenn ihr alter Platz weg ist', async () => {
    t = await createTestApp();
    const mount = await page('Bereich');
    await api('PATCH', `/api/admin/pages/${mount.id}`, { status: 'published' });
    const r = await role('Bereichs-Chef', ['pages.view', 'pages.create', 'pages.edit', 'pages.publish', 'pages.delete'], [mount.id]);
    const u = await user('chef@example.com', [r]);
    const parent = await page('Eltern', mount.id, u.token);
    const child = await page('Kind', parent.id, u.token);
    await textEl(child.id, 'Inhalt vom Bereichs-Chef', u.token);
    expect((await api('PATCH', `/api/admin/pages/${parent.id}`, { status: 'published' }, u.token)).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/pages/${child.id}`, { status: 'published' }, u.token)).statusCode).toBe(200);
    expect((await api('DELETE', `/api/admin/pages/${child.id}`, undefined, u.token)).statusCode).toBe(200);
    // Der alte Platz wird ein Link – dort kann die Seite nicht mehr hin
    expect((await api('PATCH', `/api/admin/pages/${parent.id}`, { kind: 'link', meta: { linkUrl: 'https://example.com' } }, u.token)).statusCode).toBe(200);

    const entry = await trashEntry('Kind', u.token);
    const res = await api('POST', `/api/admin/trash/${entry.id}/restore`, {}, u.token);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().message).toContain('außerhalb deines Bereichs');
    // Nichts ist passiert: die Seite liegt weiter im Papierkorb, öffentlich gibt es sie nicht
    expect(t.ctx.pages.get(child.id)).toBeNull();
    expect((await pub('/page/kind')).statusCode).toBe(404);
    expect(await trashEntry('Kind', u.token)).toBeTruthy();

    // Wer auf den ganzen Seitenbaum zugreift, holt sie auf die oberste Ebene zurück (wie bisher)
    const admin = await api('POST', `/api/admin/trash/${entry.id}/restore`, {});
    expect(admin.statusCode, admin.body).toBe(200);
    expect(admin.json()).toMatchObject({ moved: true });
  });

  it('holt eine Seite im eigenen Bereich wie gewohnt an ihren alten Platz zurück', async () => {
    t = await createTestApp();
    const mount = await page('Bereich');
    const r = await role('Bereich', ['pages.view', 'pages.create', 'pages.edit', 'pages.delete'], [mount.id]);
    const u = await user('b@example.com', [r]);
    const child = await page('Kind', mount.id, u.token);
    expect((await api('DELETE', `/api/admin/pages/${child.id}`, undefined, u.token)).statusCode).toBe(200);
    const res = await api('POST', `/api/admin/trash/${(await trashEntry('Kind', u.token)).id}/restore`, {}, u.token);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ moved: false, path: '/bereich/kind' });
  });
});

describe('Übersetzungsentwürfe bleiben Entwurf (CONT-2)', () => {
  it('liefert bei Sprach-Fallback den Originaltext statt übersetzter Entwürfe', async () => {
    t = await createTestApp();
    await languages();
    const p = await page('Produkte');
    const el = await textEl(p.id, 'Deutscher Text');
    // Wie nach „Seite übersetzen“: Elemente übersetzt, die Übersetzung der Seite bleibt Entwurf
    expect((await api('PUT', `/api/admin/pages/${p.id}/translations/en`, { title: 'Products', slug: 'products', status: 'draft', meta: {} })).statusCode).toBe(200);
    expect((await api('PUT', `/api/admin/elements/${el.id}/translations/en`, { data: { headline: 'UNREVIEWED DRAFT EN', body: doc('draft') } })).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${p.id}/publish`, {})).statusCode).toBe(200);

    const res = await pub('/page/en/produkte');
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('UNREVIEWED DRAFT EN');
    expect(res.body).toContain('Deutscher Text');
    const search = await pub('/api/delivery/search?q=UNREVIEWED&lang=en');
    expect(search.json()).toMatchObject({ total: 0 });

    // Erst die veröffentlichte Übersetzung zeigt die übersetzten Texte
    expect((await api('PUT', `/api/admin/pages/${p.id}/translations/en`, { title: 'Products', slug: 'products', status: 'published', meta: {} })).statusCode).toBe(200);
    const translated = await pub('/page/en/products');
    expect(translated.statusCode).toBe(200);
    expect(translated.body).toContain('UNREVIEWED DRAFT EN');
  });
});
