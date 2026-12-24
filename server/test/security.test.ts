import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import sharp from 'sharp';
import { createTestApp, type TestApp } from './helpers';
import { defineExtension } from '../src/extensions/sdk';
import { parseTrustProxy } from '../src/config';
import { SESSION_COOKIE } from '../src/auth/session';

let t: TestApp;
afterEach(async () => t?.close());

const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = t.token) =>
  t.req({ method, url, payload: payload as object, cookie });

async function page(title: string, parentId: number | null = null) {
  const res = await api('POST', '/api/admin/pages', { title, parentId });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { id: number; slug: string; path: string };
}

/** Gültige Daten für den mitgelieferten Inhaltstyp „text“ */
const text = (headline: string) => ({ headline, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] } });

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

function multipart(parts: { name: string; value?: string; filename?: string; type?: string; data?: Buffer }[]) {
  const boundary = '----elysiumsec';
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(
      Buffer.from(
        p.filename
          ? `--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: ${p.type}\r\n\r\n`
          : `--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"\r\n\r\n${p.value}`,
      ),
    );
    if (p.data) chunks.push(p.data);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat(chunks) };
}

const importBundle = (bundle: object, mode: 'merge' | 'replace' = 'merge') =>
  t.req({
    method: 'POST',
    url: '/api/admin/import',
    cookie: t.token,
    ...multipart([
      { name: 'mode', value: mode },
      { name: 'file', filename: 'export.json', type: 'application/json', data: Buffer.from(JSON.stringify(bundle)) },
    ]),
  });

describe('Seitenbereiche lassen sich nicht über die Benutzerverwaltung umgehen', () => {
  async function setup() {
    t = await createTestApp();
    const produkte = await page('Produkte');
    const intern = await page('Intern');
    const perms = ['pages.view', 'pages.edit', 'users.manage', 'tokens.manage'];
    const scoped = await role('Produkt-Team', perms, [produkte.id]);
    const open = await role('Freie Redaktion', ['pages.view', 'pages.edit']);
    const p = await user('p@example.com', [scoped]);
    return { produkte, intern, scoped, open, p };
  }

  it('eingeschränkte Benutzer können sich keine uneingeschränkte Rolle geben', async () => {
    const { intern, open, scoped, p } = await setup();
    const res = await api('PATCH', `/api/admin/users/${p.id}`, { roleIds: [scoped, open] }, p.token);
    expect(res.statusCode, res.body).toBe(403);
    // … und auch keinem neuen Konto
    const created = await api('POST', '/api/admin/users', { name: 'X', email: 'x@example.com', password: 'auch-geheim-456', roleIds: [open] }, p.token);
    expect(created.statusCode, created.body).toBe(403);
    // Bereich bleibt zu
    expect((await api('GET', `/api/admin/pages/${intern.id}`, undefined, p.token)).statusCode).toBe(403);
    // Die eigene (eingeschränkte) Rolle darf weiter vergeben werden
    const ok = await api('POST', '/api/admin/users', { name: 'Y', email: 'y@example.com', password: 'auch-geheim-456', roleIds: [scoped] }, p.token);
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it('eingeschränkte Benutzer können keine Konten mit größerem Bereich übernehmen', async () => {
    const { open, p } = await setup();
    const editor = await user('redaktion@example.com', [open]);
    const res = await api('PATCH', `/api/admin/users/${editor.id}`, { password: 'uebernommen-123456' }, p.token);
    expect(res.statusCode, res.body).toBe(403);
    expect((await api('DELETE', `/api/admin/users/${editor.id}`, undefined, p.token)).statusCode).toBe(403);
  });

  it('eingeschränkte Benutzer sehen Entwürfe außerhalb ihres Bereichs auch nicht über die Vorschau', async () => {
    const { produkte, intern, p } = await setup();
    // Fremder Entwurf: existiert für sie in der Vorschau schlicht nicht (404, verrät auch nicht, dass es ihn gibt)
    const outside = await t.req({ method: 'GET', url: `/page${intern.path}?preview=1`, cookie: p.token });
    expect(outside.statusCode, outside.body).toBe(404);
    const byId = await t.req({ method: 'GET', url: `/api/delivery/pages/${intern.id}?preview=1`, cookie: p.token });
    expect(byId.statusCode, byId.body).toBe(404);
    // Fremde veröffentlichte Seite: live abrufbar, aber nicht deren Arbeitsstand
    await api('POST', `/api/admin/pages/${intern.id}/publish`, {});
    expect((await t.req({ method: 'GET', url: `/page${intern.path}`, cookie: p.token })).statusCode).toBe(200);
    expect((await t.req({ method: 'GET', url: `/page${intern.path}?preview=1`, cookie: p.token })).statusCode).toBe(403);
    const inside = await t.req({ method: 'GET', url: `/page${produkte.path}?preview=1`, cookie: p.token });
    expect(inside.statusCode, inside.body).toBe(200);
    // Preview-Tokens gelten für alle Seiten → für eingeschränkte Benutzer gesperrt
    const token = await api('POST', '/api/admin/tokens', { name: 'Vorschau', scope: 'preview', currentPassword: 'auch-geheim-456' }, p.token);
    expect(token.statusCode, token.body).toBe(403);
    expect((await api('POST', '/api/admin/tokens', { name: 'Live', scope: 'delivery', currentPassword: 'auch-geheim-456' }, p.token)).statusCode).toBe(200);
  });

  it('das Dashboard zeigt eingeschränkten Benutzern nur Seiten aus ihrem Bereich', async () => {
    const { p } = await setup();
    const dash = ((await api('GET', '/api/admin/dashboard', undefined, p.token)).json() as { data: { recent: { pages: { title: string }[] } } }).data.recent;
    expect(dash.pages.map((x) => x.title)).toEqual(['Produkte']);
  });
});

describe('Import behandelt die Datei als nicht vertrauenswürdig', () => {
  const bundle = (over: object = {}) => ({
    format: 'elysium-export',
    version: 1,
    exportedAt: new Date().toISOString(),
    contentTypes: [],
    media: [],
    pages: [],
    redirects: [],
    ...over,
  });

  it('säubert Links, Richtext und Seiteneinstellungen wie beim normalen Speichern', async () => {
    t = await createTestApp();
    await api('POST', '/api/admin/content-types', {
      key: 'teaser',
      name: 'Teaser',
      fields: [
        { key: 'title', label: 'Titel', type: 'text' },
        { key: 'link', label: 'Link', type: 'link' },
        { key: 'body', label: 'Text', type: 'richtext' },
      ],
    });
    const res = await importBundle(
      bundle({
        pages: [
          {
            id: 1,
            parentId: null,
            sorting: 0,
            title: 'Importiert',
            slug: 'Böser Slug/../x',
            kind: 'link',
            status: 'published',
            hiddenInNav: false,
            isHome: false,
            meta: { linkUrl: 'javascript:alert(1)', seoTitle: 'ok', evil: { nested: true } },
            publishAt: 'kein-datum',
            elements: [
              {
                id: 1,
                type: 'teaser',
                sorting: 0,
                data: {
                  title: 'Hallo',
                  unknown: '<script>',
                  link: { type: 'url', url: 'javascript:alert(document.cookie)' },
                  body: {
                    type: 'doc',
                    content: [
                      { type: 'paragraph', content: [{ type: 'text', text: 'Klick', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)', onclick: 'x' } }] }] },
                      { type: 'script', content: [{ type: 'text', text: 'alert(1)' }] },
                    ],
                  },
                },
                settings: { anchor: '"><img src=x onerror=alert(1)>', environments: 'kein-array' },
              },
            ],
          },
        ],
      }),
    );
    expect(res.statusCode, res.body).toBe(200);

    const pages = (await api('GET', '/api/admin/pages')).json() as { id: number; title: string; slug: string }[];
    const imported = pages.find((p) => p.title === 'Importiert')!;
    expect(imported.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    const detail = (await api('GET', `/api/admin/pages/${imported.id}`)).json() as {
      meta: Record<string, unknown>;
      publishAt: string | null;
      elements: { data: Record<string, unknown>; settings: Record<string, unknown> }[];
    };
    expect(detail.meta.linkUrl ?? '').toBe('');
    expect(detail.meta).not.toHaveProperty('evil');
    expect(detail.meta.seoTitle).toBe('ok');
    expect(detail.publishAt).toBeNull();
    const el = detail.elements[0]!;
    expect(el.data.link).toBeNull();
    expect(el.data).not.toHaveProperty('unknown');
    expect(JSON.stringify(el.data.body)).not.toContain('javascript:');
    expect(JSON.stringify(el.data.body)).not.toContain('script');
    expect(JSON.stringify(el.settings)).not.toContain('onerror');
  });

  it('lehnt ungültige Inhaltstypen ab, statt sie ungeprüft zu speichern', async () => {
    t = await createTestApp();
    const res = await importBundle(
      bundle({ contentTypes: [{ key: 'kaputt', name: 'Kaputt', fields: [{ key: '__proto__', label: 'x', type: 'text' }] }] }),
    );
    expect(res.statusCode, res.body).toBe(400);
    expect((await api('GET', '/api/admin/content-types/kaputt')).statusCode).toBe(404);
  });
});

describe('Bild-Varianten', () => {
  it('begrenzt Speicherplatz und Tempo beim Erzeugen von Varianten, ohne echte Größen auszusperren', async () => {
    t = await createTestApp();
    const png = await sharp({ create: { width: 2000, height: 2000, channels: 3, background: '#336699' } }).png().toBuffer();
    const up = await t.req({
      method: 'POST',
      url: '/api/admin/media',
      cookie: t.token,
      ...multipart([{ name: 'file', filename: 'bild.png', type: 'image/png', data: png }]),
    });
    expect(up.statusCode, up.body).toBe(200);
    const url = (up.json() as { url: string }).url;
    const get = (query: string) => t.app.inject({ method: 'GET', url: `${url}${query}` });

    // Mehr Größen anfragen, als pro Bild gespeichert werden: alle werden ausgeliefert, die ältesten verdrängt
    for (let w = 20; w < 20 + 10 * 70; w += 10) expect((await get(`?w=${w}`)).statusCode).toBe(200);
    const stored = () => fs.readdirSync(t.ctx.media.variantsDir).length;
    expect(stored()).toBe(60);

    // Wer massenhaft neue Varianten anfordert, wird gebremst …
    const codes: number[] = [];
    for (let h = 20; h < 20 + 10 * 190; h += 10) codes.push((await get(`?w=100&h=${h}`)).statusCode);
    expect(codes.at(-1)).toBe(429);
    expect(codes.filter((c) => c === 200).length).toBe(240 - 70);
    expect(stored()).toBe(60);
    // … bereits erzeugte Varianten und das Original bleiben aber abrufbar
    expect((await get(`?w=100&h=${20 + 10 * 160}`)).statusCode).toBe(200);
    expect((await get('')).statusCode).toBe(200);
  }, 30_000); // rechnet Dutzende Bildvarianten – auf einem ausgelasteten Rechner reichen die üblichen 5 s nicht

  it('erzeugt nie Größeres als das Original und für gleiche Ergebnisse nur eine Datei', async () => {
    t = await createTestApp();
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#993366' } }).png().toBuffer();
    const up = await t.req({ method: 'POST', url: '/api/admin/media', cookie: t.token, ...multipart([{ name: 'file', filename: 'klein.png', type: 'image/png', data: png }]) });
    const url = (up.json() as { url: string }).url;
    const get = (query: string) => t.app.inject({ method: 'GET', url: `${url}${query}` });
    const stored = () => fs.readdirSync(t.ctx.media.variantsDir).length;

    // Hochskalieren gibt es nicht: 2560 × 2560 aus einem 64-px-Bild bleibt 64 × 64
    const big = await get('?w=2560&h=2560');
    expect(big.statusCode).toBe(200);
    const meta = await sharp(big.rawPayload).metadata();
    expect([meta.width, meta.height]).toEqual([64, 64]);
    // Alles, was dasselbe Ergebnis hat, teilt sich eine Datei: andere Übergrößen, „q“ bei PNG, „fit“ bei einer Kante
    for (const q of ['?w=2000&h=2000', '?w=640&h=640', '?w=2560&h=2560&q=30', '?w=2560&h=2560&q=95']) expect((await get(q)).statusCode).toBe(200);
    expect(stored()).toBe(1);
    for (const q of ['?format=png&q=30', '?format=png&q=60', '?format=png&q=95', '?format=png&fit=contain']) expect((await get(q)).statusCode).toBe(200);
    expect(stored()).toBe(2);

    // Gleichzeitige Anfragen nach derselben neuen Variante: alle bekommen sie, keine scheitert
    const codes = (await Promise.all(Array.from({ length: 6 }, () => get('?w=30&format=webp')))).map((r) => r.statusCode);
    expect(codes).toEqual([200, 200, 200, 200, 200, 200]);
    expect(fs.readdirSync(t.ctx.media.variantsDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('nimmt keine Bilder mit absurd großen Abmessungen an', async () => {
    t = await createTestApp();
    // PNG-Kopf, der 60000 × 60000 Pixel behauptet (Dekompressionsbombe)
    const head = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const dims = Buffer.alloc(8);
    dims.writeUInt32BE(60000, 0);
    dims.writeUInt32BE(60000, 4);
    const bomb = Buffer.concat([head, dims, Buffer.from('0802000000', 'hex'), Buffer.alloc(64)]);
    const res = await t.req({
      method: 'POST',
      url: '/api/admin/media',
      cookie: t.token,
      ...multipart([{ name: 'file', filename: 'bombe.png', type: 'image/png', data: bomb }]),
    });
    expect(res.statusCode, res.body).toBe(400);
  });
});

describe('Sonstiges', () => {
  it('die Live-Vorschau übersteht kaputte Element-Einstellungen', async () => {
    t = await createTestApp({ demo: true });
    const pages = (await api('GET', '/api/admin/pages')).json() as { id: number; kind: string; elementCount: number }[];
    const p = pages.find((x) => x.elementCount > 0)!;
    const detail = (await api('GET', `/api/admin/pages/${p.id}`)).json() as { elements: { id: number }[] };
    const res = await api('POST', `/api/admin/pages/${p.id}/preview`, {
      drafts: [{ id: detail.elements[0]!.id, settings: { environments: 'kein-array', visibleFrom: 12 } }],
    });
    expect(res.statusCode, res.body).toBe(200);
  });

  it('Antworten des Admin-APIs werden nirgends zwischengespeichert', async () => {
    t = await createTestApp();
    for (const url of ['/api/admin/pages', '/api/auth/me', '/api/admin/users']) {
      expect((await api('GET', url)).headers['cache-control'], url).toBe('no-store');
    }
    // auch Fehlerantworten (z. B. ohne Anmeldung)
    expect((await t.app.inject({ method: 'GET', url: '/api/admin/pages' })).headers['cache-control']).toBe('no-store');
    // Die öffentliche Delivery bleibt cachebar
    expect((await t.app.inject({ method: 'GET', url: '/api/delivery/routes' })).headers['cache-control']).toContain('public');
  });

  it('/demo liefert für Prototyp-Schlüssel die Startseite statt eines Fehlers', async () => {
    t = await createTestApp();
    const res = await t.app.inject({ method: 'GET', url: '/demo/constructor' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
  });
});

describe('Zweite Prüfrunde', () => {
  it('externe Weiterleitungen stehen nur im JSON – ein Client, der Weiterleitungen folgt, landet nie auf fremden Servern', async () => {
    t = await createTestApp({ demo: true });
    await api('POST', '/api/admin/redirects', { fromPath: '/gewinnspiel', toUrl: 'https://fremd.example/p.json', statusCode: 301 });
    const ext = await t.app.inject({ method: 'GET', url: '/page/gewinnspiel' });
    expect(ext.statusCode).toBe(301);
    expect(ext.headers.location).toBeUndefined();
    expect(ext.headers['x-elysium-redirect']).toBe('https://fremd.example/p.json');
    expect(ext.json().redirect.to).toBe('https://fremd.example/p.json');

    // Interne Weiterleitungen (gleiches Backend) behalten den Location-Header
    const pages = (await api('GET', '/api/admin/pages')).json() as { id: number; title: string }[];
    await api('PATCH', `/api/admin/pages/${pages.find((p) => p.title === 'Produkte')!.id}`, { slug: 'angebot' });
    expect((await t.app.inject({ method: 'GET', url: '/page/produkte' })).headers.location).toBe('/page/angebot');
  });

  it('vertraut Proxy-Headern nur von lokalen/privaten Proxys, nicht von beliebigen Clients', async () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('true')).toBe('loopback, linklocal, uniquelocal');
    expect(parseTrustProxy('10.0.0.5, 192.168.1.0/24')).toBe('10.0.0.5, 192.168.1.0/24');

    t = await createTestApp({ config: { trustProxy: parseTrustProxy('true') } });
    const robots = (remoteAddress: string) =>
      t.app.inject({ method: 'GET', url: '/robots.txt', remoteAddress, headers: { host: 'cms.example.com', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' } });
    // Direkt aus dem Internet: gefälschte Header werden ignoriert
    expect((await robots('203.0.113.9')).body).toContain('http://cms.example.com/sitemap.xml');
    expect((await robots('203.0.113.9')).body).not.toContain('evil.example');
    // Über den eigenen Proxy (lokal): Header gelten
    expect((await robots('127.0.0.1')).body).toContain('https://evil.example/sitemap.xml');
  });

  it('über HTTPS trägt das Sitzungs-Cookie das Präfix __Host- und ein untergeschobenes Cookie zählt nicht', async () => {
    t = await createTestApp({ config: { trustProxy: parseTrustProxy('true') } });
    const https = { 'x-forwarded-proto': 'https', 'x-requested-with': 'elysium' };
    const login = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: https, payload: { email: 'ada@example.com', password: 'sehr-geheim-123' } });
    expect(login.statusCode, login.body).toBe(200);
    const cookie = login.cookies.find((c) => c.name.includes(SESSION_COOKIE))!;
    expect(cookie.name).toBe(`__Host-${SESSION_COOKIE}`);
    expect(cookie).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Strict', path: '/' });
    expect(cookie.domain).toBeUndefined();

    const me = (name: string) => t.app.inject({ method: 'GET', url: '/api/auth/me', headers: { ...https, cookie: `${name}=${cookie.value}` } });
    expect((await me(`__Host-${SESSION_COOKIE}`)).statusCode).toBe(200);
    // Ein Cookie ohne Präfix kann eine Nachbar-Subdomain setzen – über HTTPS wird es nicht akzeptiert
    expect((await me(SESSION_COOKIE)).statusCode).toBe(401);
    // Abmelden räumt das Präfix-Cookie weg
    const out = await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...https, cookie: `__Host-${SESSION_COOKIE}=${cookie.value}` } });
    expect(out.cookies.find((c) => c.name === `__Host-${SESSION_COOKIE}`)?.value).toBe('');
    expect((await me(`__Host-${SESSION_COOKIE}`)).statusCode).toBe(401);
  });

  it('Extensions: geheime Einstellungen nur auf oberster Ebene, Seitenbereiche auch in eigenen Routen prüfbar', async () => {
    const nested = defineExtension({
      name: 'nested-secret',
      version: '1.0.0',
      settings: [{ key: 'list', label: 'Liste', type: 'repeater', fields: [{ key: 'token', label: 'Token', type: 'text', secret: true }] }],
      setup() {},
    });
    await expect(createTestApp({ extensions: [nested] }).then((x) => x.close())).rejects.toThrow(/secret/i);

    const stats = defineExtension({
      name: 'page-stats',
      version: '1.0.0',
      setup(ctx) {
        const perm = ctx.registerPermission('view', 'Statistik');
        ctx.routes((app, { guard, pageAllowed }) => {
          app.get('/pages', { preHandler: guard(perm) }, async (req) =>
            (ctx.db.prepare('SELECT id, title FROM pages ORDER BY id').all() as { id: number; title: string }[]).filter((p) => pageAllowed(req, p.id)),
          );
        });
      },
    });
    t = await createTestApp({ extensions: [stats] });
    await api('POST', '/api/admin/extensions/page-stats/enable', {});
    const produkte = await page('Produkte');
    await page('Intern');
    const scoped = await role('Statistik-Team', ['pages.view', 'ext.page-stats.view'], [produkte.id]);
    const u = await user('s@example.com', [scoped]);
    const titles = async (cookie: string) => ((await api('GET', '/api/ext/page-stats/pages', undefined, cookie)).json() as { title: string }[]).map((p) => p.title);
    expect(await titles(u.token)).toEqual(['Produkte']);
    expect(await titles(t.token)).toEqual(['Produkte', 'Intern']);
  });
});

describe('Dritte Prüfrunde: Rechte', () => {
  it('weist unangemeldete Anfragen ans Admin-API ab, bevor der Body gelesen wird – auch über kodierte Pfade', async () => {
    t = await createTestApp();
    const post = (url: string, headers: Record<string, string> = {}) =>
      t.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json', 'x-requested-with': 'elysium', ...headers }, payload: '{"kaputt' });
    // Kaputtes JSON ohne Anmeldung: 401 (nicht 400) – der Body wurde also gar nicht erst geparst
    expect((await post('/api/admin/import')).statusCode).toBe(401);
    expect((await post('/api/admin/redirects')).statusCode).toBe(401);
    expect((await post('/api/%61dmin/redirects')).statusCode).toBe(401);
    // Import nimmt nur Datei-Uploads an (kein riesiges JSON im Speicher)
    const json = await t.req({ method: 'POST', url: '/api/admin/import', cookie: t.token, payload: { format: 'elysium-export' } });
    expect(json.statusCode, json.body).toBe(400);

    // Kodierte Pfade bekommen dieselben Schutzmaßnahmen wie die normalen
    const login = await t.app.inject({ method: 'POST', url: '/api/%61uth/login', headers: { origin: 'https://fremd.example' }, payload: { email: 'ada@example.com', password: 'sehr-geheim-123' } });
    expect(login.statusCode).toBe(403);
    expect(login.headers['access-control-allow-origin']).toBeUndefined();
    const users = await t.app.inject({ method: 'GET', url: '/api/%61dmin/users', headers: { origin: 'https://fremd.example' } });
    expect(users.headers['access-control-allow-origin']).toBeUndefined();
    expect(users.headers['cache-control']).toBe('no-store');
  });

  it('ohne Veröffentlichungsrecht lässt sich eine Live-Seite weder umwandeln noch auf ein anderes Ziel umbiegen', async () => {
    t = await createTestApp();
    const link = (await api('POST', '/api/admin/pages', { title: 'Shop', kind: 'link' })).json() as { id: number; path: string };
    await api('PATCH', `/api/admin/pages/${link.id}`, { status: 'published', meta: { linkUrl: 'https://shop.example.com' } });
    const normal = await page('Normal');
    await api('PATCH', `/api/admin/pages/${normal.id}`, { status: 'published' });
    const autor = await user('autor@example.com', [await role('Nur Bearbeiten', ['pages.view', 'pages.edit', 'pages.create'])]);
    const patch = (id: number, body: object, cookie = autor.token) => api('PATCH', `/api/admin/pages/${id}`, body, cookie);

    expect((await patch(link.id, { kind: 'page' })).statusCode).toBe(403);
    expect((await patch(normal.id, { kind: 'link', meta: { linkUrl: 'https://evil.example/' } })).statusCode).toBe(403);
    expect((await patch(link.id, { meta: { linkUrl: 'https://evil.example/' } })).statusCode).toBe(403);
    // Inhalte gehören nur auf Seiten – nicht auf Links oder Ordner, und Datensatz-Typen sind keine Seitenelemente
    expect((await api('POST', `/api/admin/pages/${link.id}/elements`, { type: 'text' }, autor.token)).statusCode).toBe(400);
    // Unverändert mitgeschickte Werte (normales Speichern der Eigenschaften) bleiben erlaubt
    expect((await patch(link.id, { title: 'Shop', kind: 'link', meta: { linkUrl: 'https://shop.example.com' } })).statusCode).toBe(200);
    // Der Titel einer veröffentlichten Seite gilt sofort → auch das ist eine Veröffentlichung
    expect((await patch(link.id, { title: 'Shop!' })).statusCode).toBe(403);
    // Entwürfe darf der Autor frei umwandeln
    const draft = (await api('POST', '/api/admin/pages', { title: 'Entwurf', kind: 'link' }, autor.token)).json() as { id: number };
    expect((await patch(draft.id, { kind: 'page' })).statusCode).toBe(200);

    // Mit Veröffentlichungsrecht: Umwandeln friert den Stand sofort als Live-Version ein (nichts ist „aus Versehen“ live)
    const converted = await patch(link.id, { kind: 'page' }, t.token);
    expect(converted.statusCode, converted.body).toBe(200);
    expect(converted.json().liveVersionId).not.toBeNull();
    const added = await api('POST', `/api/admin/pages/${link.id}/elements`, { type: 'text', data: text('NOCH NICHT LIVE') }, autor.token);
    expect(added.statusCode, added.body).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: `/page${link.path}` })).body).not.toContain('NOCH NICHT LIVE');
  });

  it('Datensatz-Typen lassen sich nicht als Seitenelement anlegen', async () => {
    t = await createTestApp();
    await api('POST', '/api/admin/content-types', { key: 'person', name: 'Person', kind: 'record', fields: [{ key: 'name', label: 'Name', type: 'text' }] });
    const p = await page('Seite');
    expect((await api('POST', `/api/admin/pages/${p.id}/elements`, { type: 'person' })).statusCode).toBe(400);
  });

  it('eingeschränkte Benutzer: kein Umsortieren fremder Geschwister, kein Export/Import, keine fremden Titel in der Vorschau', async () => {
    t = await createTestApp();
    const produkte = await page('Produkte');
    const intern = await page('Intern Geheimprojekt');
    await api('PATCH', `/api/admin/pages/${produkte.id}`, { status: 'published' });
    const all = ['pages.view', 'pages.edit', 'pages.create', 'pages.publish', 'pages.delete', 'settings.manage', 'records.edit', 'records.publish', 'contentTypes.manage', 'redirects.manage', 'media.manage'];
    const p = await user('p@example.com', [await role('Produkt-Team', all, [produkte.id])]);

    // Der Einstiegspunkt des eigenen Bereichs lässt sich nicht zwischen fremden Seiten umsortieren
    expect((await api('POST', `/api/admin/pages/${produkte.id}/move`, { parentId: null, index: 1 }, p.token)).statusCode).toBe(403);
    // Export/Import betreffen alle Inhalte
    expect((await api('GET', '/api/admin/export', undefined, p.token)).statusCode).toBe(403);
    const imp = await t.req({
      method: 'POST',
      url: '/api/admin/import',
      cookie: p.token,
      ...multipart([{ name: 'mode', value: 'replace' }, { name: 'file', filename: 'x.json', type: 'application/json', data: Buffer.from('{}') }]),
    });
    expect(imp.statusCode, imp.body).toBe(403);
    // … und ohne Seitenbereich braucht der Import alle Rechte, die er ausübt
    const halb = await user('halb@example.com', [await role('Halb', ['settings.manage', 'pages.delete', 'pages.publish', 'pages.view'])]);
    const imp2 = await t.req({
      method: 'POST',
      url: '/api/admin/import',
      cookie: halb.token,
      ...multipart([{ name: 'mode', value: 'merge' }, { name: 'file', filename: 'x.json', type: 'application/json', data: Buffer.from('{}') }]),
    });
    expect(imp2.statusCode, imp2.body).toBe(403);

    // Vorschau: Navigation, Routen und eingebettete Navigation zeigen keine fremden Entwürfe
    for (const url of ['/api/delivery/navigation?preview=1', '/api/delivery/routes?preview=1', `/page${produkte.path}?preview=1`]) {
      const res = await t.req({ method: 'GET', url, cookie: p.token });
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).not.toContain('Geheimprojekt');
    }
    const preview = await api('POST', `/api/admin/pages/${produkte.id}/preview`, { drafts: [] }, p.token);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.body).not.toContain('Geheimprojekt');
    // Uneingeschränkte sehen den Entwurf weiterhin
    expect((await t.req({ method: 'GET', url: '/api/delivery/routes?preview=1', cookie: t.token })).body).toContain('Geheimprojekt');
    void intern;
  });

  it('Kontosperre gilt auch für gleichzeitig eintreffende Versuche', async () => {
    t = await createTestApp();
    const attempt = (password: string) => t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-requested-with': 'elysium' }, payload: { email: 'ada@example.com', password } });
    // 9 falsche und 1 richtiger Versuch gleichzeitig (unter der IP-Drosselung): Sobald gesperrt ist, zählt auch der Treffer nicht
    const results = await Promise.all([...Array.from({ length: 9 }, () => attempt('falsch-falsch')), attempt('sehr-geheim-123')]);
    expect(results.at(-1)!.statusCode).toBe(401);
    // Gebremst wird nur dieser Absender – das Konto selbst bleibt für andere erreichbar (sonst könnte jeder jeden aussperren)
    const row = t.ctx.db.prepare('SELECT locked_until FROM users WHERE email = ?').get('ada@example.com') as { locked_until: string | null };
    expect(row.locked_until).toBeNull();
    const other = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-requested-with': 'elysium' }, payload: { email: 'ada@example.com', password: 'sehr-geheim-123' }, remoteAddress: '203.0.113.5' });
    expect(other.statusCode).toBe(200);
  });
});

describe('Dritte Prüfrunde: IDs und Zwischenspeicher', () => {
  it('vergibt IDs gelöschter Seiten, Dateien und Versionen nie neu', async () => {
    t = await createTestApp();
    const a = await page('A');
    await api('DELETE', `/api/admin/pages/${a.id}`);
    const b = await page('B');
    expect(b.id).toBeGreaterThan(a.id);

    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#336699' } }).png().toBuffer();
    const up = async () =>
      (await t.req({ method: 'POST', url: '/api/admin/media', cookie: t.token, ...multipart([{ name: 'file', filename: 'x.png', type: 'image/png', data: png }]) })).json() as { id: number };
    const m1 = await up();
    await api('DELETE', `/api/admin/media/${m1.id}`);
    expect((await up()).id).toBeGreaterThan(m1.id);
  });

  it('liefert nach Löschen und Neuveröffentlichen nie den Inhalt einer anderen (gelöschten) Seite aus', async () => {
    t = await createTestApp();
    const a = await page('A');
    await api('POST', `/api/admin/pages/${a.id}/elements`, { type: 'text', data: text('GEHEIMER-ALTER-INHALT') });
    await api('POST', `/api/admin/pages/${a.id}/publish`, {});
    expect((await t.app.inject({ method: 'GET', url: '/page/a' })).body).toContain('GEHEIMER-ALTER-INHALT');
    await api('DELETE', `/api/admin/pages/${a.id}`);
    const b = await page('B');
    await api('POST', `/api/admin/pages/${b.id}/elements`, { type: 'text', data: text('Neuer Inhalt') });
    await api('POST', `/api/admin/pages/${b.id}/publish`, {});
    const res = await t.app.inject({ method: 'GET', url: '/page/b' });
    expect(res.body).toContain('Neuer Inhalt');
    expect(res.body).not.toContain('GEHEIMER-ALTER-INHALT');
  });
});

describe('Dritte Prüfrunde: Datenfluss', () => {
  it('Weiterleitungen: nur http(s)/Pfade als Ziel, keine Schleifen, keine Serverfehler, manuelle bleiben erhalten', async () => {
    t = await createTestApp();
    const mk = (fromPath: string, toUrl: string) => api('POST', '/api/admin/redirects', { fromPath, toUrl });
    expect((await mk('/a', 'mailto:a@b.de')).statusCode).toBe(400);
    expect((await mk('/b', 'tel:1\r\n2')).statusCode).toBe(400);
    expect((await mk('/c', 'https://example.com/\u0001x')).statusCode).toBe(400);
    expect((await mk('/loop', '/loop')).statusCode).toBe(400);
    // Sonderzeichen im Ziel führen nicht zu einem Serverfehler (Header werden sicher kodiert)
    expect((await mk('/euro', 'https://example.com/angebot-€')).statusCode).toBe(200);
    const euro = await t.app.inject({ method: 'GET', url: '/page/euro' });
    expect(euro.statusCode).toBe(301);
    expect(euro.json().redirect.to).toBe('https://example.com/angebot-€');
    expect((await mk('/alt', '/neu-ü')).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/page/alt' })).statusCode).toBe(301);

    // Ein Autor ohne Weiterleitungs-Recht kann eine manuelle Weiterleitung nicht per Umbenennen zerstören
    expect((await mk('/aktion', 'https://shop.example.com/aktion')).statusCode).toBe(200);
    const autor = await user('autor@example.com', [await role('Nur Bearbeiten', ['pages.view', 'pages.edit', 'pages.create'])]);
    const draft = (await api('POST', '/api/admin/pages', { title: 'Aktion' }, autor.token)).json() as { id: number; slug: string };
    expect(draft.slug).toBe('aktion');
    expect((await api('PATCH', `/api/admin/pages/${draft.id}`, { slug: 'aktion-x' }, autor.token)).statusCode).toBe(200);
    const after = await t.app.inject({ method: 'GET', url: '/page/aktion' });
    expect(after.statusCode).toBe(301);
    expect(after.json().redirect.to).toBe('https://shop.example.com/aktion');
  });

  it('Verweise zwischen Datensätzen können die Antwort nicht explodieren lassen', async () => {
    t = await createTestApp();
    await api('POST', '/api/admin/content-types', {
      key: 'person',
      name: 'Person',
      kind: 'record',
      fields: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'related', label: 'Verwandte', type: 'record', recordType: 'person', multiple: true },
      ],
    });
    const ids: number[] = [];
    for (let i = 0; i < 30; i++) ids.push(((await api('POST', '/api/admin/records', { type: 'person', data: { name: `P${i}` } })).json() as { id: number }).id);
    for (const id of ids) {
      expect((await api('PATCH', `/api/admin/records/${id}`, { data: { name: `P${id}`, related: ids } })).statusCode).toBe(200);
      expect((await api('POST', `/api/admin/records/${id}/publish`, {})).statusCode).toBe(200);
    }
    // Jeder Datensatz wird pro Antwort nur einmal gelesen (früher einmal je Verweis: 1200 Abfragen für 30 Datensätze)
    const reads = vi.spyOn(t.ctx.records, 'deliverable');
    const started = Date.now();
    const res = await t.app.inject({ method: 'GET', url: '/api/delivery/records/person?limit=200' });
    expect(reads.mock.calls.length).toBeLessThanOrEqual(30);
    reads.mockRestore();
    expect(res.statusCode).toBe(200);
    // 30 Datensätze × 30 Verweise × 30 × 30 wären ~800.000 Knoten und zig Megabyte – die Antwort bleibt klein und schnell
    expect(res.body.length).toBeLessThan(600_000);
    expect(Date.now() - started).toBeLessThan(2000);
    const body = res.json() as { total: number; items: { data: { related: { id: number; title: string }[] } }[] };
    expect(body.total).toBe(30);
    expect(body.items[0]!.data.related).toHaveLength(30);
    expect(body.items[0]!.data.related[0]!.title).toMatch(/^P/);

    // Sehr lange Verweislisten werden schon beim Speichern abgelehnt
    const many = Array.from({ length: 150 }, () => ids[0]);
    const tooMany = await api('PATCH', `/api/admin/records/${ids[0]}`, { data: { name: 'x', related: [...new Set(many), ...Array.from({ length: 120 }, (_, i) => 100000 + i)] } });
    expect(tooMany.statusCode).toBe(422);
    // Seitenweise Abruf
    const pageTwo = (await t.app.inject({ method: 'GET', url: '/api/delivery/records/person?limit=10&offset=25' })).json() as { items: unknown[]; total: number };
    expect(pageTwo.items).toHaveLength(5);
    expect(pageTwo.total).toBe(30);
  });

  it('nach einer Typänderung liefert die Auslieferung keine Werte der falschen Art aus', async () => {
    t = await createTestApp();
    const type = { key: 'notiz', name: 'Notiz', fields: [{ key: 'a', label: 'A', type: 'textarea' }, { key: 'b', label: 'B', type: 'richtext' }] };
    await api('POST', '/api/admin/content-types', type);
    const p = await page('Seite');
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hallo' }] }] };
    const el = await api('POST', `/api/admin/pages/${p.id}/elements`, { type: 'notiz', data: { a: '<img src=x onerror=alert(1)>', b: doc } });
    expect(el.statusCode, el.body).toBe(200);
    await api('POST', `/api/admin/pages/${p.id}/publish`, {});
    // Felder tauschen ihre Art: a wird Richtext, b wird Text
    const changed = await api('PUT', '/api/admin/content-types/notiz', { name: 'Notiz', fields: [{ key: 'a', label: 'A', type: 'richtext' }, { key: 'b', label: 'B', type: 'text' }] });
    expect(changed.statusCode, changed.body).toBe(200);
    const data = ((await t.app.inject({ method: 'GET', url: '/page/seite' })).json() as { page: { elements: { data: Record<string, unknown> }[] } }).page.elements[0]!.data;
    expect(data.a).toBeNull(); // kein roher String, wo das Frontend Richtext erwartet
    expect(data.b).toBeNull(); // kein Objekt, wo das Frontend Text erwartet
  });

  it('Import: kaputte Bäume ändern nichts, zu lange Werte werden verworfen', async () => {
    t = await createTestApp();
    await page('Bestehend');
    const base = { format: 'elysium-export', version: 1, exportedAt: new Date().toISOString(), contentTypes: [], media: [], redirects: [] };
    const pg = (id: number, parentId: number | null, extra: object = {}) => ({ id, parentId, sorting: 0, title: `S${id}`, slug: `s${id}`, kind: 'page', status: 'draft', hiddenInNav: false, isHome: false, meta: {}, ...extra });
    // Zyklus: 1 → 2 → 1 – im Modus „ersetzen“ würde sonst alles gelöscht und nichts importiert
    const cyc = await importBundle({ ...base, pages: [pg(1, 2), pg(2, 1)] }, 'replace');
    expect(cyc.statusCode, cyc.body).toBe(400);
    expect(((await api('GET', '/api/admin/pages')).json() as { title: string }[]).map((x) => x.title)).toEqual(['Bestehend']);

    await api('POST', '/api/admin/content-types', { key: 'kurz', name: 'Kurz', fields: [{ key: 't', label: 'T', type: 'text', maxLength: 50 }, { key: 'n', label: 'N', type: 'number', max: 10 }] });
    const ok = await importBundle({ ...base, pages: [pg(1, null, { elements: [{ id: 1, type: 'kurz', sorting: 0, data: { t: 'x'.repeat(5000), n: 1e300 } }] })] });
    expect(ok.statusCode, ok.body).toBe(200);
    const imported = ((await api('GET', '/api/admin/pages')).json() as { id: number; title: string }[]).find((x) => x.title === 'S1')!;
    const detail = (await api('GET', `/api/admin/pages/${imported.id}`)).json() as { elements: { data: { t: string; n: number | null } }[] };
    expect(detail.elements[0]!.data.t).toBe('');
    expect(detail.elements[0]!.data.n).toBeNull();
  });
});
