import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** Veröffentlichungen: mehrere Seiten und Datensätze gemeinsam veröffentlichen – sofort oder zum Termin */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: string, url: string, payload?: unknown, cookie = t.token) => t.req({ method: method as 'GET', url, payload: payload as object, cookie });
type Release = { id: number; status: string; publishAt: string | null; error: string; items: { kind: string; id: number; title: string; change?: string; missing?: boolean; hidden?: boolean }[] };

async function setup() {
  t = await createTestApp();
  await api('POST', '/api/admin/content-types', { key: 'absatz', name: 'Absatz', kind: 'element', fields: [{ key: 'headline', label: 'Überschrift', type: 'text' }] });
  await api('POST', '/api/admin/content-types', { key: 'news', name: 'News', kind: 'record', fields: [{ key: 'title', label: 'Titel', type: 'text', required: true }] });
  const page = async (title: string) => {
    const id = ((await api('POST', '/api/admin/pages', { title, parentId: null })).json() as { id: number }).id;
    await api('POST', `/api/admin/pages/${id}/elements`, { type: 'absatz', data: { headline: `${title} v1` } });
    return id;
  };
  const record = async (title: string) => ((await api('POST', '/api/admin/records', { type: 'news', data: { title } })).json() as { id: number }).id;
  const release = async (name: string) => ((await api('POST', '/api/admin/releases', { name })).json() as Release).id;
  const add = (id: number, kind: 'page' | 'record', itemId: number, cookie = t.token) => api('POST', `/api/admin/releases/${id}/items`, { kind, id: itemId }, cookie);
  const live = async (pageId: number) => {
    const res = await t.req({ method: 'GET', url: `/api/delivery/pages/${pageId}` });
    return res.statusCode === 200 ? (res.json() as { page: { elements: { data: { headline: string } }[] } }).page.elements.map((e) => e.data.headline) : null;
  };
  const status = async (pageId: number) => ((await api('GET', `/api/admin/pages/${pageId}`)).json() as { status: string; contentChanged: boolean });
  return { page, record, release, add, live, status };
}

describe('Veröffentlichungen', () => {
  it('veröffentlicht Seiten und Datensätze in einem Zug – und zeigt vorher, was passieren wird', async () => {
    const { page, record, release, add, live, status } = await setup();
    const neu = await page('Kampagne');
    const alt = await page('Startseite');
    await api('POST', `/api/admin/pages/${alt}/publish`, {});
    await api('POST', `/api/admin/pages/${alt}/elements`, { type: 'absatz', data: { headline: 'Neuer Teaser' } });
    const still = await page('Unverändert');
    await api('POST', `/api/admin/pages/${still}/publish`, {});
    const news = await record('Es geht los');

    const id = await release('Frühjahr');
    for (const p of [neu, alt, still]) expect((await add(id, 'page', p)).statusCode).toBe(200);
    await add(id, 'record', news);
    await add(id, 'page', neu); // doppelt hinzufügen ändert nichts
    const before = (await api('GET', `/api/admin/releases/${id}`)).json() as Release;
    expect(before.items.map((i) => `${i.kind}:${i.title}:${i.change}`)).toEqual(['page:Kampagne:new', 'page:Startseite:changed', 'page:Unverändert:none', 'record:Es geht los:new']);
    expect((await api('GET', `/api/admin/releases/for/page/${neu}`)).json()).toEqual([{ id, name: 'Frühjahr', publishAt: null, scheduledBy: null }]);

    // Bis hierhin ist nichts davon öffentlich
    expect(await live(neu)).toBeNull();
    expect(await live(alt)).toEqual(['Startseite v1']);

    const done = (await api('POST', `/api/admin/releases/${id}/publish`, {})).json() as Release;
    expect(done.status).toBe('published');
    expect(await live(neu)).toEqual(['Kampagne v1']);
    expect(await live(alt)).toEqual(['Startseite v1', 'Neuer Teaser']);
    expect(await status(alt)).toMatchObject({ status: 'published', contentChanged: false });
    expect(((await api('GET', `/api/admin/records/${news}`)).json() as { status: string }).status).toBe('published');
    expect(((await api('GET', `/api/admin/pages/${alt}/versions`)).json() as { note: string }[])[0]!.note).toBe('Veröffentlichung „Frühjahr“');

    // Veröffentlicht ist abgeschlossen: nicht nochmal, nicht mehr ändern
    expect((await api('POST', `/api/admin/releases/${id}/publish`, {})).statusCode).toBe(409);
    expect((await add(id, 'page', still)).statusCode).toBe(409);
    expect((await api('GET', `/api/admin/releases/for/page/${neu}`)).json()).toEqual([]);
  });

  it('ganz oder gar nicht: Scheitert ein Eintrag, geht nichts online', async () => {
    const { page, record, release, add, live } = await setup();
    const a = await page('A');
    const kaputt = await record('Wird geleert');
    await api('PATCH', `/api/admin/records/${kaputt}`, { data: { title: '' } }).catch(() => null);
    t.ctx.db.prepare("UPDATE records SET data = '{}' WHERE id = ?").run(kaputt); // Pflichtfeld fehlt
    const id = await release('Halb fertig');
    await add(id, 'page', a);
    await add(id, 'record', kaputt);
    const res = await api('POST', `/api/admin/releases/${id}/publish`, {});
    expect(res.statusCode).toBe(400);
    expect((res.json() as { message: string }).message).toContain('unvollständig');
    expect(await live(a)).toBeNull();
    expect(((await api('GET', `/api/admin/releases/${id}`)).json() as Release).status).toBe('open');
    // Leeres Release, Ordner und Gelöschtes
    expect((await api('POST', `/api/admin/releases/${await release('Leer')}/publish`, {})).statusCode).toBe(400);
    const folder = ((await api('POST', '/api/admin/pages', { title: 'Ordner', parentId: null, kind: 'folder' })).json() as { id: number }).id;
    expect((await add(id, 'page', folder)).statusCode).toBe(400);
    await api('DELETE', `/api/admin/pages/${a}`);
    expect(((await api('GET', `/api/admin/releases/${id}`)).json() as Release).items.find((i) => i.kind === 'page')).toMatchObject({ missing: true });
  });

  it('veröffentlicht zum Termin – mit den Rechten, die das planende Konto dann noch hat', async () => {
    const { page, release, add, live } = await setup();
    const a = await page('Montag');
    const b = await page('Dienstag');
    const role = ((await api('POST', '/api/admin/roles', { name: 'Chefredaktion', permissions: ['pages.view', 'pages.edit', 'pages.publish'] })).json() as { id: number }).id;
    const userId = ((await api('POST', '/api/admin/users', { name: 'Carla Chef', email: 'carla@example.com', password: 'auch-geheim-456', roleIds: [role] })).json() as { id: number }).id;
    const carla = await t.login('carla@example.com', 'auch-geheim-456');
    const run = () => t.ctx.jobs.get('releases')!();
    const soon = (ms: number) => new Date(Date.now() + ms).toISOString();

    const first = await release('Montag 9 Uhr');
    await add(first, 'page', a);
    expect((await api('POST', `/api/admin/releases/${first}/schedule`, { publishAt: soon(-1000) }, carla)).statusCode).toBe(400);
    expect((await api('POST', `/api/admin/releases/${first}/schedule`, { publishAt: soon(60_000) }, carla)).statusCode).toBe(200);
    await run();
    expect(await live(a)).toBeNull(); // noch nicht fällig
    t.ctx.db.prepare('UPDATE releases SET publish_at = ? WHERE id = ?').run(soon(-1000), first);
    await run();
    expect(await live(a)).toEqual(['Montag v1']);
    expect(((await api('GET', `/api/admin/releases/${first}`)).json() as Release & { publishedBy: { name: string } }).publishedBy.name).toBe('Carla Chef');

    // Konto inzwischen deaktiviert → nichts geht online, der Grund steht am Release, der Termin ist weg
    const second = await release('Dienstag');
    await add(second, 'page', b);
    await api('POST', `/api/admin/releases/${second}/schedule`, { publishAt: soon(60_000) }, carla);
    await api('PATCH', `/api/admin/users/${userId}`, { isActive: false });
    t.ctx.db.prepare('UPDATE releases SET publish_at = ? WHERE id = ?').run(soon(-1000), second);
    await run();
    expect(await live(b)).toBeNull();
    const failed = (await api('GET', `/api/admin/releases/${second}`)).json() as Release;
    expect(failed).toMatchObject({ status: 'open', publishAt: null });
    expect(failed.error).toContain('deaktiviert');
    // Neuer Termin räumt den Fehler weg
    expect(((await api('POST', `/api/admin/releases/${second}/schedule`, { publishAt: soon(60_000) })).json() as Release).error).toBe('');
  });

  it('achtet auf Rechte und Seitenbereiche', async () => {
    const { page, record, release, add } = await setup();
    const a = await page('Bereich A');
    const b = await page('Bereich B');
    const news = await record('Meldung');
    const writer = ((await api('POST', '/api/admin/roles', { name: 'Schreiben in A', permissions: ['pages.view', 'pages.edit'], pageMounts: [a] })).json() as { id: number }).id;
    const local = ((await api('POST', '/api/admin/roles', { name: 'Veröffentlichen in A', permissions: ['pages.view', 'pages.edit', 'pages.publish'], pageMounts: [a] })).json() as { id: number }).id;
    await api('POST', '/api/admin/users', { name: 'Eva Editor', email: 'eva@example.com', password: 'auch-geheim-456', roleIds: [writer] });
    await api('POST', '/api/admin/users', { name: 'Lea Lokal', email: 'lea@example.com', password: 'auch-geheim-456', roleIds: [local] });
    const eva = await t.login('eva@example.com', 'auch-geheim-456');
    const lea = await t.login('lea@example.com', 'auch-geheim-456');

    const id = await release('Gemischt');
    // Sammeln darf, wer bearbeiten darf – aber nur im eigenen Bereich und ohne Datensätze
    expect((await add(id, 'page', a, eva)).statusCode).toBe(200);
    expect((await add(id, 'page', b, eva)).statusCode).toBe(403);
    expect((await add(id, 'record', news, eva)).statusCode).toBe(403);
    expect((await api('POST', `/api/admin/releases/${id}/publish`, {}, eva)).statusCode).toBe(403);
    expect((await api('POST', `/api/admin/releases/${id}/schedule`, { publishAt: new Date(Date.now() + 60_000).toISOString() }, eva)).statusCode).toBe(403);

    // Mit fremder Seite darin: Lea sieht sie nur anonym und darf die Veröffentlichung weder veröffentlichen noch planen
    await add(id, 'page', b);
    const seen = (await api('GET', `/api/admin/releases/${id}`, undefined, lea)).json() as Release;
    expect(seen.items.find((i) => i.id === b)).toMatchObject({ hidden: true, title: 'Seite außerhalb deines Bereichs' });
    expect((await api('POST', `/api/admin/releases/${id}/publish`, {}, lea)).statusCode).toBe(403);
    expect((await api('POST', `/api/admin/releases/${id}/schedule`, { publishAt: new Date(Date.now() + 60_000).toISOString() }, lea)).statusCode).toBe(403);
    // … und sie benennt sie nicht um: Die Planung für fremde Bereiche ändert nur, wer dort arbeiten darf
    const renamed = await api('PATCH', `/api/admin/releases/${id}`, { name: 'Leas Werk', note: 'geändert' }, lea);
    expect(renamed.statusCode).toBe(403);
    expect(((await api('GET', `/api/admin/releases/${id}`)).json() as { name: string }).name).toBe('Gemischt');
    // In welcher Veröffentlichung eine fremde Seite steckt, erfährt sie nicht
    expect((await api('GET', `/api/admin/releases/for/page/${b}`)).json()).toHaveLength(1);
    expect((await api('GET', `/api/admin/releases/for/page/${b}`, undefined, lea)).json()).toEqual([]);
    expect((await api('GET', `/api/admin/releases/for/page/${a}`, undefined, lea)).json()).toHaveLength(1);
    await api('POST', `/api/admin/releases/${id}/items/remove`, { kind: 'page', id: b });
    // Ohne fremde Seite darin geht beides
    expect((await api('PATCH', `/api/admin/releases/${id}`, { note: 'nur Bereich A' }, lea)).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/releases/${id}/publish`, {}, lea)).statusCode).toBe(200);

    // Eine geplante Veröffentlichung ändert oder löscht nur, wer veröffentlichen darf
    const planned = await release('Geplant');
    await add(planned, 'page', a);
    await api('POST', `/api/admin/releases/${planned}/schedule`, { publishAt: new Date(Date.now() + 60_000).toISOString() });
    expect((await api('POST', `/api/admin/releases/${planned}/items/remove`, { kind: 'page', id: a }, eva)).statusCode).toBe(403);
    expect((await api('DELETE', `/api/admin/releases/${planned}`, undefined, eva)).statusCode).toBe(403);
    expect((await api('DELETE', `/api/admin/releases/${planned}`)).statusCode).toBe(200);
  });
});
