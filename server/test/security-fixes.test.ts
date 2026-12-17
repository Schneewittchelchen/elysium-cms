import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/**
 * Nachgestellte Wege aus der Sicherheitsprüfung vor 0.9 – jeder Test beschreibt, was vorher ging, und prüft, dass es
 * jetzt abgewiesen wird.
 */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: string, url: string, payload?: unknown, cookie = t.token) => t.req({ method: method as 'GET', url, payload: payload as object, cookie });

async function page(title: string, parentId: number | null = null, extra: Record<string, unknown> = {}) {
  const res = await api('POST', '/api/admin/pages', { title, parentId, ...extra });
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
const publish = async (id: number) => expect((await api('PATCH', `/api/admin/pages/${id}`, { status: 'published' })).statusCode).toBe(200);

describe('Adressen ändern ohne Veröffentlichungsrecht', () => {
  it('die Adresse eines Ordners (Teil der Adressen veröffentlichter Seiten) ändert nur, wer veröffentlichen darf', async () => {
    t = await createTestApp();
    const folder = await page('Produkte', null, { kind: 'folder' });
    const child = await page('Kamera', folder.id);
    await publish(child.id);
    const draft = await page('Entwurf');
    const draftChild = await page('Unterseite', draft.id);
    await publish(draftChild.id);
    const plain = await page('Nur Entwurf');
    const editor = await user('ed@example.com', [await role('Schreibende', ['pages.view', 'pages.edit'])]);

    const folderRes = await api('PATCH', `/api/admin/pages/${folder.id}`, { slug: 'gekapert' }, editor.token);
    expect(folderRes.statusCode, folderRes.body).toBe(403);
    // Ein Entwurf mit veröffentlichter Unterseite: seine Adresse steckt in deren Adresse
    expect((await api('PATCH', `/api/admin/pages/${draft.id}`, { slug: 'anders' }, editor.token)).statusCode).toBe(403);
    expect((await api('GET', '/page/produkte/kamera')).statusCode).toBe(200);
    // Ein reiner Entwurf ohne öffentliche Unterseiten bleibt frei änderbar, der Titel des Ordners ebenso
    expect((await api('PATCH', `/api/admin/pages/${plain.id}`, { slug: 'neu' }, editor.token)).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/pages/${folder.id}`, { title: 'Alle Produkte' }, editor.token)).statusCode).toBe(200);
    // Mit Veröffentlichungsrecht geht es
    expect((await api('PATCH', `/api/admin/pages/${folder.id}`, { slug: 'sortiment' })).statusCode).toBe(200);
  });
});

describe('Weiterleitungen mit Seitenbereich', () => {
  it('wer auf Seitenbereiche beschränkt ist, legt keine Weiterleitung auf fremde Adressen an', async () => {
    t = await createTestApp();
    const area = await page('Bereich');
    const scoped = await user('sc@example.com', [await role('Bereich-Redaktion', ['pages.view', 'redirects.manage'], [area.id])]);
    // Seite im eigenen Bereich als Tarnung, dazu eine fremde Adresse: die fremde Adresse hätte gewonnen
    const both = await api('POST', '/api/admin/redirects', { fromPath: '/aktion', toPageId: area.id, toUrl: 'https://boese.example.com/' }, scoped.token);
    expect(both.statusCode, both.body).toBe(403);
    expect((await api('POST', '/api/admin/redirects', { fromPath: '/aktion', toUrl: 'https://boese.example.com/' }, scoped.token)).statusCode).toBe(403);
    expect((await api('POST', '/api/admin/redirects', { fromPath: '/aktion', toUrl: '/bereich' }, scoped.token)).statusCode).toBe(403);
    expect((await api('POST', '/api/admin/redirects', { fromPath: '/aktion', toPageId: area.id }, scoped.token)).statusCode).toBe(200);
    // Auch ohne Seitenbereich: Seite und Adresse zugleich sind kein eindeutiges Ziel
    const ambiguous = await api('POST', '/api/admin/redirects', { fromPath: '/zwei', toPageId: area.id, toUrl: 'https://example.com/' });
    expect(ambiguous.statusCode).toBe(400);
    expect((await api('POST', '/api/admin/redirects', { fromPath: '/zwei', toUrl: 'https://example.com/' })).statusCode).toBe(200);
    // Alte Zeilen mit fremder Adresse (vor dieser Prüfung angelegt) sieht die beschränkte Person nicht
    t.ctx.db.prepare("UPDATE redirects SET to_url = 'https://boese.example.com/' WHERE from_path = '/aktion'").run();
    const list = (await api('GET', '/api/admin/redirects', undefined, scoped.token)).json() as { fromPath: string }[];
    expect(list.map((r) => r.fromPath)).toEqual([]);
  });
});
