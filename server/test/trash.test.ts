import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** Papierkorb: Gelöschte Seiten und Datensätze kommen vollständig und mit ihren alten IDs zurück. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = t.token) =>
  t.req({ method, url, payload: payload as object, cookie });

interface PageRow {
  id: number;
  parentId: number | null;
  title: string;
  path: string;
  status: string;
  sorting: number;
}
interface Entry {
  id: number;
  kind: string;
  title: string;
  info: string;
  published: boolean;
  canRestore: boolean;
  canPurge: boolean;
  deletedBy: { name: string } | null;
}
const pages = async () => (await api('GET', '/api/admin/pages')).json() as PageRow[];
const byPath = async (p: string) => (await pages()).find((x) => x.path === p)!;
const trash = async (cookie = t.token) => ((await api('GET', '/api/admin/trash', undefined, cookie)).json() as { keepDays: number; entries: Entry[] }).entries;
const detail = async (id: number) => (await api('GET', `/api/admin/pages/${id}`)).json() as { elements: { id: number; type: string; data: Record<string, unknown> }[]; liveVersionId: number | null };
const live = async (path: string) => t.req({ method: 'GET', url: `/page${path}` });

describe('Papierkorb', () => {
  it('stellt eine Seite samt Unterseiten, Inhalten und Live-Stand mit denselben IDs wieder her', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await byPath('/produkte');
    const alpha = await byPath('/produkte/produkt-alpha');
    const before = await detail(produkte.id);
    const siblingsBefore = (await pages()).filter((p) => p.parentId === produkte.parentId).map((p) => p.id);
    expect((await live('/produkte/produkt-alpha')).statusCode).toBe(200);
    // Ein Link von einer anderen Seite auf die, die gleich gelöscht wird
    const home = await byPath('/');
    const [hero] = (await detail(home.id)).elements;
    await api('PATCH', `/api/admin/elements/${hero!.id}`, { data: { ...hero!.data, ctaLink: { type: 'page', pageId: alpha.id } } });

    expect((await api('DELETE', `/api/admin/pages/${produkte.id}`)).json()).toEqual({ deleted: 3 });
    expect((await live('/produkte')).statusCode).toBe(404);
    expect(await byPath('/produkte')).toBeUndefined();

    const [entry] = await trash();
    expect(entry).toMatchObject({ kind: 'page', title: 'Produkte', info: '/produkte · mit 2 Unterseiten', published: true, canRestore: true, canPurge: true, deletedBy: { name: expect.any(String) } });

    const res = await api('POST', `/api/admin/trash/${entry!.id}/restore`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ kind: 'page', id: produkte.id, path: '/produkte', moved: false, renamed: false, asDraft: false });
    expect(await trash()).toEqual([]);

    // Alles wie vorher: dieselben IDs, dieselbe Stelle in der Ebene, Inhalte, Live-Stand, Unterseiten
    expect(await byPath('/produkte')).toMatchObject({ id: produkte.id, status: 'published' });
    expect((await pages()).filter((p) => p.parentId === produkte.parentId).map((p) => p.id)).toEqual(siblingsBefore);
    expect(await detail(produkte.id)).toMatchObject({ elements: before.elements, liveVersionId: before.liveVersionId });
    expect((await live('/produkte/produkt-alpha')).json()).toMatchObject({ page: { id: alpha.id } });
    expect((await api('GET', `/api/admin/pages/${produkte.id}/versions`)).json()).toHaveLength(1);
    // Der Link von der Startseite zeigt wieder auf die Seite
    const preview = (await t.req({ method: 'GET', url: '/page?preview=1', cookie: t.token })).json() as { page: { elements: { data: { ctaLink: { path: string } } }[] } };
    expect(preview.page.elements[0]!.data.ctaLink).toMatchObject({ path: '/produkte/produkt-alpha' });
  });

  it('weicht aus, wenn Platz oder Pfad inzwischen vergeben sind', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await byPath('/produkte');
    const alpha = await byPath('/produkte/produkt-alpha');
    await api('DELETE', `/api/admin/pages/${alpha.id}`);
    // Inzwischen liegt dort eine andere Seite mit demselben Slug …
    const neu = (await api('POST', '/api/admin/pages', { title: 'Produkt Alpha', parentId: produkte.id })).json() as { path: string };
    expect(neu.path).toBe('/produkte/produkt-alpha');
    const [entry] = await trash();
    expect((await api('POST', `/api/admin/trash/${entry!.id}/restore`)).json()).toMatchObject({ path: '/produkte/produkt-alpha-2', renamed: true, moved: false });

    // … und die frühere übergeordnete Seite gibt es gar nicht mehr → oberste Ebene
    const beta = await byPath('/produkte/produkt-beta');
    await api('DELETE', `/api/admin/pages/${beta.id}`);
    await api('DELETE', `/api/admin/pages/${produkte.id}`);
    const entries = await trash();
    const betaEntry = entries.find((e) => e.title === 'Produkt Beta')!;
    const restored = (await api('POST', `/api/admin/trash/${betaEntry.id}/restore`)).json() as { moved: boolean; path: string };
    expect(restored).toMatchObject({ moved: true, path: '/produkt-beta' });
    // Zweimal geht nicht
    expect((await api('POST', `/api/admin/trash/${betaEntry.id}/restore`)).statusCode).toBe(404);
  });

  it('bewahrt Datensätze auf und löscht auf Wunsch endgültig', async () => {
    t = await createTestApp({ demo: true });
    await api('POST', '/api/admin/content-types', { key: 'news', name: 'News', kind: 'record', fields: [{ key: 'title', label: 'Titel', type: 'text', required: true }] });
    const rec = (await api('POST', '/api/admin/records', { type: 'news', data: { title: 'Erste Meldung' } })).json() as { id: number };
    await api('POST', `/api/admin/records/${rec.id}/publish`, {});
    const other = (await api('POST', '/api/admin/records', { type: 'news', data: { title: 'Zweite Meldung' } })).json() as { id: number };

    await api('DELETE', `/api/admin/records/${rec.id}`);
    await api('DELETE', `/api/admin/records/${other.id}`);
    expect((await t.req({ method: 'GET', url: `/api/delivery/records/news/${rec.id}` })).statusCode).toBe(404);
    const entries = await trash();
    expect(entries.map((e) => [e.kind, e.title, e.info, e.published])).toEqual(expect.arrayContaining([['record', 'Erste Meldung', 'News', true], ['record', 'Zweite Meldung', 'News', false]]));

    await api('POST', `/api/admin/trash/${entries.find((e) => e.title === 'Erste Meldung')!.id}/restore`);
    expect((await t.req({ method: 'GET', url: `/api/delivery/records/news/${rec.id}` })).json()).toMatchObject({ id: rec.id, data: { title: 'Erste Meldung' } });

    expect((await api('DELETE', `/api/admin/trash/${entries.find((e) => e.title === 'Zweite Meldung')!.id}`)).statusCode).toBe(200);
    expect(await trash()).toEqual([]);
    expect((await api('GET', `/api/admin/records/${other.id}`)).statusCode).toBe(404);
  });

  it('beachtet Rechte und Seitenbereiche; ohne Veröffentlichungsrecht kommt Veröffentlichtes als Entwurf zurück', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await byPath('/produkte');
    const alpha = await byPath('/produkte/produkt-alpha');
    const about = await byPath('/ueber-uns');
    await api('DELETE', `/api/admin/pages/${alpha.id}`);
    await api('DELETE', `/api/admin/pages/${about.id}`);

    const role = async (name: string, permissions: string[], pageMounts: number[] = []) =>
      ((await api('POST', '/api/admin/roles', { name, permissions, pageMounts })).json() as { id: number }).id;
    const login = async (email: string, roleId: number) => {
      expect((await api('POST', '/api/admin/users', { name: email, email, password: 'auch-geheim-456', roleIds: [roleId] })).statusCode).toBe(200);
      return t.login(email, 'auch-geheim-456');
    };

    // Auf „/produkte“ beschränkt: sieht nur, was dort hing
    const limited = await login('bereich@example.com', await role('Bereich', ['pages.view', 'pages.create', 'pages.edit'], [produkte.id]));
    const seen = await trash(limited);
    expect(seen.map((e) => e.title)).toEqual(['Produkt Alpha']);
    expect(seen[0]).toMatchObject({ canRestore: true, canPurge: false });
    const foreign = (await trash()).find((e) => e.title === 'Über uns')!;
    expect((await api('POST', `/api/admin/trash/${foreign.id}/restore`, undefined, limited)).statusCode).toBe(403);
    expect((await api('DELETE', `/api/admin/trash/${seen[0]!.id}`, undefined, limited)).statusCode).toBe(403);
    expect((await api('DELETE', '/api/admin/trash', undefined, limited)).json()).toEqual({ deleted: 0 });

    // Wiederherstellen ohne Veröffentlichungsrecht: die Seite kommt zurück, aber nicht live
    const res = await api('POST', `/api/admin/trash/${seen[0]!.id}/restore`, undefined, limited);
    expect(res.json()).toMatchObject({ asDraft: true, path: '/produkte/produkt-alpha' });
    expect(await byPath('/produkte/produkt-alpha')).toMatchObject({ id: alpha.id, status: 'draft' });
    expect((await live('/produkte/produkt-alpha')).statusCode).toBe(404);

    // Nur ansehen: weder wiederherstellen noch löschen
    const viewer = await login('schauen@example.com', await role('Schauen', ['pages.view']));
    expect((await api('POST', `/api/admin/trash/${foreign.id}/restore`, undefined, viewer)).statusCode).toBe(403);
    // Papierkorb leeren
    expect((await api('DELETE', '/api/admin/trash')).json()).toEqual({ deleted: 1 });
  });

  it('räumt nach 30 Tagen von selbst auf', async () => {
    t = await createTestApp({ demo: true });
    const about = await byPath('/ueber-uns');
    await api('DELETE', `/api/admin/pages/${about.id}`);
    expect(await trash()).toHaveLength(1);
    t.ctx.db.prepare('UPDATE trash SET deleted_at = ?').run(new Date(Date.now() - 31 * 86_400_000).toISOString());
    expect(await trash()).toEqual([]);
  });
});
