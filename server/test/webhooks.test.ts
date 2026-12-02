import http from 'node:http';
import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** Webhooks: Ereignisse werden signiert an eine Adresse geschickt, das Ergebnis steht im Zustellprotokoll. */
let t: TestApp;
let receiver: http.Server | null = null;
afterEach(async () => {
  await t?.close();
  await new Promise((r) => (receiver ? receiver.close(r) : r(null)));
  receiver = null;
});

const api = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, cookie = t.token) => t.req({ method, url, payload: payload as object, cookie });

interface Received {
  headers: http.IncomingHttpHeaders;
  body: string;
}
/** Kleiner Empfänger: merkt sich jede Nachricht und antwortet mit dem gewünschten Status */
async function listen(status = 200) {
  const got: Received[] = [];
  receiver = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      got.push({ headers: req.headers, body });
      res.statusCode = status;
      res.end('ok');
    });
  });
  await new Promise<void>((r) => receiver!.listen(0, '127.0.0.1', r));
  return { got, url: `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook` };
}
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Bedingung trat nicht ein');
}
interface Hook {
  id: number;
  secret: string;
  active: boolean;
  events: string[];
  last: { ok: boolean; status: number | null; event: string; error: string } | null;
}
const hooks = async () => ((await api('GET', '/api/admin/webhooks')).json() as { hooks: Hook[]; events: { key: string }[] }).hooks;

describe('Webhooks', () => {
  it('schickt abonnierte Ereignisse signiert und protokolliert die Zustellung', async () => {
    t = await createTestApp({ demo: true });
    const { got, url } = await listen();
    const hook = (await api('POST', '/api/admin/webhooks', { name: 'Build', url, events: ['page:afterPublish'] })).json() as Hook;
    expect(hook.secret).toMatch(/^whsec_/);
    expect(hook).toMatchObject({ active: true, events: ['page:afterPublish'], last: null });

    const page = ((await api('GET', '/api/admin/pages')).json() as { id: number; path: string }[]).find((p) => p.path === '/kontakt')!;
    // Ein Ereignis, das nicht abonniert ist, löst nichts aus
    await api('PATCH', `/api/admin/pages/${page.id}`, { title: 'Kontakt & Anfahrt' });
    expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);
    await until(() => got.length === 1);

    const msg = JSON.parse(got[0]!.body) as { event: string; data: { page: { id: number; title: string }; path: string } };
    expect(msg).toMatchObject({ event: 'page:afterPublish', data: { page: { id: page.id, title: 'Kontakt & Anfahrt' }, path: '/kontakt' } });
    expect(got[0]!.headers['x-mediend-event']).toBe('page:afterPublish');
    expect(got[0]!.headers['x-mediend-signature']).toBe(`sha256=${createHmac('sha256', hook.secret).update(got[0]!.body).digest('hex')}`);
    await until(async () => (await hooks())[0]!.last !== null);
    expect((await hooks())[0]!.last).toMatchObject({ ok: true, status: 200, event: 'page:afterPublish' });

    // Ausgeschaltet: keine Nachricht mehr
    await api('PATCH', `/api/admin/webhooks/${hook.id}`, { name: 'Build', url, events: ['page:afterPublish', 'page:afterUnpublish'], active: false });
    await api('POST', `/api/admin/pages/${page.id}/unpublish`, {});
    await new Promise((r) => setTimeout(r, 60));
    expect(got).toHaveLength(1);
  });

  it('meldet beim Testen Fehler des Empfängers und unerreichbare Adressen', async () => {
    t = await createTestApp();
    const { got, url } = await listen(404);
    const hook = (await api('POST', '/api/admin/webhooks', { name: 'Kaputt', url, events: ['media:afterUpload'] })).json() as Hook;
    const result = (await api('POST', `/api/admin/webhooks/${hook.id}/test`)).json() as { ok: boolean; status: number; error: string; attempts: number };
    expect(result).toMatchObject({ ok: false, status: 404, error: 'Antwort 404', attempts: 1 });
    expect(JSON.parse(got[0]!.body)).toMatchObject({ event: 'ping' });

    await new Promise((r) => receiver!.close(r));
    receiver = null;
    const down = (await api('POST', `/api/admin/webhooks/${hook.id}/test`)).json() as { ok: boolean; status: number | null; error: string };
    expect(down.ok).toBe(false);
    expect(down.status).toBeNull();
    expect(down.error).toContain('Nicht erreichbar');
    const log = ((await api('GET', `/api/admin/webhooks/${hook.id}/deliveries`)).json() as { deliveries: { ok: boolean }[] }).deliveries;
    expect(log.map((d) => d.ok)).toEqual([false, false]);

    expect((await api('DELETE', `/api/admin/webhooks/${hook.id}`)).statusCode).toBe(200);
    expect(await hooks()).toEqual([]);
  });

  it('prüft die Angaben und ist Administratoren vorbehalten', async () => {
    t = await createTestApp();
    expect((await api('POST', '/api/admin/webhooks', { name: 'x', url: 'ftp://example.com', events: ['page:afterPublish'] })).statusCode).toBe(400);
    expect((await api('POST', '/api/admin/webhooks', { name: 'x', url: 'kein link', events: ['page:afterPublish'] })).statusCode).toBe(400);
    expect((await api('POST', '/api/admin/webhooks', { name: 'x', url: 'https://example.com/h', events: ['gibt:esNicht'] })).statusCode).toBe(400);
    const role = ((await api('POST', '/api/admin/roles', { name: 'Redaktion light', permissions: ['pages.view', 'pages.edit'], pageMounts: [] })).json() as { id: number }).id;
    await api('POST', '/api/admin/users', { name: 'Red', email: 'red@example.com', password: 'auch-geheim-456', roleIds: [role] });
    const cookie = await t.login('red@example.com', 'auch-geheim-456');
    expect((await api('GET', '/api/admin/webhooks', undefined, cookie)).statusCode).toBe(403);
  });
});
