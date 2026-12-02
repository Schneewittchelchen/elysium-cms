import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** Volltextsuche: im Backend über den Arbeitsstand, für Frontends nur über Veröffentlichtes. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown, cookie = t.token) => t.req({ method, url, payload: payload as object, cookie });
interface Hit {
  kind: string;
  id: number;
  title: string;
  path?: string;
  info?: string;
  snippet: string;
  to?: string;
}
const live = async (q: string, extra = '') => ((await t.req({ method: 'GET', url: `/api/delivery/search?q=${encodeURIComponent(q)}${extra}` })).json() as { total: number; results: Hit[] }).results;
const admin = async (q: string, cookie = t.token) => ((await api('GET', `/api/admin/search?q=${encodeURIComponent(q)}`, undefined, cookie)).json() as { hits: Hit[] }).hits;
const pageByPath = async (path: string) => ((await api('GET', '/api/admin/pages')).json() as { id: number; path: string }[]).find((p) => p.path === path)!;
const doc = (...paragraphs: string[]) => ({ type: 'doc', content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) });

describe('Volltextsuche', () => {
  it('findet im Backend sofort, für Besucher erst nach dem Veröffentlichen', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByPath('/produkte');
    const res = await api('POST', `/api/admin/pages/${produkte.id}/elements`, {
      type: 'text',
      data: { headline: 'Ersatzteile', body: doc('Wir liefern jede Zylinderkopfdichtung innerhalb von 24 Stunden.', 'Auch Sonderanfertigungen sind möglich.') },
    });
    expect(res.statusCode).toBe(200);

    // Im Backend: Arbeitsstand, mit Ausschnitt um die Fundstelle
    const hits = await admin('zylinderkopfdichtung');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: 'page', id: produkte.id, info: '/produkte', to: `/pages/${produkte.id}` });
    expect(hits[0]!.snippet).toContain('Zylinderkopfdichtung innerhalb');
    // Besucher sehen den Stand von vor der Änderung
    expect(await live('Zylinderkopfdichtung')).toEqual([]);

    expect((await api('POST', `/api/admin/pages/${produkte.id}/publish`, {})).statusCode).toBe(200);
    const found = await live('Zylinderkopfdichtung');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'page', id: produkte.id, path: '/produkte', title: 'Produkte' });
    expect(found[0]!.snippet).toContain('Zylinderkopfdichtung');

    // Alle Begriffe müssen vorkommen – egal in welcher Reihenfolge und Schreibweise
    expect(await live('sonderanfertigungen ZYLINDERKOPFDICHTUNG')).toHaveLength(1);
    expect(await live('Zylinderkopfdichtung Raumschiff')).toEqual([]);
    expect(await live('x')).toEqual([]);
    expect(await live('')).toEqual([]);
  });

  it('stellt Treffer im Titel nach oben und zeigt Besuchern keine Entwürfe', async () => {
    t = await createTestApp({ demo: true });
    const titles = (await live('produkt')).map((h) => h.title);
    expect(titles.slice(0, 3).sort()).toEqual(['Produkt Alpha', 'Produkt Beta', 'Produkte']);
    // „Kontakt“ ist in den Beispielseiten ein Entwurf
    expect((await live('Kontakt')).some((h) => h.path === '/kontakt')).toBe(false);
    expect((await admin('Kontakt')).some((h) => h.info === '/kontakt')).toBe(true);
    expect((await t.req({ method: 'GET', url: '/api/delivery/search?q=produkt&limit=1' })).json()).toMatchObject({ query: 'produkt', total: 1 });
  });

  it('zeigt im Backend nur Treffer aus dem eigenen Seitenbereich', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByPath('/produkte');
    const role = ((await api('POST', '/api/admin/roles', { name: 'Nur Produkte', permissions: ['pages.view'], pageMounts: [produkte.id] })).json() as { id: number }).id;
    expect((await api('POST', '/api/admin/users', { name: 'Bereich', email: 'bereich@example.com', password: 'auch-geheim-456', roleIds: [role] })).statusCode).toBe(200);
    const cookie = await t.login('bereich@example.com', 'auch-geheim-456');
    const infos = (await admin('uns produkt impressum', cookie)).map((h) => h.info);
    expect(infos.every((i) => i!.startsWith('/produkte'))).toBe(true);
    expect((await admin('produkt', cookie)).length).toBeGreaterThan(0);
    expect((await admin('impressum', cookie)).filter((h) => h.kind === 'page')).toEqual([]);
    expect((await t.req({ method: 'GET', url: '/api/admin/search?q=produkt' })).statusCode).toBe(401);
  });
});
