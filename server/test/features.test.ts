import { afterEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { createTestApp, type TestApp } from './helpers';

let t: TestApp;
afterEach(async () => t?.close());

const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = t.token) =>
  t.req({ method, url, payload: payload as object, cookie });

const pageByTitle = async (title: string) =>
  ((await api('GET', '/api/admin/pages')).json() as { id: number; title: string; path: string }[]).find((p) => p.title === title)!;

async function enableEnglish(fallback = true) {
  const s = (await api('GET', '/api/admin/settings')).json();
  const res = await api('PUT', '/api/admin/settings', { ...s, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }], languageFallback: fallback });
  expect(res.statusCode, res.body).toBe(200);
}

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

describe('Verschachtelte Elemente', () => {
  it('validiert und liefert Elemente in Elementen aus', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByTitle('Produkte');
    const ok = await api('POST', `/api/admin/pages/${produkte.id}/elements`, {
      type: 'columns',
      data: {
        left: [{ type: 'text', data: { headline: 'Links', body: doc('A') } }],
        right: [{ type: 'columns', data: { left: [{ type: 'text', data: { headline: 'Tief', body: doc('B') } }] } }],
      },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    await api('POST', `/api/admin/pages/${produkte.id}/publish`, {});
    const json = (await t.req({ method: 'GET', url: '/page/produkte' })).json();
    const cols = json.page.elements.find((e: { type: string }) => e.type === 'columns');
    expect(cols.data.left[0]).toMatchObject({ type: 'text', data: { headline: 'Links' } });
    expect(cols.data.right[0].data.left[0].data.headline).toBe('Tief');

    const bad = await api('POST', `/api/admin/pages/${produkte.id}/elements`, { type: 'columns', data: { left: [{ type: 'gibtsnicht', data: {} }] } });
    expect(bad.statusCode).toBe(422);
  });
});

describe('Mehrsprachigkeit', () => {
  it('liefert Übersetzungen unter /page/en/… und fällt sonst auf Deutsch zurück', async () => {
    t = await createTestApp({ demo: true });
    await enableEnglish();
    const produkte = await pageByTitle('Produkte');

    // Ohne Übersetzung: Fallback auf Deutsch, aber unter englischem Pfad-Präfix
    const fb = await t.req({ method: 'GET', url: '/page/en/produkte' });
    expect(fb.statusCode).toBe(200);
    expect(fb.json().page).toMatchObject({ lang: 'en', title: 'Produkte' });

    const tr = await api('PUT', `/api/admin/pages/${produkte.id}/translations/en`, { title: 'Products', slug: 'products', status: 'published' });
    expect(tr.statusCode, tr.body).toBe(200);
    const el = (await api('GET', `/api/admin/pages/${produkte.id}`)).json().elements[0];
    expect((await api('PUT', `/api/admin/elements/${el.id}/translations/en`, { data: { headline: 'Our products', body: doc('Everything we offer.') } })).statusCode).toBe(200);
    await api('POST', `/api/admin/pages/${produkte.id}/publish`, {});

    const en = (await t.req({ method: 'GET', url: '/page/en/products' })).json();
    expect(en.page).toMatchObject({ title: 'Products', path: '/en/products', lang: 'en' });
    expect(en.page.elements[0].data.headline).toBe('Our products');
    expect(en.page.alternates.map((a: { path: string }) => a.path)).toEqual(['/produkte', '/en/products']);
    expect(en.navigation.find((n: { id: number }) => n.id === produkte.id).title).toBe('Products');
    // Deutsch bleibt unverändert
    expect((await t.req({ method: 'GET', url: '/page/produkte' })).json().page.elements[0].data.headline).toBe('Unsere Produkte');
  });

  it('versteckt unübersetzte Seiten ohne Fallback', async () => {
    t = await createTestApp({ demo: true });
    await enableEnglish(false);
    expect((await t.req({ method: 'GET', url: '/page/en/produkte' })).statusCode).toBe(404);
  });
});

describe('Seiten planen', () => {
  it('zeigt Seiten erst ab dem geplanten Zeitpunkt', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByTitle('Produkte');
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect((await api('PATCH', `/api/admin/pages/${produkte.id}`, { publishAt: future })).statusCode).toBe(200);
    expect((await t.req({ method: 'GET', url: '/page/produkte' })).statusCode).toBe(404);
    expect((await t.req({ method: 'GET', url: '/page/produkte?preview=1', cookie: undefined, headers: {} })).statusCode).toBe(403);
    await api('PATCH', `/api/admin/pages/${produkte.id}`, { publishAt: null, unpublishAt: new Date(Date.now() - 1000).toISOString() });
    expect((await t.req({ method: 'GET', url: '/page/produkte' })).statusCode).toBe(404);
  });
});

describe('Weiterleitungen', () => {
  it('legt beim Umbenennen und Verschieben automatisch 301er an', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByTitle('Produkte');
    await api('PATCH', `/api/admin/pages/${produkte.id}`, { slug: 'angebot' });
    const res = await t.req({ method: 'GET', url: '/page/produkte/produkt-alpha' });
    expect(res.statusCode).toBe(301);
    expect(res.headers.location).toBe('/page/angebot/produkt-alpha');

    // Erneut verschieben: alte URL zeigt weiter direkt aufs aktuelle Ziel (keine Ketten)
    const alpha = await pageByTitle('Produkt Alpha');
    await api('POST', `/api/admin/pages/${alpha.id}/move`, { parentId: null, index: 0 });
    expect((await t.req({ method: 'GET', url: '/page/produkte/produkt-alpha' })).headers.location).toBe('/page/produkt-alpha');

    const list = (await t.req({ method: 'GET', url: '/api/delivery/redirects' })).json() as { from: string; to: string }[];
    expect(list).toContainEqual({ from: '/produkte/produkt-alpha', to: '/produkt-alpha', status: 301 });

    const manual = await api('POST', '/api/admin/redirects', { fromPath: '/alt/kontakt', toUrl: 'https://example.com/kontakt', statusCode: 302 });
    expect(manual.statusCode, manual.body).toBe(200);
    const m = await t.req({ method: 'GET', url: '/page/alt/kontakt' });
    expect(m.statusCode).toBe(302);
    // Externe Ziele stehen im JSON, nicht im Location-Header (siehe security.test.ts)
    expect(m.json().redirect).toEqual({ from: '/alt/kontakt', to: 'https://example.com/kontakt', status: 302 });
  });
});

describe('Sitemap & robots.txt', () => {
  it('nutzt die Live-Domain, Sprachvarianten und lässt noIndex weg', async () => {
    t = await createTestApp({ demo: true });
    const s = (await api('GET', '/api/admin/settings')).json();
    await api('PUT', '/api/admin/settings', { ...s, frontends: [{ name: 'Live', url: 'https://www.example.com' }] });
    const impressum = await pageByTitle('Impressum');
    await api('PATCH', `/api/admin/pages/${impressum.id}`, { meta: { noIndex: true } });

    const xml = (await t.req({ method: 'GET', url: '/sitemap.xml' })).body;
    expect(xml).toContain('<loc>https://www.example.com/produkte</loc>');
    expect(xml).not.toContain('impressum');
    expect(xml).not.toContain('kontakt'); // Entwurf

    const robots = (await t.req({ method: 'GET', url: '/robots.txt' })).body;
    expect(robots).toContain('Sitemap: https://www.example.com/sitemap.xml');
  });

  it('zeigt ohne Live-Website nicht auf eine Website auf dem eigenen Rechner', async () => {
    // Der Installer trägt mit einem Starter „Dev http://localhost:3000“ ein – das gehört in keine Sitemap
    t = await createTestApp({ demo: true });
    const s = (await api('GET', '/api/admin/settings')).json();
    await api('PUT', '/api/admin/settings', { ...s, frontends: [{ name: 'Dev', url: 'http://localhost:3000' }, { name: 'Staging', url: 'https://staging.example.com' }] });
    expect((await t.req({ method: 'GET', url: '/sitemap.xml' })).body).toContain('<loc>https://staging.example.com/produkte</loc>');

    await api('PUT', '/api/admin/settings', { ...s, frontends: [{ name: 'Dev', url: 'http://localhost:3000' }] });
    const xml = (await t.req({ method: 'GET', url: '/sitemap.xml' })).body;
    expect(xml).not.toContain('localhost:3000');
    // Ausdrücklich gewählt, darf es die Website auf dem eigenen Rechner sein
    expect((await t.req({ method: 'GET', url: '/sitemap.xml?frontend=Dev' })).body).toContain('http://localhost:3000/produkte');
  });
});

describe('Bilder', () => {
  it('liefert Varianten in Wunschgröße und -format', async () => {
    t = await createTestApp();
    const png = await sharp({ create: { width: 400, height: 200, channels: 3, background: '#336699' } }).png().toBuffer();
    const boundary = '----elysium';
    const up = await t.req({
      method: 'POST',
      url: '/api/admin/media',
      cookie: t.token,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="bild.png"\r\nContent-Type: image/png\r\n\r\n`),
        png,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    const media = up.json();
    await api('PATCH', `/api/admin/media/${media.id}`, { focusX: 0.9, focusY: 0.5 });
    const v = await t.req({ method: 'GET', url: `${media.url}?w=100&h=100&format=webp` });
    expect(v.statusCode).toBe(200);
    expect(v.headers['content-type']).toContain('image/webp');
    const meta = await sharp(v.rawPayload).metadata();
    expect([meta.width, meta.height]).toEqual([100, 100]);
    expect((await t.req({ method: 'GET', url: '/uploads/../test.sqlite' })).statusCode).toBe(404);
  });
});

describe('Seitenrechte', () => {
  it('beschränkt Rollen auf Teilbäume', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByTitle('Produkte');
    const start = await pageByTitle('Startseite');
    const role = (await api('POST', '/api/admin/roles', { name: 'Produkt-Team', permissions: ['pages.view', 'pages.edit', 'pages.create', 'roles.manage'], pageMounts: [produkte.id] })).json();
    await api('POST', '/api/admin/users', { name: 'P', email: 'p@example.com', password: 'auch-geheim-456', roleIds: [role.id] });
    const p = await t.login('p@example.com', 'auch-geheim-456');

    const visible = ((await api('GET', '/api/admin/pages', undefined, p)).json() as { title: string }[]).map((x) => x.title).sort();
    expect(visible).toEqual(['Produkt Alpha', 'Produkt Beta', 'Produkte']);
    expect((await api('GET', `/api/admin/pages/${start.id}`, undefined, p)).statusCode).toBe(403);
    expect((await api('PATCH', `/api/admin/pages/${start.id}`, { title: 'X' }, p)).statusCode).toBe(403);
    expect((await api('POST', '/api/admin/pages', { title: 'Root', parentId: null }, p)).statusCode).toBe(403);
    expect((await api('POST', '/api/admin/pages', { title: 'Neu', parentId: produkte.id }, p)).statusCode).toBe(200);
    // Eingeschränkte Rollenverwalter können keine uneingeschränkte Rolle anlegen
    expect((await api('POST', '/api/admin/roles', { name: 'Alles', permissions: ['pages.view'] }, p)).statusCode).toBe(403);
  });
});

describe('Export & Import', () => {
  it('überträgt Inhalte inkl. Übersetzungen in eine andere Installation', async () => {
    t = await createTestApp({ demo: true });
    await enableEnglish();
    const produkte = await pageByTitle('Produkte');
    await api('PUT', `/api/admin/pages/${produkte.id}/translations/en`, { title: 'Products', slug: 'products', status: 'published' });
    const bundle = (await api('GET', '/api/admin/export')).json();
    expect(bundle.format).toBe('elysium-export');
    await t.close();

    t = await createTestApp({ demo: false });
    await enableEnglish();
    const boundary = '----elysium';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="mode"\r\n\r\nreplace\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="export.json"\r\nContent-Type: application/json\r\n\r\n`),
      Buffer.from(JSON.stringify(bundle)),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await t.req({ method: 'POST', url: '/api/admin/import', cookie: t.token, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().pages).toBe(bundle.pages.length);
    const home = (await t.req({ method: 'GET', url: '/page' })).json();
    expect(home.page.elements[0].data.ctaLink.path).toBe('/produkte'); // Link auf neue ID umgeschrieben
    expect((await t.req({ method: 'GET', url: '/page/en/products' })).json().page.title).toBe('Products');
  });
});

describe('Live-Vorschau', () => {
  it('rendert ungespeicherte Änderungen und liefert Bridge & Demo rahmbar aus', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByTitle('Produkte');
    const el = (await api('GET', `/api/admin/pages/${produkte.id}`)).json().elements[0];
    const res = await api('POST', `/api/admin/pages/${produkte.id}/preview`, { drafts: [{ id: el.id, data: { headline: 'Noch nicht gespeichert', body: doc('x') } }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().page.elements[0].data.headline).toBe('Noch nicht gespeichert');
    // gespeichert ist weiterhin der alte Stand
    expect((await t.req({ method: 'GET', url: '/page/produkte' })).json().page.elements[0].data.headline).toBe('Unsere Produkte');

    const bridge = await t.req({ method: 'GET', url: '/bridge.js' });
    expect(bridge.statusCode).toBe(200);
    expect(bridge.headers['content-security-policy']).toContain('frame-ancestors *');
    expect(bridge.headers['x-frame-options']).toBeUndefined();
    expect((await t.req({ method: 'GET', url: '/demo/produkte' })).body).toContain('/bridge.js');
    // Das Admin-API bleibt unrahmbar
    expect((await t.req({ method: 'GET', url: '/api/meta' })).headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });
});

describe('Arbeitskopie, Versionen & Konflikte', () => {
  const headline = async (preview = false) =>
    (await t.req({ method: 'GET', url: `/page/produkte${preview ? '?preview=1' : ''}`, cookie: t.token })).json().page.elements[0].data.headline;

  it('hält Änderungen an Live-Seiten zurück, bis veröffentlicht wird', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByTitle('Produkte');
    const el = (await api('GET', `/api/admin/pages/${produkte.id}`)).json().elements[0];
    expect((await api('GET', `/api/admin/pages/${produkte.id}/versions`)).json()).toHaveLength(1); // Ausgangsstand

    expect((await api('PATCH', `/api/admin/elements/${el.id}`, { data: { ...el.data, headline: 'Entwurf' } })).statusCode).toBe(200);
    expect(await headline()).toBe('Unsere Produkte'); // live unverändert
    expect(await headline(true)).toBe('Entwurf'); // Vorschau zeigt Arbeitsstand
    expect((await pageByTitle('Produkte') as unknown as { contentChanged: boolean }).contentChanged).toBe(true);

    const pub = await api('POST', `/api/admin/pages/${produkte.id}/publish`, { note: 'Neue Headline' });
    expect(pub.statusCode, pub.body).toBe(200);
    expect(pub.json().contentChanged).toBe(false);
    expect(await headline()).toBe('Entwurf');

    // Neues Element + gelöschtes Element erscheinen erst nach Veröffentlichung
    await api('DELETE', `/api/admin/elements/${el.id}`);
    expect((await t.req({ method: 'GET', url: '/page/produkte' })).json().page.elements).toHaveLength(1);
  });

  it('verwirft Änderungen und stellt alte Versionen wieder her (mit Sicherung)', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByTitle('Produkte');
    const el = (await api('GET', `/api/admin/pages/${produkte.id}`)).json().elements[0];

    await api('PATCH', `/api/admin/elements/${el.id}`, { data: { ...el.data, headline: 'V2' } });
    await api('POST', `/api/admin/pages/${produkte.id}/publish`, {});
    await api('DELETE', `/api/admin/elements/${el.id}`);

    // Verwerfen → Element ist mit derselben ID zurück
    const discard = await api('POST', `/api/admin/pages/${produkte.id}/discard`, {});
    expect(discard.statusCode, discard.body).toBe(200);
    const restoredEl = (await api('GET', `/api/admin/pages/${produkte.id}`)).json().elements[0];
    expect(restoredEl).toMatchObject({ id: el.id, data: { headline: 'V2' } });

    // Version 1 (Ausgangsstand) wiederherstellen → Arbeitskopie, live bleibt V2
    const versions = (await api('GET', `/api/admin/pages/${produkte.id}/versions`)).json() as { id: number; number: number; kind: string; live: boolean }[];
    const first = versions.find((v) => v.number === 1)!;
    expect(versions.find((v) => v.live)?.number).toBe(2);
    expect((await api('POST', `/api/admin/versions/${first.id}/restore`, {})).statusCode).toBe(200);
    expect(await headline(true)).toBe('Unsere Produkte');
    expect(await headline()).toBe('V2');
    const after = (await api('GET', `/api/admin/pages/${produkte.id}/versions`)).json() as { kind: string }[];
    // Genau eine Sicherung: vom Verwerfen (gelöschtes Element). Beim Wiederherstellen war der Arbeitsstand = live → keine weitere
    expect(after.filter((v) => v.kind === 'backup')).toHaveLength(1);

    // Ohne Recht zum Veröffentlichen kein Publish
    expect((await api('POST', `/api/admin/pages/${produkte.id}/publish`, {}, '')).statusCode).toBe(401);
  });

  it('meldet keinen Konflikt, nachdem man das Element selbst verschoben hat', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByTitle('Produkte');
    const second = (await api('POST', `/api/admin/pages/${produkte.id}/elements`, { type: 'text', data: { headline: 'Zwei', body: doc('x') } })).json();
    const el = (await api('GET', `/api/admin/pages/${produkte.id}`)).json().elements[0];
    expect((await api('POST', `/api/admin/elements/${el.id}/move`, { index: 1 })).statusCode).toBe(200);
    // Admin kennt nur den Stand von vor dem Verschieben
    const res = await api('PATCH', `/api/admin/elements/${el.id}`, { data: { ...el.data, headline: 'Nach dem Verschieben' }, baseUpdatedAt: el.updatedAt });
    expect(res.statusCode, res.body).toBe(200);
    void second;
  });

  it('sagt bei eigenem Speichern in einem anderen Tab nicht „von <eigener Name>“', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByTitle('Produkte');
    const el = (await api('GET', `/api/admin/pages/${produkte.id}`)).json().elements[0];
    await api('PATCH', `/api/admin/elements/${el.id}`, { data: { ...el.data, headline: 'Tab 1' }, baseUpdatedAt: el.updatedAt });
    const res = await api('PATCH', `/api/admin/elements/${el.id}`, { data: { ...el.data, headline: 'Tab 2' }, baseUpdatedAt: el.updatedAt });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain('anderen Tab');
    expect(res.json().details.self).toBe(true);
  });

  it('erkennt gleichzeitiges Bearbeiten', async () => {
    t = await createTestApp({ demo: true });
    const produkte = await pageByTitle('Produkte');
    const el = (await api('GET', `/api/admin/pages/${produkte.id}`)).json().elements[0];
    const first = await api('PATCH', `/api/admin/elements/${el.id}`, { data: { ...el.data, headline: 'A' }, baseUpdatedAt: el.updatedAt });
    expect(first.statusCode).toBe(200);
    // Zweite Person bearbeitet noch den alten Stand
    const second = await api('PATCH', `/api/admin/elements/${el.id}`, { data: { ...el.data, headline: 'B' }, baseUpdatedAt: el.updatedAt });
    expect(second.statusCode).toBe(409);
    expect(second.json().details.element.data.headline).toBe('A');
    // Bewusst überschreiben (ohne baseUpdatedAt) geht
    expect((await api('PATCH', `/api/admin/elements/${el.id}`, { data: { ...el.data, headline: 'B' } })).statusCode).toBe(200);
  });
});

describe('Datensätze', () => {
  async function newsType() {
    const res = await api('POST', '/api/admin/content-types', {
      key: 'news',
      name: 'News',
      kind: 'record',
      fields: [
        { key: 'title', label: 'Titel', type: 'text', required: true },
        { key: 'teaser', label: 'Teaser', type: 'textarea' },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  it('legt Datensätze an, veröffentlicht sie und liefert sie aus', async () => {
    t = await createTestApp({ demo: true });
    await newsType();
    expect((await api('GET', '/api/admin/record-types')).json()).toMatchObject([{ key: 'news', count: 0 }]);

    const rec = (await api('POST', '/api/admin/records', { type: 'news' })).json();
    // Pflichtfeld fehlt → Veröffentlichen scheitert
    expect((await api('POST', `/api/admin/records/${rec.id}/publish`, {})).statusCode).toBe(422);
    const saved = await api('PATCH', `/api/admin/records/${rec.id}`, { data: { title: 'Erste News', teaser: 'Hallo' } });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().title).toBe('Erste News');

    // Entwurf: nicht in der Delivery
    expect((await t.req({ method: 'GET', url: '/api/delivery/records/news' })).json().items).toHaveLength(0);
    expect((await api('POST', `/api/admin/records/${rec.id}/publish`, {})).statusCode).toBe(200);
    const list = (await t.req({ method: 'GET', url: '/api/delivery/records/news' })).json();
    expect(list).toMatchObject({ total: 1, items: [{ id: rec.id, title: 'Erste News', data: { teaser: 'Hallo' } }] });

    // Änderung bleibt bis zum Veröffentlichen unsichtbar, Verwerfen setzt zurück
    const changed = (await api('PATCH', `/api/admin/records/${rec.id}`, { data: { title: 'Geändert', teaser: '' } })).json();
    expect(changed.contentChanged).toBe(true);
    expect((await t.req({ method: 'GET', url: `/api/delivery/records/news/${rec.id}` })).json().title).toBe('Erste News');
    expect((await api('POST', `/api/admin/records/${rec.id}/discard`, {})).json()).toMatchObject({ title: 'Erste News', contentChanged: false });

    // Konflikt
    const conflictRes = await api('PATCH', `/api/admin/records/${rec.id}`, { data: { title: 'X' }, baseUpdatedAt: '2000-01-01T00:00:00.000Z' });
    expect(conflictRes.statusCode).toBe(409);

    // Typ mit Datensätzen lässt sich nicht löschen; Datensatz-Typen sind keine Seiten-Elemente
    expect((await api('DELETE', '/api/admin/content-types/news')).statusCode).toBe(409);
  });

  it('verweist aus Elementen auf Datensätze und löst sie in der Delivery auf', async () => {
    t = await createTestApp({ demo: true });
    await newsType();
    const a = (await api('POST', '/api/admin/records', { type: 'news', data: { title: 'A' } })).json();
    const b = (await api('POST', '/api/admin/records', { type: 'news', data: { title: 'B' } })).json();
    await api('POST', `/api/admin/records/${a.id}/publish`, {});
    expect(
      (await api('POST', '/api/admin/content-types', {
        key: 'news-list',
        name: 'News-Liste',
        fields: [{ key: 'items', label: 'News', type: 'record', recordType: 'news', multiple: true }],
      })).statusCode,
    ).toBe(200);
    // Fehlender Ziel-Typ wird abgelehnt
    expect((await api('POST', '/api/admin/content-types', { key: 'kaputt', name: 'X', fields: [{ key: 'r', label: 'R', type: 'record' }] })).statusCode).toBe(422);

    const produkte = await pageByTitle('Produkte');
    const el = await api('POST', `/api/admin/pages/${produkte.id}/elements`, { type: 'news-list', data: { items: [a.id, b.id] } });
    expect(el.statusCode, el.body).toBe(200);
    expect((await api('POST', `/api/admin/pages/${produkte.id}/elements`, { type: 'news-list', data: { items: [99999] } })).statusCode).toBe(422);
    await api('POST', `/api/admin/pages/${produkte.id}/publish`, {});

    const page = (await t.req({ method: 'GET', url: '/page/produkte' })).json().page;
    const list = page.elements.find((e: { type: string }) => e.type === 'news-list');
    // Nur veröffentlichte Datensätze werden ausgeliefert
    expect(list.data.items).toEqual([expect.objectContaining({ id: a.id, title: 'A', data: { title: 'A', teaser: '' } })]);

    // Export/Import nimmt Datensätze mit und schreibt Verweise um
    const bundle = (await api('GET', '/api/admin/export')).json();
    expect(bundle.records).toHaveLength(2);
  });
});

describe('Elemente kopieren & einfügen', () => {
  it('kopiert Elemente samt Übersetzung auf eine andere Seite an die gewünschte Stelle', async () => {
    t = await createTestApp({ demo: true });
    await enableEnglish();
    const produkte = await pageByTitle('Produkte');
    const kontakt = await pageByTitle('Kontakt');
    const src = (await api('GET', `/api/admin/pages/${produkte.id}`)).json().elements[0];
    await api('PUT', `/api/admin/elements/${src.id}/translations/en`, { data: { ...src.data, headline: 'Our products' } });
    await api('PATCH', `/api/admin/elements/${src.id}`, { settings: { anchor: 'produkte' } });

    const before = (await api('GET', `/api/admin/pages/${kontakt.id}`)).json().elements.length;
    const res = await api('POST', `/api/admin/pages/${kontakt.id}/elements/copy`, { elementIds: [src.id], index: 0 });
    expect(res.statusCode, res.body).toBe(200);
    const [copy] = res.json();
    expect(copy).toMatchObject({ pageId: kontakt.id, type: src.type, data: { headline: src.data.headline }, settings: { anchor: 'produkte' }, translatedLanguages: ['en'] });
    expect(copy.id).not.toBe(src.id);

    const after = (await api('GET', `/api/admin/pages/${kontakt.id}`)).json().elements;
    expect(after).toHaveLength(before + 1);
    expect(after[0].id).toBe(copy.id);

    // Duplizieren auf derselben Seite direkt dahinter
    const dup = (await api('POST', `/api/admin/pages/${produkte.id}/elements/copy`, { elementIds: [src.id], index: 1 })).json();
    const list = (await api('GET', `/api/admin/pages/${produkte.id}`)).json().elements;
    expect(list.map((e: { id: number }) => e.id).slice(0, 2)).toEqual([src.id, dup[0].id]);

    // Gelöschte Quelle → verständlicher Fehler
    await api('DELETE', `/api/admin/elements/${src.id}`);
    expect((await api('POST', `/api/admin/pages/${kontakt.id}/elements/copy`, { elementIds: [src.id] })).statusCode).toBe(400);
  });
});

describe('Eigenes Logo & Favicon', () => {
  async function upload(name: string, data: Buffer, type: string) {
    const boundary = '----elysiumlogo';
    const res = await t.req({
      method: 'POST',
      url: '/api/admin/media',
      cookie: t.token,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`),
        data,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { id: number; filename: string };
  }

  it('ist ohne Einstellung leer (Standard-Logo) und liefert nach dem Setzen öffentliche Bild-Adressen', async () => {
    t = await createTestApp();
    const meta = async () => (await t.app.inject({ method: 'GET', url: '/api/meta' })).json() as { logoUrl: string | null; faviconUrl: string | null };
    expect(await meta()).toMatchObject({ logoUrl: null, faviconUrl: null });

    const png = await sharp({ create: { width: 300, height: 120, channels: 4, background: { r: 20, g: 120, b: 80, alpha: 1 } } }).png().toBuffer();
    const logo = await upload('logo.png', png, 'image/png');
    const icon = await upload('icon.png', png, 'image/png');
    const settings = (await api('GET', '/api/admin/settings')).json();
    expect(settings).toMatchObject({ logo: null, favicon: null });
    const saved = await api('PUT', '/api/admin/settings', { ...settings, logo: logo.id, favicon: icon.id });
    expect(saved.statusCode, saved.body).toBe(200);

    // Login-Seite (ohne Anmeldung) und Backend bekommen dieselben Adressen
    const m = await meta();
    expect(m.logoUrl).toContain(`/uploads/${logo.filename}`);
    expect(m.faviconUrl).toContain(`/uploads/${icon.filename}`);
    expect((await api('GET', '/api/admin/site')).json()).toMatchObject({ logoUrl: m.logoUrl, faviconUrl: m.faviconUrl });
    // … und die Adressen funktionieren ohne Anmeldung; das Favicon kommt als PNG
    expect((await t.app.inject({ method: 'GET', url: m.logoUrl! })).statusCode).toBe(200);
    const fav = await t.app.inject({ method: 'GET', url: m.faviconUrl! });
    expect(fav.statusCode).toBe(200);
    expect(fav.headers['content-type']).toBe('image/png');

    // Wird die Datei gelöscht, gilt wieder der Standard
    await api('DELETE', `/api/admin/media/${logo.id}`);
    expect((await meta()).logoUrl).toBeNull();
    // Zurücksetzen
    await api('PUT', '/api/admin/settings', { ...settings, logo: null, favicon: null });
    expect(await meta()).toMatchObject({ logoUrl: null, faviconUrl: null });
  });

  it('nimmt nur vorhandene Bilder an', async () => {
    t = await createTestApp();
    const settings = (await api('GET', '/api/admin/settings')).json();
    expect((await api('PUT', '/api/admin/settings', { ...settings, logo: 999 })).statusCode).toBe(422);
    const pdf = await upload('doc.pdf', Buffer.from('%PDF-1.4\n%%EOF\n'), 'application/pdf');
    const res = await api('PUT', '/api/admin/settings', { ...settings, favicon: pdf.id });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().details.fields.favicon).toBeTruthy();
  });
});
