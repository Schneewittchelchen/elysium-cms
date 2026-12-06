import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** MCP-Schnittstelle: KI-Agenten pflegen Inhalte – mit den Rechten des Kontos, dem der Token gehört */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: string, url: string, payload?: unknown, cookie = t.token) => t.req({ method: method as 'GET', url, payload: payload as object, cookie });

async function token(scope: 'mcp' | 'mcp-read' | 'delivery' | 'preview' = 'mcp', cookie = t.token) {
  const res = await api('POST', '/api/admin/tokens', { name: `Agent ${scope}`, scope, currentPassword: cookie === t.token ? 'sehr-geheim-123' : 'auch-geheim-456' }, cookie);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { token: string }).token;
}
let nextId = 1;
const rpc = (bearer: string | null, method: string, params?: unknown, extra: Record<string, string> = {}) =>
  t.app.inject({
    method: 'POST',
    url: '/api/mcp',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...extra },
    payload: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });
/** Werkzeug aufrufen; liefert das Ergebnis als Objekt bzw. den Fehlertext */
async function tool<T = any>(bearer: string, name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; data: T; text: string }> {
  const res = await rpc(bearer, 'tools/call', { name, arguments: args });
  expect(res.statusCode, res.body).toBe(200);
  const result = res.json().result as { content: { type: string; text: string }[]; isError: boolean };
  expect(result, res.body).toBeTruthy();
  const text = result.content[0]!.text;
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { ok: !result.isError, data: data as T, text };
}
async function role(name: string, permissions: string[], pageMounts: number[] = []) {
  const res = await api('POST', '/api/admin/roles', { name, permissions, pageMounts });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { id: number }).id;
}
async function user(email: string, roleIds: number[]) {
  const res = await api('POST', '/api/admin/users', { name: email, email, password: 'auch-geheim-456', roleIds });
  expect(res.statusCode, res.body).toBe(200);
  return { id: (res.json() as { id: number }).id, cookie: await t.login(email, 'auch-geheim-456') };
}
async function textType() {
  const res = await api('POST', '/api/admin/content-types', {
    key: 'absatz',
    name: 'Absatz',
    kind: 'element',
    fields: [{ key: 'headline', label: 'Überschrift', type: 'text', required: true }, { key: 'text', label: 'Text', type: 'textarea' }],
  });
  expect(res.statusCode, res.body).toBe(200);
}

describe('MCP: Protokoll', () => {
  it('verlangt einen Agent-Token', async () => {
    t = await createTestApp();
    const none = await rpc(null, 'tools/list');
    expect(none.statusCode).toBe(401);
    expect(none.headers['www-authenticate']).toContain('Bearer');
    expect((await rpc('mdt_erfunden', 'tools/list')).statusCode).toBe(401);
    // Tokens für die Auslieferung sind keine Agent-Tokens
    expect((await rpc(await token('delivery'), 'tools/list')).statusCode).toBe(401);
    expect((await rpc(await token('preview'), 'tools/list')).statusCode).toBe(401);
    // Die Sitzung des Backends zählt hier nicht
    const withCookie = await t.req({ method: 'POST', url: '/api/mcp', cookie: t.token, payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(withCookie.statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/mcp' })).statusCode).toBe(405);
  });

  it('spricht das Protokoll: Begrüßung, Mitteilungen, Werkzeugliste', async () => {
    t = await createTestApp();
    const bearer = await token();
    const init = await rpc(bearer, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.statusCode, init.body).toBe(200);
    expect(init.headers['cache-control']).toBe('no-store');
    expect(init.json().result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'elysium' } });
    expect(init.json().result.instructions).toContain('publish_page');
    // Unbekannte Version: der Server nennt seine neueste
    expect((await rpc(bearer, 'initialize', { protocolVersion: '1999-01-01' })).json().result.protocolVersion).toBe('2025-11-25');

    const note = await t.app.inject({ method: 'POST', url: '/api/mcp', headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` }, payload: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    expect(note.statusCode).toBe(202);
    expect(note.body).toBe('');
    expect((await rpc(bearer, 'ping')).json().result).toEqual({});

    const tools = (await rpc(bearer, 'tools/list')).json().result.tools as { name: string; description: string; inputSchema: { type: string; properties: Record<string, unknown>; required?: string[] }; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[];
    expect(tools.length).toBeGreaterThan(20);
    for (const tool of tools) {
      expect(tool.inputSchema.type, tool.name).toBe('object');
      expect(tool.description.length, tool.name).toBeGreaterThan(20);
    }
    const byName = Object.fromEntries(tools.map((x) => [x.name, x]));
    expect(byName.get_page!.inputSchema.required).toEqual(['id']);
    expect(byName.get_page!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(byName.delete_page!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(Object.keys(byName.add_element!.inputSchema.properties)).toEqual(['pageId', 'type', 'data', 'index']);

    const unknown = (await rpc(bearer, 'resources/list')).json();
    expect(unknown.error.code).toBe(-32601);
    expect((await rpc(bearer, 'tools/call', { name: 'gibt_es_nicht' })).json().error.code).toBe(-32602);
    // Mehrere Anfragen auf einmal
    const batch = await t.app.inject({ method: 'POST', url: '/api/mcp', headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` }, payload: JSON.stringify([{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 'b', method: 'ping' }]) });
    expect(batch.json().map((r: { id: string }) => r.id)).toEqual(['a', 'b']);
    const broken = await t.app.inject({ method: 'POST', url: '/api/mcp', headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` }, payload: JSON.stringify({ hallo: 'welt' }) });
    expect(broken.json().error.code).toBe(-32600);
  });

  it('weist Webseiten fremder Adressen ab', async () => {
    t = await createTestApp();
    const bearer = await token();
    expect((await rpc(bearer, 'ping', undefined, { origin: 'https://evil.example', host: 'localhost:4000' })).statusCode).toBe(403);
    expect((await rpc(bearer, 'ping', undefined, { origin: 'http://localhost:4000', host: 'localhost:4000' })).statusCode).toBe(200);
  });
});

describe('MCP: Inhalte pflegen', () => {
  it('legt eine Seite mit Inhalt an und veröffentlicht sie – wie über die Oberfläche', async () => {
    t = await createTestApp();
    await textType();
    const bearer = await token();

    const types = await tool<{ key: string; kind: string; fields: { key: string }[] }[]>(bearer, 'list_content_types');
    expect(types.data.find((x) => x.key === 'absatz')?.fields.map((f) => f.key)).toEqual(['headline', 'text']);

    const page = await tool<{ id: number; path: string; status: string }>(bearer, 'create_page', { title: 'Über den Agenten' });
    expect(page.ok, page.text).toBe(true);
    expect(page.data).toMatchObject({ path: '/ueber-den-agenten', status: 'draft' });

    const first = await tool<{ id: number }>(bearer, 'add_element', { pageId: page.data.id, type: 'absatz', data: { headline: 'Hallo', text: 'Erster Absatz' } });
    expect(first.ok, first.text).toBe(true);
    const second = await tool<{ id: number }>(bearer, 'add_element', { pageId: page.data.id, type: 'absatz', data: { headline: 'Ganz oben' }, index: 0 });
    expect(second.ok, second.text).toBe(true);
    // Pflichtfeld fehlt: Die Antwort nennt das Feld, damit der Agent sich korrigieren kann
    const bad = await tool(bearer, 'add_element', { pageId: page.data.id, type: 'absatz', data: { text: 'ohne Überschrift' } });
    expect(bad.ok).toBe(false);
    expect(bad.text).toContain('headline');

    expect((await tool(bearer, 'update_element', { id: first.data.id, data: { headline: 'Hallo Welt', text: 'Geändert' } })).ok).toBe(true);
    expect((await tool(bearer, 'move_element', { id: first.data.id, index: 0 })).ok).toBe(true);
    const detail = await tool<{ elements: { id: number; data: { headline: string } }[] }>(bearer, 'get_page', { id: page.data.id });
    expect(detail.data.elements.map((e) => e.data.headline)).toEqual(['Hallo Welt', 'Ganz oben']);

    // Noch nicht live …
    expect((await t.app.inject({ method: 'GET', url: '/page/ueber-den-agenten' })).statusCode).toBe(404);
    const published = await tool<{ status: string }>(bearer, 'publish_page', { id: page.data.id, note: 'vom Agenten' });
    expect(published.ok, published.text).toBe(true);
    const live = await t.app.inject({ method: 'GET', url: '/page/ueber-den-agenten' });
    expect(live.statusCode).toBe(200);
    expect(live.body).toContain('Hallo Welt');

    expect((await tool(bearer, 'update_page', { id: page.data.id, meta: { seoTitle: 'Agent' } })).ok).toBe(true);
    expect((await tool<{ id: number }[]>(bearer, 'list_pages')).data.some((p) => p.id === page.data.id)).toBe(true);
    expect((await tool(bearer, 'unpublish_page', { id: page.data.id })).ok).toBe(true);
    expect((await t.app.inject({ method: 'GET', url: '/page/ueber-den-agenten' })).statusCode).toBe(404);
    expect((await tool(bearer, 'delete_page', { id: page.data.id })).ok).toBe(true);
    // … liegt im Papierkorb des Backends
    expect((await api('GET', '/api/admin/trash')).body).toContain('Über den Agenten');

    // Im Verlauf steht, dass ein Agent gehandelt hat – und mit wessen Token
    const log = t.ctx.db.prepare("SELECT user_id, summary FROM audit_log WHERE summary LIKE '%Agent-Token%'").all() as { user_id: number; summary: string }[];
    expect(log.length).toBeGreaterThan(2);
    expect(log.every((l) => l.user_id === 1 && l.summary.includes('„Agent mcp“'))).toBe(true);
  });

  it('prüft Angaben, bevor etwas aufgerufen wird', async () => {
    t = await createTestApp();
    const bearer = await token();
    for (const args of [{}, { id: 'eins' }, { id: -1 }, { id: 1.5 }, { id: '1/../../users' }]) {
      const res = await tool(bearer, 'get_page', args);
      expect(res.ok, JSON.stringify(args)).toBe(false);
      expect(res.text).toContain('Ungültige Angaben');
    }
    // Schlüssel und Sprachen landen nie ungeprüft in der Adresse
    expect((await tool(bearer, 'get_page_translation', { pageId: 1, lang: '../../users' })).text).toContain('Ungültige Angaben');
    const odd = await tool(bearer, 'list_records', { type: 'x&type=y/../../users' });
    expect(odd.ok).toBe(false);
    expect(odd.text).not.toContain('@');
  });
});

describe('MCP: Rechte', () => {
  it('lässt einen Nur-lesen-Token nichts ändern', async () => {
    t = await createTestApp();
    const bearer = await token('mcp-read');
    const tools = (await rpc(bearer, 'tools/list')).json().result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
    expect(tools.length).toBeGreaterThan(5);
    expect(tools.every((x) => x.annotations.readOnlyHint)).toBe(true);
    expect((await tool(bearer, 'list_pages')).ok).toBe(true);
    // Auch wer den Namen kennt, kommt nicht durch
    expect((await rpc(bearer, 'tools/call', { name: 'create_page', arguments: { title: 'x' } })).json().error.code).toBe(-32602);
    expect((await api('GET', '/api/admin/pages')).json()).toHaveLength(0);
  });

  it('gibt dem Agenten genau die Rechte des Kontos – auch wenn sie sich ändern', async () => {
    t = await createTestApp();
    await textType();
    const area = ((await api('POST', '/api/admin/pages', { title: 'Bereich A', parentId: null })).json() as { id: number }).id;
    const other = ((await api('POST', '/api/admin/pages', { title: 'Bereich B', parentId: null })).json() as { id: number }).id;
    const roleId = await role('Bereich A', ['pages.view', 'pages.edit', 'pages.create', 'tokens.manage'], [area]);
    const rita = await user('rita@example.com', [roleId]);
    const bearer = await token('mcp', rita.cookie);

    // Im eigenen Bereich arbeiten
    const child = await tool<{ id: number }>(bearer, 'create_page', { title: 'Unterseite', parentId: area });
    expect(child.ok, child.text).toBe(true);
    expect((await tool(bearer, 'add_element', { pageId: child.data.id, type: 'absatz', data: { headline: 'ok' } })).ok).toBe(true);
    // Außerhalb: weder lesen noch schreiben, und im Baum taucht nichts davon auf
    expect((await tool(bearer, 'get_page', { id: other })).ok).toBe(false);
    expect((await tool(bearer, 'create_page', { title: 'Fremd', parentId: other })).ok).toBe(false);
    expect((await tool(bearer, 'create_page', { title: 'Ganz oben' })).ok).toBe(false);
    expect((await tool(bearer, 'add_element', { pageId: other, type: 'absatz', data: { headline: 'nein' } })).ok).toBe(false);
    expect((await tool<{ id: number }[]>(bearer, 'list_pages')).data.map((p) => p.id).sort()).toEqual([area, child.data.id].sort());
    // Rechte, die das Konto nicht hat
    const publish = await tool(bearer, 'publish_page', { id: child.data.id });
    expect(publish.ok).toBe(false);
    expect((await tool(bearer, 'delete_page', { id: child.data.id })).ok).toBe(false);
    expect((await tool(bearer, 'list_media')).ok).toBe(false);

    // Dem Konto wird ein Recht entzogen: Der Token verliert es im selben Moment
    expect((await api('PATCH', `/api/admin/roles/${roleId}`, { name: 'Bereich A', permissions: ['pages.view', 'tokens.manage'], pageMounts: [area] })).statusCode).toBe(200);
    expect((await tool(bearer, 'create_page', { title: 'Noch eine', parentId: area })).ok).toBe(false);
    expect((await tool(bearer, 'get_page', { id: area })).ok).toBe(true);

    // Konto deaktiviert: Der Token gilt nicht mehr
    expect((await api('PATCH', `/api/admin/users/${rita.id}`, { isActive: false })).statusCode).toBe(200);
    expect((await rpc(bearer, 'tools/list')).statusCode).toBe(401);
    // … und wird mit dem Konto zusammen wertlos
    expect((await api('DELETE', `/api/admin/users/${rita.id}`)).statusCode).toBe(200);
    expect((await rpc(bearer, 'tools/list')).statusCode).toBe(401);
  });

  it('lässt sich der interne Weg von außen nicht benutzen', async () => {
    t = await createTestApp();
    const bearer = await token();
    await tool(bearer, 'list_pages');
    for (const value of ['', 'x', 'undefined', '__proto__', 'constructor']) {
      const res = await t.app.inject({ method: 'GET', url: '/api/admin/users', headers: { 'x-requested-with': 'elysium', 'x-elysium-agent-call': value } });
      expect(res.statusCode, value).toBe(401);
    }
    // Werkzeuge erreichen nur ihre festen Routen – die Benutzerverwaltung gehört nicht dazu
    const names = ((await rpc(bearer, 'tools/list')).json().result.tools as { name: string }[]).map((x) => x.name).join(' ');
    expect(names).not.toMatch(/user|role|token|setting|password/);
  });
});
