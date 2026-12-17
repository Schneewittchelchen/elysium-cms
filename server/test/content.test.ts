import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN, createTestApp, type TestApp } from './helpers';
import { defineExtension } from '../src/extensions/sdk';
import { SESSION_COOKIE } from '../src/auth/session';

let t: TestApp;
afterEach(async () => t?.close());

const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  t.req({ method, url, payload: payload as object, cookie: t.token });

async function page(title: string, parentId: number | null = null, extra: object = {}) {
  const res = await api('POST', '/api/admin/pages', { title, parentId, ...extra });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { id: number; slug: string; path: string };
}

const tree = async () =>
  ((await api('GET', '/api/admin/pages')).json() as { id: number; parentId: number | null; sorting: number; title: string; path: string }[]);

describe('Seitenbaum', () => {
  it('erzeugt Slugs inkl. Umlauten und verschachtelte Pfade', async () => {
    t = await createTestApp();
    const a = await page('Über uns');
    const b = await page('Größe & Maße', a.id);
    expect(a.path).toBe('/ueber-uns');
    expect(b.path).toBe('/ueber-uns/groesse-masse');
  });

  it('verschiebt Seiten und sortiert Geschwister neu', async () => {
    t = await createTestApp();
    const a = await page('A');
    const b = await page('B');
    const c = await page('C');
    await api('POST', `/api/admin/pages/${c.id}/move`, { parentId: null, index: 0 });
    expect((await tree()).filter((p) => p.parentId === null).sort((x, y) => x.sorting - y.sorting).map((p) => p.title)).toEqual(['C', 'A', 'B']);

    const moved = await api('POST', `/api/admin/pages/${a.id}/move`, { parentId: b.id, index: 0 });
    expect(moved.json().path).toBe('/b/a');
  });

  it('verhindert Zyklen', async () => {
    t = await createTestApp();
    const a = await page('A');
    const b = await page('B', a.id);
    const res = await api('POST', `/api/admin/pages/${a.id}/move`, { parentId: b.id, index: 0 });
    expect(res.statusCode).toBe(400);
  });

  it('verhindert doppelte und reservierte Pfade', async () => {
    t = await createTestApp();
    await page('Kontakt');
    const dup = await api('POST', '/api/admin/pages', { title: 'Kontakt 2', slug: 'kontakt' });
    expect(dup.statusCode).toBe(409);
    // Keine reservierten Slugs mehr nötig – Delivery liegt unter /page/*
    expect((await api('POST', '/api/admin/pages', { title: 'API', slug: 'api' })).statusCode).toBe(200);
    // Automatisch erzeugte Slugs weichen aus
    expect((await page('Kontakt')).slug).toBe('kontakt-2');
    expect((await page('Admin')).slug).toBe('admin');
  });

  it('macht den Slug beim Verschieben eindeutig statt zu scheitern', async () => {
    t = await createTestApp();
    const a = await page('A');
    await page('X', a.id);
    const x2 = await page('X');
    const res = await api('POST', `/api/admin/pages/${x2.id}/move`, { parentId: a.id, index: 0 });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ slug: 'x-2', path: '/a/x-2' });
    // Innerhalb desselben Bereichs umsortieren ändert den Slug nicht
    const again = await api('POST', `/api/admin/pages/${x2.id}/move`, { parentId: a.id, index: 1 });
    expect(again.json()).toMatchObject({ slug: 'x-2', path: '/a/x-2' });
    // Ohne Konflikt bleibt der Slug, nur der Pfad folgt dem neuen Ort
    const b = await page('B');
    const moved = await api('POST', `/api/admin/pages/${b.id}/move`, { parentId: a.id, index: 0 });
    expect(moved.json()).toMatchObject({ slug: 'b', path: '/a/b' });
  });

  it('löscht Unterseiten mit', async () => {
    t = await createTestApp();
    const a = await page('A');
    await page('B', a.id);
    const res = await api('DELETE', `/api/admin/pages/${a.id}`);
    expect(res.json().deleted).toBe(2);
    expect(await tree()).toHaveLength(0);
  });
});

describe('Inhaltstypen & Elemente', () => {
  it('validiert Felder und säubert Richtext', async () => {
    t = await createTestApp();
    const p = await page('Seite');
    const el = await api('POST', `/api/admin/pages/${p.id}/elements`, { type: 'text' });
    expect(el.statusCode).toBe(200);

    const invalid = await api('PATCH', `/api/admin/elements/${el.json().id}`, { data: { headline: 'x' } });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json().details.fields.body).toBe('Pflichtfeld');

    const res = await api('PATCH', `/api/admin/elements/${el.json().id}`, {
      data: {
        headline: 'Hallo',
        evil: '<script>',
        body: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'Klick', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
                { type: 'text', text: ' ok', marks: [{ type: 'link', attrs: { href: 'https://example.com', onclick: 'x' } }] },
              ],
            },
            { type: 'iframe', attrs: { src: 'https://evil' } },
          ],
        },
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json().data;
    expect(data.evil).toBeUndefined();
    expect(JSON.stringify(data.body)).not.toContain('javascript');
    expect(JSON.stringify(data.body)).not.toContain('iframe');
    expect(JSON.stringify(data.body)).not.toContain('onclick');
    const sneaky = await api('PATCH', `/api/admin/elements/${el.json().id}`, {
      data: { body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: '/\\evil.com' } }] }] }] } },
    });
    expect(JSON.stringify(sneaky.json().data.body)).not.toContain('evil');
    expect(data.body.content[0].content[1].marks[0].attrs.href).toBe('https://example.com');
  });

  it('legt eigene Inhaltstypen an und schützt benutzte Typen vor dem Löschen', async () => {
    t = await createTestApp();
    const created = await api('POST', '/api/admin/content-types', {
      key: 'team',
      name: 'Team',
      icon: 'Users',
      fields: [
        { key: 'title', label: 'Titel', type: 'text', required: true },
        {
          key: 'members',
          label: 'Personen',
          type: 'repeater',
          fields: [
            { key: 'name', label: 'Name', type: 'text', required: true },
            { key: 'level', label: 'Level', type: 'select', options: [{ value: 'a', label: 'A' }] },
          ],
        },
      ],
    });
    expect(created.statusCode, created.body).toBe(200);

    const p = await page('Seite');
    const el = await api('POST', `/api/admin/pages/${p.id}/elements`, {
      type: 'team',
      data: { title: 'Wir', members: [{ name: 'Ada', level: 'a' }] },
    });
    expect(el.statusCode, el.body).toBe(200);
    expect(el.json().data.members[0]._uid).toBeTruthy();

    const badSelect = await api('PATCH', `/api/admin/elements/${el.json().id}`, {
      data: { title: 'Wir', members: [{ name: 'Ada', level: 'zzz' }] },
    });
    expect(badSelect.json().details.fields['members.0.level']).toBe('Ungültige Auswahl');

    expect((await api('DELETE', '/api/admin/content-types/team')).statusCode).toBe(409);
  });

  it('lehnt ungültige Felddefinitionen ab', async () => {
    t = await createTestApp();
    const res = await api('POST', '/api/admin/content-types', {
      key: 'kaputt',
      name: 'Kaputt',
      fields: [
        { key: 'a', label: 'A', type: 'text' },
        { key: 'a', label: 'A2', type: 'select' },
      ],
    });
    expect(res.statusCode).toBe(422);
  });
});

describe('Delivery-API', () => {
  it('liefert /page/produkte direkt als JSON', async () => {
    t = await createTestApp({ demo: true });
    const res = await t.req({ method: 'GET', url: '/page/produkte' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    const body = res.json();
    expect(body.page).toMatchObject({ title: 'Produkte', path: '/produkte' });
    expect(body.page.breadcrumbs.map((b: { path: string }) => b.path)).toEqual(['/']);
    expect(body.page.children.map((c: { path: string }) => c.path)).toEqual(['/produkte/produkt-alpha', '/produkte/produkt-beta']);
    expect(body.page.elements[0].type).toBe('text');
    expect(body.navigation.map((n: { title: string }) => n.title)).toEqual(['Produkte', 'Über uns']);
  });

  it('liefert die Startseite unter /page mit aufgelösten Links', async () => {
    t = await createTestApp({ demo: true });
    const body = (await t.req({ method: 'GET', url: '/page' })).json();
    expect(body.page.title).toBe('Startseite');
    expect(body.page.elements[0].data.ctaLink).toMatchObject({ type: 'page', path: '/produkte' });
    // Trailing Slash & Großschreibung sind egal
    expect((await t.req({ method: 'GET', url: '/page/Produkte/' })).statusCode).toBe(200);
  });

  it('versteckt Entwürfe – außer mit Preview-Token', async () => {
    t = await createTestApp({ demo: true });
    expect((await t.req({ method: 'GET', url: '/page/kontakt' })).statusCode).toBe(404);
    expect((await t.req({ method: 'GET', url: '/page/kontakt?preview=1' })).statusCode).toBe(403);

    const tok = (await api('POST', '/api/admin/tokens', { name: 'Preview', scope: 'preview', currentPassword: 'sehr-geheim-123' })).json().token as string;
    const res = await t.req({ method: 'GET', url: '/page/kontakt?preview=1', headers: { authorization: `Bearer ${tok}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json().page.status).toBe('draft');

    expect((await t.req({ method: 'GET', url: '/page', headers: { authorization: 'Bearer mdt_falsch' } })).statusCode).toBe(401);
    expect((await t.req({ method: 'GET', url: '/' })).statusCode).toBe(302);
  });

  it('verlangt einen Token, wenn die Auslieferung nicht öffentlich ist', async () => {
    t = await createTestApp({ demo: true });
    const settings = (await api('GET', '/api/admin/settings')).json();
    await api('PUT', '/api/admin/settings', { ...settings, deliveryPublic: false });
    expect((await t.req({ method: 'GET', url: '/page/produkte' })).statusCode).toBe(401);
    const tok = (await api('POST', '/api/admin/tokens', { name: 'Frontend', scope: 'delivery', currentPassword: 'sehr-geheim-123' })).json().token as string;
    expect((await t.req({ method: 'GET', url: '/page/produkte', headers: { authorization: `Bearer ${tok}` } })).statusCode).toBe(200);
  });

  it('gibt für unbekannte API-Routen kein Seiten-JSON zurück', async () => {
    t = await createTestApp({ demo: true });
    expect((await t.req({ method: 'GET', url: '/api/gibtsnicht' })).statusCode).toBe(404);
  });

  it('markiert Token-Antworten als privat (kein CDN-Caching)', async () => {
    t = await createTestApp({ demo: true });
    const pub = await t.req({ method: 'GET', url: '/page/produkte' });
    expect(pub.headers['cache-control']).toContain('public');
    const tok = (await api('POST', '/api/admin/tokens', { name: 'Frontend', scope: 'delivery', currentPassword: 'sehr-geheim-123' })).json().token as string;
    const priv = await t.req({ method: 'GET', url: '/page/produkte', headers: { authorization: `Bearer ${tok}` } });
    expect(priv.headers['cache-control']).toBe('private, no-store');
    expect(String(priv.headers.vary)).toContain('Authorization');
  });

  it('setzt CORS für die Delivery, aber nicht für das Admin-API', async () => {
    t = await createTestApp({ demo: true });
    const pub = await t.req({ method: 'GET', url: '/page/produkte', headers: { origin: 'https://frontend.example' } });
    expect(pub.headers['access-control-allow-origin']).toBe('*');
    const adm = await t.req({ method: 'GET', url: '/api/admin/pages', cookie: t.token, headers: { origin: 'https://frontend.example' } });
    expect(adm.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('Extensions', () => {
  const sample = defineExtension({
    name: 'sample',
    version: '1.0.0',
    settings: [{ key: 'suffix', label: 'Suffix', type: 'text' }],
    setup(ctx) {
      ctx.registerContentType({ key: 'banner', name: 'Banner', fields: [{ key: 'text', label: 'Text', type: 'text' }] });
      ctx.transform('delivery:page', (page) => ({ ...page, title: `${page.title}${ctx.settings<{ suffix?: string }>().suffix ?? ''}` }));
      const perm = ctx.registerPermission('ping', 'Ping');
      ctx.routes((app, { guard }) => {
        app.get('/ping', { preHandler: guard(perm) }, async () => ({ pong: true }));
      });
    },
  });

  it('wirken erst, wenn sie aktiviert sind', async () => {
    t = await createTestApp({ demo: true, extensions: [sample] });
    expect((await t.req({ method: 'GET', url: '/api/ext/sample/ping', cookie: t.token })).statusCode).toBe(404);
    expect(((await api('GET', '/api/admin/content-types')).json() as { key: string }[]).some((x) => x.key === 'banner')).toBe(false);

    await api('POST', '/api/admin/extensions/sample/enable');
    await api('PUT', '/api/admin/extensions/sample/settings', { suffix: ' ✓' });

    expect((await t.req({ method: 'GET', url: '/api/ext/sample/ping', cookie: t.token })).json()).toEqual({ pong: true });
    expect((await t.req({ method: 'GET', url: '/api/ext/sample/ping' })).statusCode).toBe(401);
    expect(((await api('GET', '/api/admin/content-types')).json() as { key: string }[]).some((x) => x.key === 'banner')).toBe(true);
    expect((await t.req({ method: 'GET', url: '/page/produkte' })).json().page.title).toBe('Produkte ✓');
  });

  it('lädt die mitgelieferten Extensions aus dem Ordner', async () => {
    t = await createTestApp({ demo: true, realExtensions: true });
    const list = (await api('GET', '/api/admin/extensions')).json() as { name: string; error: string | null }[];
    // (im Ordner dürfen weitere, selbst angelegte Extensions liegen)
    expect(list.map((e) => e.name)).toEqual(expect.arrayContaining(['reading-time', 'webhooks']));
    expect(list.filter((e) => ['reading-time', 'webhooks'].includes(e.name)).every((e) => e.error === null)).toBe(true);
    await api('POST', '/api/admin/extensions/reading-time/enable');
    expect((await t.req({ method: 'GET', url: '/page/produkte' })).json().page.readingTime.minutes).toBeGreaterThan(0);
  });
});

describe('Medien', () => {
  it('akzeptiert nur echte Bilder/Dokumente (Magic Bytes)', async () => {
    t = await createTestApp();
    const boundary = '----elysium';
    const upload = (name: string, content: Buffer) =>
      t.req({
        method: 'POST',
        url: '/api/admin/media',
        cookie: t.token,
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: image/png\r\n\r\n`),
          content,
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]),
      });

    const fake = await upload('evil.png', Buffer.from('<svg onload="alert(1)"></svg>'));
    expect(fake.statusCode).toBe(400);

    // 1×1 PNG
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const ok = await upload('pixel.png', png);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ mime: 'image/png', width: 1, height: 1 });
    const file = await t.req({ method: 'GET', url: ok.json().url });
    expect(file.statusCode).toBe(200);
    expect(file.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('Einstellungen', () => {
  it('speichert mehrere Frontends, verrät ihre Adressen aber nicht in der öffentlichen Delivery', async () => {
    t = await createTestApp({ demo: true });
    const settings = (await api('GET', '/api/admin/settings')).json();
    const res = await api('PUT', '/api/admin/settings', {
      ...settings,
      frontends: [
        { name: 'Live', url: 'https://www.example.com/' },
        { name: 'Staging', url: 'https://staging.example.com' },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().frontends[0].url).toBe('https://www.example.com');
    const page = await t.req({ method: 'GET', url: '/page/produkte' });
    const body = page.json();
    // Eine Staging-Adresse gehört nicht in jede öffentliche Antwort – das Admin bekommt sie über /api/admin/site
    // Das Feld bleibt (für Frontends, die es lesen) – immer leer und als veraltet markiert
    expect(body.site.frontends).toEqual([]);
    expect(page.body).not.toContain('staging.example.com');
    expect(body.site).toMatchObject({ name: expect.any(String), defaultLanguage: expect.any(String) });
    expect((await api('GET', '/api/admin/site')).json().frontends.map((f: { name: string }) => f.name)).toEqual(['Live', 'Staging']);
    const bad = await api('PUT', '/api/admin/settings', { ...settings, frontends: [{ name: 'X', url: 'javascript:alert(1)' }] });
    expect(bad.statusCode).toBe(422);
  });
});

describe('Element-Einstellungen', () => {
  async function setup() {
    t = await createTestApp({ demo: true });
    const settings = (await api('GET', '/api/admin/settings')).json();
    await api('PUT', '/api/admin/settings', {
      ...settings,
      frontends: [
        { name: 'Live', url: 'https://www.example.com' },
        { name: 'Staging', url: 'https://staging.example.com' },
      ],
    });
    const pages = (await api('GET', '/api/admin/pages')).json() as { id: number; title: string }[];
    const produkte = pages.find((p) => p.title === 'Produkte')!;
    const el = (await api('POST', `/api/admin/pages/${produkte.id}/elements`, { type: 'text', data: { headline: 'Neu', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] } } })).json();
    // Live liefert die veröffentlichte Version → vor jedem Abruf den Arbeitsstand veröffentlichen
    const ids = async (url: string, headers: Record<string, string> = {}) => {
      expect((await api('POST', `/api/admin/pages/${produkte.id}/publish`, {})).statusCode).toBe(200);
      return (await t.req({ method: 'GET', url, headers })).json().page.elements as { id: number; anchor?: string }[];
    };
    return { el, ids };
  }

  it('blendet Elemente außerhalb des Zeitfensters aus – außer in der Vorschau', async () => {
    const { el, ids } = await setup();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const res = await api('PATCH', `/api/admin/elements/${el.id}`, { settings: { visibleFrom: future } });
    expect(res.statusCode, res.body).toBe(200);
    expect((await ids('/page/produkte')).some((e) => e.id === el.id)).toBe(false);
    expect((await ids('/page/produkte?preview=1', { cookie: `${SESSION_COOKIE}=${t.token}` })).some((e) => e.id === el.id)).toBe(true);

    const past = new Date(Date.now() - 1000).toISOString();
    await api('PATCH', `/api/admin/elements/${el.id}`, { settings: { visibleUntil: past } });
    expect((await ids('/page/produkte')).some((e) => e.id === el.id)).toBe(false);

    const bad = await api('PATCH', `/api/admin/elements/${el.id}`, { settings: { visibleFrom: future, visibleUntil: past } });
    expect(bad.statusCode).toBe(422);
  });

  it('liefert umgebungsbeschränkte Elemente nur an die passende Umgebung', async () => {
    const { el, ids } = await setup();
    await api('PATCH', `/api/admin/elements/${el.id}`, { settings: { environments: ['Staging'], anchor: 'neuigkeiten' } });
    expect((await ids('/page/produkte')).some((e) => e.id === el.id)).toBe(false);
    expect((await ids('/page/produkte?env=Live')).some((e) => e.id === el.id)).toBe(false);
    const staging = await ids('/page/produkte?env=staging');
    expect(staging.find((e) => e.id === el.id)?.anchor).toBe('neuigkeiten');
    expect((await ids('/page/produkte', { 'x-elysium-env': 'Staging' })).some((e) => e.id === el.id)).toBe(true);
    expect((await api('PATCH', `/api/admin/elements/${el.id}`, { settings: { environments: ['Mars'] } })).statusCode).toBe(400);
  });

  it('merkt, wenn das Original nach dem Übersetzen geändert wurde', async () => {
    const { el } = await setup();
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    await api('PUT', '/api/admin/settings', { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] });
    const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] };
    const outdated = async () => ((await api('GET', `/api/admin/pages/${el.pageId}/translations/en`)).json() as { outdated: number[] }).outdated;
    expect((await api('PUT', `/api/admin/elements/${el.id}/translations/en`, { data: { headline: 'New', body } })).statusCode).toBe(200);
    expect(await outdated()).toEqual([]);
    // Nur eine Einstellung geändert: der Text ist derselbe, die Übersetzung bleibt aktuell
    await api('PATCH', `/api/admin/elements/${el.id}`, { settings: { anchor: 'neu' } });
    expect(await outdated()).toEqual([]);
    // Der deutsche Text ändert sich → die englische Fassung ist veraltet, die Seite zählt mit
    await api('PATCH', `/api/admin/elements/${el.id}`, { data: { headline: 'Ganz neu', body } });
    expect(await outdated()).toEqual([el.id]);
    await api('PUT', `/api/admin/pages/${el.pageId}/translations/en`, { title: 'Products', slug: 'products', status: 'draft', meta: {} });
    const detail = (await api('GET', `/api/admin/pages/${el.pageId}`)).json() as { translations: { lang: string; outdated: number }[] };
    expect(detail.translations.find((t) => t.lang === 'en')?.outdated).toBe(1);
    // Übersetzung noch einmal gespeichert (angepasst oder für gut befunden) → wieder aktuell
    await api('PUT', `/api/admin/elements/${el.id}/translations/en`, { data: { headline: 'Brand new', body } });
    expect(await outdated()).toEqual([]);
  });

  it('veröffentlicht auf einmal alle Seiten mit offenen Änderungen', async () => {
    const { el } = await setup();
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    await api('PUT', '/api/admin/settings', { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] });
    await api('PUT', `/api/admin/pages/${el.pageId}/translations/en`, { title: 'Products', slug: 'products', status: 'draft', meta: {} });
    // Geplante Seite: bleibt außen vor
    const later = new Date(Date.now() + 86_400_000).toISOString();
    const planned = (await api('POST', '/api/admin/pages', { title: 'Später', slug: 'spaeter', parentId: null })).json() as { id: number };
    await api('PATCH', `/api/admin/pages/${planned.id}`, { publishAt: later });

    const preview = (await api('GET', '/api/admin/pages/publish-all')).json() as { pages: { id: number }[]; translations: number };
    expect(preview.pages.some((p) => p.id === el.pageId)).toBe(true);
    expect(preview.pages.some((p) => p.id === planned.id)).toBe(false);
    expect(preview.translations).toBe(1);

    const res = (await api('POST', '/api/admin/pages/publish-all', {})).json() as { published: number; translations: number; failed: unknown[] };
    expect(res.published).toBe(preview.pages.length);
    expect(res).toMatchObject({ translations: 0, failed: [] });
    // Danach ist nichts mehr offen – außer der Übersetzung, die nur auf Wunsch mitgeht
    expect((await api('GET', '/api/admin/pages/publish-all')).json()).toEqual({ pages: [], translations: 1 });
    expect(((await api('POST', '/api/admin/pages/publish-all', { translations: true })).json() as { translations: number }).translations).toBe(1);
    expect((await api('GET', '/api/admin/pages/publish-all')).json()).toEqual({ pages: [], translations: 0 });
  });

  it('liefert auf Sprachen beschränkte Elemente nur in diesen Sprachen', async () => {
    const { el, ids } = await setup();
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] })).statusCode).toBe(200);
    // Ohne Angabe: in allen Sprachen (die englische Fassung fällt auf das Original zurück)
    expect((await ids('/page/en/produkte')).some((e) => e.id === el.id)).toBe(true);
    // Nur Deutsch → auf Englisch fehlt genau dieses Element
    expect((await api('PATCH', `/api/admin/elements/${el.id}`, { settings: { languages: ['de'] } })).statusCode).toBe(200);
    expect((await ids('/page/produkte')).some((e) => e.id === el.id)).toBe(true);
    const english = await ids('/page/en/produkte');
    expect(english.length).toBeGreaterThan(0);
    expect(english.some((e) => e.id === el.id)).toBe(false);
    // Nur Englisch → umgekehrt
    await api('PATCH', `/api/admin/elements/${el.id}`, { settings: { languages: ['en'] } });
    expect((await ids('/page/produkte')).some((e) => e.id === el.id)).toBe(false);
    expect((await ids('/page/en/produkte')).some((e) => e.id === el.id)).toBe(true);
    expect((await api('PATCH', `/api/admin/elements/${el.id}`, { settings: { languages: ['xx'] } })).statusCode).toBe(400);
  });
});

describe('Seiten nur in bestimmten Umgebungen', () => {
  async function setup() {
    t = await createTestApp({ demo: true });
    const settings = (await api('GET', '/api/admin/settings')).json();
    await api('PUT', '/api/admin/settings', {
      ...settings,
      frontends: [
        { name: 'Live', url: 'https://www.example.com' },
        { name: 'Staging', url: 'https://staging.example.com' },
      ],
    });
    const pages = (await api('GET', '/api/admin/pages')).json() as { id: number; title: string; path: string }[];
    return { produkte: pages.find((p) => p.title === 'Produkte')!, alpha: pages.find((p) => p.title === 'Produkt Alpha')! };
  }
  const get = (url: string, headers: Record<string, string> = {}) => t.req({ method: 'GET', url, headers });

  it('liefert die Seite samt Unterseiten nur an die passende Umgebung', async () => {
    const { produkte, alpha } = await setup();
    const res = await api('PATCH', `/api/admin/pages/${produkte.id}`, { environments: ['Staging'] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().environments).toEqual(['Staging']);

    // Ohne passende Umgebung: nicht abrufbar – auch die Unterseiten nicht
    expect((await get('/page/produkte')).statusCode).toBe(404);
    expect((await get('/page/produkte?env=Live')).statusCode).toBe(404);
    expect((await get(`/page${alpha.path}`)).statusCode).toBe(404);
    expect((await get(`/api/delivery/pages/${produkte.id}`)).statusCode).toBe(404);
    // Mit passender Umgebung (Parameter oder Header, Groß-/Kleinschreibung egal)
    expect((await get('/page/produkte?env=staging')).statusCode).toBe(200);
    expect((await get('/page/produkte', { 'x-elysium-env': 'Staging' })).statusCode).toBe(200);
    expect((await get(`/page${alpha.path}?env=Staging`)).statusCode).toBe(200);

    // Navigation, Routen und Sitemap folgen derselben Regel
    const titles = (items: { title: string; children?: unknown[] }[]): string[] => items.flatMap((i) => [i.title, ...titles((i.children ?? []) as never)]);
    expect(titles((await get('/api/delivery/navigation')).json())).not.toContain('Produkte');
    expect(titles((await get('/api/delivery/navigation?env=Staging')).json())).toContain('Produkte');
    const paths = async (url: string) => ((await get(url)).json() as { path: string }[]).map((r) => r.path);
    expect(await paths('/api/delivery/routes')).not.toContain('/produkte');
    expect(await paths('/api/delivery/routes?env=Staging')).toContain('/produkte');
    expect((await get('/sitemap.xml')).body).not.toContain('/produkte');
    const token = (await api('POST', '/api/admin/tokens', { name: 'Staging', scope: 'delivery', currentPassword: ADMIN.password })).json() as { token: string };
    expect((await get('/sitemap.xml?frontend=Staging', { authorization: `Bearer ${token.token}` })).body).toContain('https://staging.example.com/produkte');

    // Wieder überall
    await api('PATCH', `/api/admin/pages/${produkte.id}`, { environments: [] });
    expect((await get('/page/produkte')).statusCode).toBe(200);
  });

  it('nennt die Adresse einer anderen Website in Sitemap und robots.txt nur mit Token oder Anmeldung', async () => {
    await setup();
    const robots = await get('/robots.txt?frontend=Staging');
    // Ohne Token: die Standard-Website – die Staging-Adresse bleibt geheim
    expect(robots.body).toContain('https://www.example.com/sitemap.xml');
    expect(robots.body).not.toContain('staging.example.com');
    expect((await get('/sitemap.xml?frontend=Staging')).body).not.toContain('staging.example.com');
    expect((await get('/sitemap.xml?frontend=staging')).body).toContain('https://www.example.com/');
    // Die Standard-Website darf jeder ausdrücklich wählen
    expect((await get('/robots.txt?frontend=Live')).body).toContain('https://www.example.com/sitemap.xml');
    expect((await get('/sitemap.xml?frontend=Live')).body).toContain('https://www.example.com/');
    // Ein falscher Token ändert nichts (robots.txt bleibt öffentlich), die Sitemap lehnt ihn ab wie die übrige Auslieferung
    expect((await get('/robots.txt?frontend=Staging', { authorization: 'Bearer falsch' })).body).not.toContain('staging.example.com');
    expect((await get('/sitemap.xml?frontend=Staging', { authorization: 'Bearer falsch' })).statusCode).toBe(401);

    for (const scope of ['delivery', 'preview']) {
      const created = (await api('POST', '/api/admin/tokens', { name: scope, scope, currentPassword: ADMIN.password })).json() as { token: string };
      const bearer = { authorization: `Bearer ${created.token}` };
      const withToken = await get('/robots.txt?frontend=Staging', bearer);
      expect(withToken.body).toContain('https://staging.example.com/sitemap.xml');
      // Diese Antwort darf kein geteilter Cache festhalten – sonst bekäme sie jeder unter derselben Adresse
      expect(withToken.headers['cache-control']).toContain('no-store');
      expect((await get('/sitemap.xml?frontend=Staging', bearer)).body).toContain('https://staging.example.com/');
    }
    // Angemeldet (das Backend kennt die Adressen ohnehin)
    expect((await t.req({ method: 'GET', url: '/robots.txt?frontend=Staging', cookie: t.token })).body).toContain('https://staging.example.com/sitemap.xml');
  });

  it('prüft Umgebungsnamen und verlangt das Veröffentlichungsrecht', async () => {
    const { produkte } = await setup();
    expect((await api('PATCH', `/api/admin/pages/${produkte.id}`, { environments: ['Mars'] })).statusCode).toBe(400);

    const role = (await api('POST', '/api/admin/roles', { name: 'Nur Bearbeiten', permissions: ['pages.view', 'pages.edit'] })).json();
    await api('POST', '/api/admin/users', { name: 'E', email: 'e@example.com', password: 'auch-geheim-456', roleIds: [role.id] });
    const editor = await t.login('e@example.com', 'auch-geheim-456');
    const res = await t.req({ method: 'PATCH', url: `/api/admin/pages/${produkte.id}`, cookie: editor, payload: { environments: ['Staging'] } });
    expect(res.statusCode, res.body).toBe(403);
    // Unverändert mitgeschickt (normales Speichern der Eigenschaften) ist erlaubt
    const same = await t.req({ method: 'PATCH', url: `/api/admin/pages/${produkte.id}`, cookie: editor, payload: { title: 'Produkte', environments: [] } });
    expect(same.statusCode, same.body).toBe(200);
  });

  it('übernimmt die Umgebungen beim Duplizieren und im Export/Import', async () => {
    const { produkte } = await setup();
    await api('PATCH', `/api/admin/pages/${produkte.id}`, { environments: ['Staging'] });
    const copy = (await api('POST', `/api/admin/pages/${produkte.id}/duplicate`)).json();
    expect(copy.environments).toEqual(['Staging']);
    const bundle = (await api('GET', '/api/admin/export')).json() as { pages: { title: string; environments?: string[] }[] };
    expect(bundle.pages.find((p) => p.title === 'Produkte')?.environments).toEqual(['Staging']);
  });
});
