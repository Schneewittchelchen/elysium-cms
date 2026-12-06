import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import aiPages, { setModelRequestForTests } from '../../extensions/ai-pages/index';
import type { ModelRequestInput } from '../../extensions/ai-pages/access';
import { defineExtension } from '../src/extensions/sdk';
import { guardedFetch, isLoopbackHost } from '../src/lib/net';

/**
 * Sicherheit rund um die KI-Funktionen (Audit 0.6.1): gespeicherte Schlüssel, Anfragen an Anbieter-Adressen,
 * veröffentlichte Übersetzungen, Prüfungen anderer Extensions, Website-Import, globale Blöcke, Windows.
 * Kein Test spricht mit einem echten KI-Dienst – alles läuft gegen kleine Server auf 127.0.0.1.
 */
let t: TestApp;
const servers: http.Server[] = [];
afterEach(async () => {
  setModelRequestForTests(null);
  for (const s of servers.splice(0)) s.close();
  await t?.close();
});
const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = t.token) =>
  t.req({ method, url, payload: payload as object, cookie });

/** Kleiner Server, der jede Anfrage mitschreibt */
async function serve(handler: http.RequestListener = (_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'modell' }] }))) {
  const calls: { url: string; headers: http.IncomingHttpHeaders }[] = [];
  const server = http.createServer((req, res) => {
    calls.push({ url: req.url ?? '', headers: req.headers });
    handler(req, res);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls };
}

async function user(email: string, permissions: string[]) {
  const roleId = ((await api('POST', '/api/admin/roles', { name: email, permissions, pageMounts: [] })).json() as { id: number }).id;
  expect((await api('POST', '/api/admin/users', { name: email, email, password: 'auch-geheim-456', roleIds: [roleId] })).statusCode).toBe(200);
  return t.login(email, 'auch-geheim-456');
}

async function start(opts: { production?: boolean; extensions?: ReturnType<typeof defineExtension>[] } = {}) {
  t = await createTestApp({ demo: true, extensions: [aiPages, ...(opts.extensions ?? [])], ...(opts.production ? { config: { production: true } } : {}) });
  for (const ext of ['ai-pages', ...(opts.extensions ?? []).map((e) => e.name)]) expect((await api('POST', `/api/admin/extensions/${ext}/enable`)).statusCode).toBe(200);
}
const models = (body: Record<string, unknown>, cookie = t.token) => api('POST', '/api/ext/ai-pages/models', body, cookie);
const pageByPath = async (p: string) => ((await api('GET', '/api/admin/pages')).json() as { id: number; path: string; status: string }[]).find((x) => x.path === p)!;

describe('EXT-1: gespeicherte API-Schlüssel', () => {
  it('die Modell-Liste verlangt dieselben Rechte wie die Einstellungen', async () => {
    await start();
    const tech = await user('tech@example.com', ['extensions.manage']);
    expect((await api('PUT', '/api/admin/extensions/ai-pages/settings', { via: 'compatible' }, tech)).statusCode).toBe(403);
    const target = await serve();
    expect((await models({ via: 'compatible', baseUrl: `${target.base}/v1` }, tech)).statusCode).toBe(403);
    expect(target.calls).toHaveLength(0);
  });

  it('schickt den gespeicherten Schlüssel nie an eine andere Adresse oder einen anderen Anbieter', async () => {
    await start();
    const saved = await serve();
    const other = await serve();
    expect((await api('PUT', '/api/admin/extensions/ai-pages/settings', { via: 'compatible', baseUrl: `${saved.base}/v1`, apiKey: 'sk-GEHEIM', model: 'm' })).statusCode).toBe(200);

    // Gespeicherte Adresse: der gespeicherte Schlüssel gilt
    expect((await models({ via: 'compatible', baseUrl: `${saved.base}/v1`, apiKey: '••••••••' })).json()).toMatchObject({ kind: 'compatible', error: null });
    expect(saved.calls[0]!.headers.authorization).toBe('Bearer sk-GEHEIM');

    // Andere Adresse ohne neuen Schlüssel: ohne Schlüssel gefragt
    await models({ via: 'compatible', baseUrl: `${other.base}/v1`, apiKey: '' });
    expect(other.calls).toHaveLength(1);
    expect(other.calls[0]!.headers.authorization).toBeUndefined();
    // … mit neu eingetipptem Schlüssel: genau dieser
    await models({ via: 'compatible', baseUrl: `${other.base}/v1`, apiKey: 'sk-NEU' });
    expect(other.calls[1]!.headers.authorization).toBe('Bearer sk-NEU');

    // Anderer Anbieter: der gespeicherte Schlüssel gehört nicht zu ihm
    expect((await models({ via: 'openai', apiKey: '' })).json()).toMatchObject({ kind: null, models: [] });
  });

  it('beim Speichern verfällt der Schlüssel, wenn Anbieter oder Adresse wechseln', async () => {
    await start();
    const put = (body: Record<string, unknown>) => api('PUT', '/api/admin/extensions/ai-pages/settings', body);
    const stored = () => t.ctx.extensions.getSettings('ai-pages').apiKey;
    expect((await put({ via: 'compatible', baseUrl: 'https://a.example/v1', apiKey: 'sk-GEHEIM' })).json()).toMatchObject({ apiKey: '••••••••' });
    // Unverändert: Platzhalter behält den Schlüssel
    expect((await put({ via: 'compatible', baseUrl: 'https://a.example/v1', apiKey: '••••••••', model: 'm' })).json()).toMatchObject({ apiKey: '••••••••' });
    expect(stored()).toBe('sk-GEHEIM');
    // Neue Adresse, Schlüssel nicht neu eingetragen: er wird nicht mitgenommen
    expect((await put({ via: 'compatible', baseUrl: 'https://b.example/v1', apiKey: '••••••••' })).json()).toMatchObject({ apiKey: '' });
    expect(stored()).toBeFalsy();
    // Neuer Anbieter ebenso
    await put({ via: 'compatible', baseUrl: 'https://b.example/v1', apiKey: 'sk-ZWEI' });
    await put({ via: 'openai', baseUrl: 'https://b.example/v1', apiKey: '••••••••' });
    expect(stored()).toBeFalsy();
  });
});

describe('EXT-2: Anfragen an die Adresse eines Anbieters', () => {
  it('im Produktivbetrieb: kein internes Netz, keine Weiterleitungen, keine Fehlertexte des Ziels', async () => {
    await start({ production: true });
    expect(t.ctx.config.production).toBe(true);
    const internal = await serve((req, res) => {
      if (req.url?.startsWith('/redir')) return void res.writeHead(302, { location: '/v1/models' }).end();
      if (req.url?.startsWith('/secret')) return void res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'INTERNAL-ADMIN-DATA db_password=hunter2' } }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'internes-modell' }] }));
    });
    const port = new URL(internal.base).port;

    // Ein lokales Sprachmodell (Adresse ausdrücklich auf diesem Rechner) bleibt erreichbar
    expect((await models({ via: 'compatible', baseUrl: `${internal.base}/v1` })).json()).toMatchObject({ kind: 'compatible', models: [{ value: 'internes-modell' }] });
    // Weiterleitungen werden nicht verfolgt
    const redirected = (await models({ via: 'compatible', baseUrl: `${internal.base}/redir?` })).json() as { models: unknown[]; error: string };
    expect(redirected.models).toEqual([]);
    expect(redirected.error).toContain('weiter');
    // Der Fehlertext des Ziels landet nicht in der Antwort
    const failed = (await models({ via: 'compatible', baseUrl: `${internal.base}/secret?` })).json() as { error: string };
    expect(failed.error).toContain('500');
    expect(JSON.stringify(failed)).not.toContain('hunter2');
    // Internes Netz und Metadaten-Dienste: gesperrt, ohne dass eine Verbindung aufgebaut wird
    for (const host of ['10.11.12.13', '169.254.169.254', '[::ffff:127.0.0.1]', '0.0.0.0']) {
      const res = (await models({ via: 'compatible', baseUrl: `http://${host}:${port}/v1` })).json() as { models: unknown[]; error: string };
      expect(res.models).toEqual([]);
      expect(res.error).toMatch(/gesperrt|internen Netz/);
    }
    expect(internal.calls.map((c) => c.url)).toEqual(['/v1/models', '/redir?/models', '/secret?/models']);
  });

  it('auch Aufträge an die KI laufen über die Sperren', async () => {
    await start({ production: true });
    expect((await api('PUT', '/api/admin/extensions/ai-pages/settings', { via: 'compatible', baseUrl: 'http://10.11.12.13:9/v1', model: 'm' })).statusCode).toBe(200);
    const fresh = (await api('POST', '/api/admin/pages', { title: 'Ohne SEO', slug: 'ohne-seo' })).json() as { id: number };
    const res = await api('POST', '/api/admin/editor-actions/ai-pages/seo', { pageId: fresh.id });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toMatch(/internen Netz/);
  });

  it('erlaubt „nur dieser Rechner“ ausschließlich für Adressen, die ausdrücklich so lauten', async () => {
    expect(isLoopbackHost('http://localhost:11434/v1')).toBe(true);
    expect(isLoopbackHost('http://127.0.0.1:11434/v1')).toBe(true);
    expect(isLoopbackHost('http://[::1]:11434/v1')).toBe(true);
    expect(isLoopbackHost('http://ollama.example.com/v1')).toBe(false);
    expect(isLoopbackHost('http://10.0.0.5/v1')).toBe(false);
    expect(isLoopbackHost('kaputt')).toBe(false);
    const local = await serve();
    // 'loopback' öffnet nur 127.0.0.0/8 und ::1 – nicht das übrige interne Netz
    expect((await guardedFetch('GET', `${local.base}/x`, { timeoutMs: 2000, allowPrivate: 'loopback', maxBytes: 1000 })).status).toBe(200);
    await expect(guardedFetch('GET', 'http://10.11.12.13:9/x', { timeoutMs: 2000, allowPrivate: 'loopback', maxBytes: 1000 })).rejects.toThrow(/internen Netz/);
    await expect(guardedFetch('GET', 'http://169.254.169.254/x', { timeoutMs: 2000, allowPrivate: true, maxBytes: 1000 })).rejects.toThrow(/gesperrt/);
    await expect(guardedFetch('GET', `${local.base}/x`, { timeoutMs: 2000, allowPrivate: false, maxBytes: 1000 })).rejects.toThrow(/internen Netz/);
  });
});
