import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { exportContent, importContent } from '../src/content/transfer';

/** Inhalte: Nichts geht unbemerkt verloren, und nichts wird unbemerkt öffentlich – beim Löschen, Importieren und gleichzeitigen Bearbeiten. */
let t: TestApp;
let extra: TestApp | null = null;
const api = (method: string, url: string, payload?: unknown, x = t) => x.req({ method: method as 'GET', url, payload: payload as never, cookie: x.token });
afterEach(async () => { await t.close(); await extra?.close(); extra = null; });
const page = async (title: string, parentId: number | null = null) => (await api('POST', '/api/admin/pages', { title, parentId })).json().id as number;
const el = async (pageId: number, type: string, data: unknown) => (await api('POST', `/api/admin/pages/${pageId}/elements`, { type, data })).json();
const publish = (id: number) => api('POST', `/api/admin/pages/${id}/publish`, {});
const get = async (path: string, app = t) => { const r = await app.req({ method: 'GET', url: `/page${path}` }); return { code: r.statusCode, page: r.json().page as any }; };
const live = async (path: string, app = t) => (await get(path, app)).page?.elements.map((e: any) => e.data);
const absatz = () => api('POST', '/api/admin/content-types', { key: 'absatz', name: 'A', fields: [{ key: 'headline', label: 'T', type: 'text' }] });
const bundle = () => JSON.parse(JSON.stringify(exportContent(t.ctx, { withFiles: false })));
const langs = async (codes: string[], x = t) => api('PUT', '/api/admin/settings', { ...((await api('GET', '/api/admin/settings', undefined, x)).json() as object), languages: codes.map((c) => ({ code: c, name: c })) }, x);

describe('Bearbeiten und Veröffentlichen', () => {
  it('gelöschter globaler Block: Veröffentlichte Seiten behalten seinen letzten Inhalt', async () => {
    t = await createTestApp(); await absatz();
    const a = await page('Kontakt');
    const block = (await api('POST', '/api/admin/blocks', { name: 'Telefon', type: 'absatz' })).json();
    await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: 'ALT' } });
    await api('POST', `/api/admin/pages/${a}/elements/from-block`, { blockId: block.id });
    await publish(a);
    await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: 'NEU' } });
    expect(await live('/kontakt')).toEqual([{ headline: 'NEU' }]);
    await api('DELETE', `/api/admin/blocks/${block.id}`);
    expect((await api('GET', `/api/admin/pages/${a}`)).json().contentChanged).toBe(false);
    expect(await live('/kontakt')).toEqual([{ headline: 'NEU' }]);
  });

  it('„Alle veröffentlichen“ lässt Seiten einer geplanten Veröffentlichung liegen', async () => {
    t = await createTestApp(); await absatz();
    const a = await page('Black Friday'); await el(a, 'absatz', { headline: 'ab Montag' });
    const r = (await api('POST', '/api/admin/releases', { name: 'Kampagne' })).json();
    await api('POST', `/api/admin/releases/${r.id}/items`, { kind: 'page', id: a });
    expect((await api('POST', `/api/admin/releases/${r.id}/schedule`, { publishAt: new Date(Date.now() + 3 * 86_400_000).toISOString() })).statusCode).toBe(200);
    await api('POST', '/api/admin/pages/publish-all', {});
    expect((await get('/black-friday')).code).toBe(404);
  });

  it('Import: Zu Langes und zu Vieles bleibt, Unbekanntes wird gemeldet', async () => {
    t = await createTestApp();
    const type = (rules: boolean) => ({ name: 'G', fields: [
      { key: 'titel', label: 'T', type: 'text', ...(rules ? { maxLength: 20 } : {}) },
      { key: 'art', label: 'A', type: 'select', options: [{ value: 'a', label: 'a' }, ...(rules ? [] : [{ value: 'b', label: 'b' }])] },
      { key: 'bilder', label: 'L', type: 'repeater', ...(rules ? { maxItems: 10 } : {}), fields: [{ key: 'x', label: 'x', type: 'text' }] }] });
    await api('POST', '/api/admin/content-types', { key: 'galerie', ...type(false) });
    const a = await page('A');
    await el(a, 'galerie', { titel: 'Ein Titel mit mehr als zwanzig Zeichen', art: 'b', bilder: Array.from({ length: 12 }, (_, i) => ({ x: `Bild ${i}` })) });
    await publish(a);
    await api('PUT', '/api/admin/content-types/galerie', type(true));
    const before = await live('/a');
    expect(before[0].bilder).toHaveLength(12);
    extra = await createTestApp();
    const res = importContent(extra.ctx, bundle(), { mode: 'replace', userId: null });
    const [after] = await live('/a', extra);
    expect(after.titel).toBe(before[0].titel);
    expect(after.bilder).toHaveLength(12);
    expect(after.art).toBeNull();
    expect(res.warnings).toEqual([expect.objectContaining({ args: ['A'] })]);
  });

  it('Seitenangaben: Nicht gesendete SEO-Angaben bleiben, leere werden entfernt', async () => {
    t = await createTestApp();
    const a = await page('Angebot'); await publish(a);
    await api('PATCH', `/api/admin/pages/${a}`, { meta: { seoTitle: 'Titel', seoDescription: 'Ben' } });
    expect((await api('PATCH', `/api/admin/pages/${a}`, { meta: { navTitle: 'Nav', seoTitle: '' } })).json().meta).toMatchObject({ seoTitle: '', seoDescription: 'Ben', navTitle: 'Nav' });
    // Übersetzung: Leeres fällt ganz weg, sonst verdeckte es die Angabe der Standardsprache
    await langs(['de', 'en']);
    const url = `/api/admin/pages/${a}/translations/en`;
    await api('PUT', url, { title: 'Offer', slug: 'offer', meta: { seoTitle: 'T', seoDescription: 'D' } });
    expect((await api('PUT', url, { meta: { seoTitle: '' } })).json()).toMatchObject({ title: 'Offer', slug: 'offer', meta: { seoDescription: 'D' } });
    expect((await api('GET', url)).json().translation.meta).toEqual({ seoDescription: 'D' });
  });

  it('Übersetzung eines Elements: Wer auf altem Stand arbeitet, wird gewarnt', async () => {
    t = await createTestApp(); await absatz(); await langs(['de', 'en']);
    const a = await page('A'); const e = await el(a, 'absatz', { headline: 'x' });
    const url = `/api/admin/elements/${e.id}/translations/en`;
    const save = (headline: string, base?: unknown) => api('PUT', url, { data: { headline }, ...(base === undefined ? {} : { base }) });
    expect((await save('Ben', null)).statusCode).toBe(200);
    const clash = await save('Anna', null);
    expect(clash.statusCode).toBe(409);
    expect(clash.json().details).toMatchObject({ translation: { headline: 'Ben' }, self: true });
    expect((await save('Anna', { headline: 'Ben' })).statusCode).toBe(200);
    expect((await save('Bewusst')).statusCode).toBe(200);
    expect((await api('GET', `/api/admin/pages/${a}/translations/en`)).json().elements[e.id]).toEqual({ headline: 'Bewusst' });
  });

  it('Import behält das Datum der Veröffentlichung', async () => {
    t = await createTestApp();
    await api('POST', '/api/admin/content-types', { key: 'news', name: 'News', kind: 'record', fields: [{ key: 'titel', label: 'T', type: 'text' }] });
    for (const [i, titel] of ['2025', '2024', '2023'].entries()) {
      const { id } = (await api('POST', '/api/admin/records', { type: 'news', data: { titel } })).json();
      await api('POST', `/api/admin/records/${id}/publish`, {});
      t.ctx.db.prepare('UPDATE records SET published_at = ? WHERE id = ?').run(`${2025 - i}-01-01T00:00:00.000Z`, id);
    }
    const list = async (x: TestApp) => (await x.req({ method: 'GET', url: '/api/delivery/records/news' })).json().items.map((r: any) => [r.title, r.publishedAt.slice(0, 4)]);
    const before = await list(t);
    extra = await createTestApp();
    importContent(extra.ctx, bundle(), { mode: 'replace', userId: null });
    expect(await list(extra)).toEqual(before);
  });
});

describe('Papierkorb, Export und Import', () => {
  it('Papierkorb: Ohne die frühere übergeordnete Seite kommt eine Seite als Entwurf zurück', async () => {
    t = await createTestApp();
    const p = await page('Kampagne'); const c = await page('Geheim', p); await publish(c);
    expect((await get('/kampagne/geheim')).code).toBe(404);
    await api('DELETE', `/api/admin/pages/${c}`); await api('DELETE', `/api/admin/pages/${p}`);
    const entry = (await api('GET', '/api/admin/trash')).json().entries.find((x: any) => x.title === 'Geheim');
    await api('POST', `/api/admin/trash/${entry.id}/restore`, {});
    expect((await get('/geheim')).code).toBe(404);
  });

  it('Export mit offenen Änderungen: Der veröffentlichte Stand enthält den heutigen Inhalt des Blocks', async () => {
    t = await createTestApp(); await absatz();
    const a = await page('A');
    const block = (await api('POST', '/api/admin/blocks', { name: 'Tel', type: 'absatz' })).json();
    await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: 'ALT' } });
    await api('POST', `/api/admin/pages/${a}/elements/from-block`, { blockId: block.id }); await publish(a);
    await api('PATCH', `/api/admin/blocks/${block.id}`, { data: { headline: 'NEU' } });
    await el(a, 'absatz', { headline: 'Entwurf' });
    const before = await live('/a');
    extra = await createTestApp();
    importContent(extra.ctx, bundle(), { mode: 'replace', userId: null });
    expect(await live('/a', extra)).toEqual(before);
  });

  it('Import meldet fehlende Felder und eine andere Standardsprache', async () => {
    t = await createTestApp(); await langs(['de', 'en']);
    await api('POST', '/api/admin/content-types', { key: 'xtext', name: 'X', fields: [{ key: 'alt', label: 'T', type: 'text' }, { key: 'neu', label: 'N', type: 'text' }] });
    const a = await page('Produkte'); await el(a, 'xtext', { alt: '1', neu: '2' });
    await api('PUT', `/api/admin/pages/${a}/translations/en`, { title: 'Products', slug: 'products', status: 'published' }); await publish(a);
    extra = await createTestApp(); await langs(['en'], extra);
    await api('POST', '/api/admin/content-types', { key: 'xtext', name: 'X', fields: [{ key: 'alt', label: 'T', type: 'text' }] }, extra);
    const args = importContent(extra.ctx, bundle(), { mode: 'merge', userId: null }).warnings.map((w) => w.args);
    expect(args).toContainEqual(['X: N']);
    expect(args).toContainEqual(['de', 'en']);
  });

  it('Kommentare kommen aus dem Papierkorb mit zurück', async () => {
    t = await createTestApp();
    const a = await page('A');
    await api('POST', `/api/admin/pages/${a}/comments`, { body: 'Freigabe offen' });
    await api('DELETE', `/api/admin/pages/${a}`);
    const [entry] = (await api('GET', '/api/admin/trash')).json().entries;
    await api('POST', `/api/admin/trash/${entry.id}/restore`, {});
    expect((await api('GET', `/api/admin/pages/${a}/comments`)).json()).toHaveLength(1);
  });
});
