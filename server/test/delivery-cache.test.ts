import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** Zwischenspeichern der Auslieferung: ETag/304 für öffentliche Antworten, nie für persönliche. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const get = (url: string, headers: Record<string, string> = {}, cookie?: string) => t.req({ method: 'GET', url, headers, cookie });
const api = (method: 'GET' | 'PUT' | 'PATCH' | 'POST', url: string, payload?: unknown) => t.req({ method, url, payload: payload as object, cookie: t.token });

describe('Auslieferung: Zwischenspeichern', () => {
  it('antwortet auf bekannte Fassungen mit 304 und liefert nach einer Änderung neu aus', async () => {
    t = await createTestApp({ demo: true });
    const first = await get('/page/produkte');
    const etag = first.headers.etag as string;
    expect(first.statusCode).toBe(200);
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(first.headers['cache-control']).toBe('public, max-age=0, must-revalidate');

    const again = await get('/page/produkte', { 'if-none-match': etag });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
    expect((await get('/page/produkte', { 'if-none-match': `W/${etag}, "anderes"` })).statusCode).toBe(304);
    expect((await get('/api/delivery/navigation', { 'if-none-match': etag })).statusCode).toBe(200);

    // Nach dem Veröffentlichen einer Änderung passt die alte Kennung nicht mehr
    const page = ((await api('GET', '/api/admin/pages')).json() as { id: number; path: string }[]).find((p) => p.path === '/produkte')!;
    await api('POST', `/api/admin/pages/${page.id}/elements`, { type: 'text', data: { headline: 'Neu', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Frisch.' }] }] } } });
    await api('POST', `/api/admin/pages/${page.id}/publish`, {});
    const changed = await get('/page/produkte', { 'if-none-match': etag });
    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(etag);
  });

  it('lässt persönliche Antworten außen vor und nennt CDNs die eingestellte Dauer', async () => {
    t = await createTestApp({ demo: true, config: { publicUrl: 'http://cms.example.test' } });
    // Angemeldet (Vorschau möglich): nie zwischenspeichern, keine Kennung
    const personal = await get('/page/produkte', {}, t.token);
    expect(personal.headers['cache-control']).toBe('private, no-store');
    expect(personal.headers.etag).toBeUndefined();
    // Backend-Antworten bekommen keine Kennung
    expect((await api('GET', '/api/admin/pages')).headers.etag).toBeUndefined();

    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, deliveryCacheSeconds: 300 })).statusCode).toBe(200);
    expect((await get('/page/produkte')).headers['cache-control']).toBe('public, max-age=0, s-maxage=300, stale-while-revalidate=300');
    expect((await api('PUT', '/api/admin/settings', { ...site, deliveryCacheSeconds: 999_999 })).statusCode).toBe(422);
  });
});
