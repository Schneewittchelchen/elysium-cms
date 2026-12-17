import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { parseTrustProxy } from '../src/config';

/** Live-Updates fürs Frontend: ein offener Kanal meldet, sobald sich für Besucher etwas ändert */
let t: TestApp;
const open: http.ClientRequest[] = [];
afterEach(async () => {
  for (const req of open.splice(0)) req.destroy();
  await t?.close();
});
const api = (method: string, url: string, payload?: unknown) => t.req({ method: method as 'GET', url, payload: payload as object, cookie: t.token });

/** Kanal öffnen; liefert Kopfzeilen und eine Funktion, die auf das nächste Ereignis wartet */
async function listen(headers: Record<string, string> = {}) {
  const address = await t.app.listen({ port: 0, host: '127.0.0.1' }).catch(() => null);
  const port = (t.app.server.address() as { port: number }).port;
  void address;
  let buffer = '';
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/delivery/events', headers }, resolve);
    req.on('error', reject);
    open.push(req);
  });
  res.setEncoding('utf8');
  res.on('data', (chunk: string) => (buffer += chunk));
  /** Das nächste Ereignis – oder null, wenn innerhalb kurzer Zeit keins kommt */
  const next = async () => {
    for (let waited = 0; waited < 400; waited += 10) {
      const m = /event: change\ndata: (.*)\n\n/.exec(buffer);
      if (m) {
        buffer = buffer.slice(m.index + m[0].length);
        return JSON.parse(m[1]!) as { event: string; pageId: number | null; path: string | null };
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    return null;
  };
  return { res, next };
}

describe('Live-Updates', () => {
  it('meldet Veröffentlichen, Zurückziehen und Löschen – aber nichts über Entwürfe', async () => {
    t = await createTestApp();
    const { res, next } = await listen({ origin: 'https://www.example.com' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.headers['cache-control']).toBe('no-store');
    // Frontends anderer Adressen dürfen zuhören (wie bei der übrigen Auslieferung)
    expect(res.headers['access-control-allow-origin']).toBeTruthy();

    const page = ((await api('POST', '/api/admin/pages', { title: 'Neuigkeiten', parentId: null })).json() as { id: number }).id;
    // Entwurf angelegt und umbenannt: für Besucher ändert sich nichts
    await api('PATCH', `/api/admin/pages/${page}`, { title: 'Aktuelles' });
    expect(await next()).toBeNull();

    await api('POST', `/api/admin/pages/${page}/publish`, {});
    expect(await next()).toEqual({ event: 'publish', pageId: page, path: '/neuigkeiten' });

    await api('PATCH', `/api/admin/pages/${page}`, { slug: 'aktuelles' });
    expect(await next()).toMatchObject({ event: 'update', pageId: page, path: '/aktuelles' });

    await api('PATCH', `/api/admin/pages/${page}`, { status: 'draft' });
    expect(await next()).toMatchObject({ event: 'unpublish', pageId: page });

    await api('POST', `/api/admin/pages/${page}/publish`, {});
    expect((await next())?.event).toBe('publish');
    await api('DELETE', `/api/admin/pages/${page}`);
    expect(await next()).toMatchObject({ event: 'delete', pageId: page });
  });

  it('verrät keine Pfade von Seiten, die Besucher noch nicht sehen (geplant oder unter einem Entwurf)', async () => {
    t = await createTestApp();
    const { next } = await listen();
    const create = async (title: string, parentId: number | null = null) => ((await api('POST', '/api/admin/pages', { title, parentId })).json() as { id: number }).id;
    const secret = await create('Geheimer Bereich');
    const product = await create('Neues Produkt 2027', secret);
    await api('POST', `/api/admin/pages/${product}/publish`, {});
    expect(await next()).toEqual({ event: 'publish', pageId: null, path: null });

    const planned = await create('Ankündigung');
    await api('PATCH', `/api/admin/pages/${planned}`, { publishAt: new Date(Date.now() + 86_400_000).toISOString() });
    await api('POST', `/api/admin/pages/${planned}/publish`, {});
    expect(await next()).toEqual({ event: 'publish', pageId: null, path: null });
    await api('PATCH', `/api/admin/pages/${planned}`, { status: 'draft' });
    expect(await next()).toEqual({ event: 'unpublish', pageId: null, path: null });

    // Öffentliche Seiten melden sich weiter mit Pfad – auch beim Zurückziehen
    const open = await create('Offen');
    await api('POST', `/api/admin/pages/${open}/publish`, {});
    expect(await next()).toEqual({ event: 'publish', pageId: open, path: '/offen' });
    await api('PATCH', `/api/admin/pages/${open}`, { status: 'draft' });
    expect(await next()).toEqual({ event: 'unpublish', pageId: open, path: '/offen' });
  });

  it('gibt es nur bei öffentlicher Auslieferung und begrenzt die Verbindungen je Absender', async () => {
    t = await createTestApp();
    for (let i = 0; i < 8; i++) expect((await listen()).res.statusCode).toBe(200);
    const ninth = await listen();
    expect(ninth.res.statusCode).toBe(429);

    const settings = (await api('GET', '/api/admin/settings')).json();
    expect((await api('PUT', '/api/admin/settings', { ...settings, deliveryPublic: false })).statusCode).toBe(200);
    for (const req of open.splice(0)) req.destroy();
    await new Promise((r) => setTimeout(r, 50));
    expect((await listen()).res.statusCode).toBe(403);
  });

  it('begrenzt die Verbindungen auch je IPv6-/48-Netz (ein Anschluss hat viele /64-Netze)', async () => {
    t = await createTestApp({ config: { trustProxy: parseTrustProxy('true') } });
    const from = (net: string, n: number) => ({ 'x-forwarded-for': `2001:db8:${net}:${n.toString(16)}::1` });
    // Je /64 höchstens 8, je /48 höchstens 32: vier volle /64-Netze, das fünfte bekommt nichts mehr
    for (let n = 0; n < 4; n++) for (let i = 0; i < 8; i++) expect((await listen(from('1', n))).res.statusCode).toBe(200);
    expect((await listen(from('1', 4))).res.statusCode).toBe(429);
    // Ein anderes /48 ist davon nicht betroffen
    expect((await listen(from('2', 0))).res.statusCode).toBe(200);
  });
});
