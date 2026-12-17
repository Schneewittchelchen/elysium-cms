import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** QM: Qualität der Inhalte – was vor dem Veröffentlichen auffallen sollte */
let t: TestApp;
let server: http.Server | null = null;
afterEach(async () => {
  await t?.close();
  await new Promise((r) => (server ? server.close(() => r(null)) : r(null)));
  server = null;
});
const api = (method: string, url: string, payload?: unknown, cookie = t.token) => t.req({ method: method as 'GET', url, payload: payload as object, cookie });
type Finding = { kind: string; severity: string; pageId: number; elementId: number | null; message: string };
const report = async (cookie = t.token) => (await api('GET', '/api/admin/quality', undefined, cookie)).json() as { pages: { id: number }[]; findings: Finding[]; externalCount: number; kinds: unknown[] };
const para = (text: string, href?: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text, ...(href ? { marks: [{ type: 'link', attrs: { href } }] } : {}) }] }] });

async function setup() {
  t = await createTestApp();
  await api('POST', '/api/admin/content-types', {
    key: 'teaser',
    name: 'Teaser',
    kind: 'element',
    fields: [
      { key: 'headline', label: 'Überschrift', type: 'text', required: true },
      { key: 'body', label: 'Text', type: 'richtext' },
      { key: 'link', label: 'Button-Link', type: 'link' },
      { key: 'items', label: 'Punkte', type: 'repeater', fields: [{ key: 'text', label: 'Punkt', type: 'text' }] },
    ],
  });
  const page = async (title: string, parentId: number | null = null) => ((await api('POST', '/api/admin/pages', { title, parentId })).json() as { id: number }).id;
  return { page };
}
const element = async (pageId: number, data?: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ((await api('POST', `/api/admin/pages/${pageId}/elements`, { type: 'teaser', ...(data ? { data } : {}), ...extra })).json() as { id: number }).id;

describe('QM', () => {
  it('meldet eine saubere Seite nicht – und SEO-Lücken, leere Seiten, Pflichtfelder und Platzhalter schon', async () => {
    const { page } = await setup();
    const good = await page('Sauber');
    await element(good, { headline: 'Hallo', body: para('Alles gut.') });
    await api('PATCH', `/api/admin/pages/${good}`, { meta: { seoTitle: 'Sauber', seoDescription: 'Eine saubere Seite.' } });
    await api('POST', `/api/admin/pages/${good}/publish`, {});

    const empty = await page('Leer');
    await api('PATCH', `/api/admin/pages/${empty}`, { meta: { seoTitle: 'x', seoDescription: 'y' } });
    await api('POST', `/api/admin/pages/${empty}/publish`, {});

    const draft = await page('Entwurf');
    const blank = await element(draft); // leer angelegt: Pflichtfeld fehlt
    const placeholder = await element(draft, undefined, { placeholders: true });

    const r = await report();
    const of = (pageId: number) => r.findings.filter((f) => f.pageId === pageId);
    expect(of(good)).toEqual([]);
    expect(of(empty).map((f) => f.kind)).toEqual(['empty']);
    const kinds = of(draft).map((f) => `${f.kind}:${f.elementId ?? '-'}`);
    expect(kinds).toContain(`required:${blank}`);
    expect(kinds).toContain('seo:-');
    // Platzhalter: Überschrift, Text und beide vorbelegten Punkte
    expect(of(draft).filter((f) => f.kind === 'placeholder' && f.elementId === placeholder)).toHaveLength(4);
    expect(of(draft).find((f) => f.kind === 'required')!.message).toBe('Teaser: Das Pflichtfeld „Überschrift“ ist leer.');
    expect(r.kinds.length).toBeGreaterThan(5);
  });

  it('findet Links ins Leere – im Link-Feld und im Fließtext', async () => {
    const { page } = await setup();
    const source = await page('Quelle');
    const target = await page('Ziel');
    await element(source, { headline: 'Zum Ziel', link: { type: 'page', pageId: target }, body: para('Mehr', '/gibt-es-nicht') });
    await element(source, { headline: 'Richtig', body: para('Mehr', '/ziel?x=1#oben') });
    await element(source, { headline: 'Extern', link: { type: 'url', url: 'https://example.com/a' }, body: para('auch', 'https://example.com/a') });
    await api('POST', `/api/admin/pages/${source}/publish`, {});

    let links = (await report()).findings.filter((f) => f.kind === 'link');
    // Das Ziel ist noch Entwurf – von einer veröffentlichten Seite aus führt der Button ins Leere
    expect(links.map((f) => f.message).sort()).toEqual(['Teaser: Der Link „/gibt-es-nicht“ im Text „Text“ führt zu keiner Seite.', 'Teaser: „Button-Link“ zeigt auf „Ziel“ – diese Seite ist nicht veröffentlicht.']);

    await api('POST', `/api/admin/pages/${target}/publish`, {});
    links = (await report()).findings.filter((f) => f.kind === 'link');
    expect(links).toHaveLength(1);

    // Ziel gelöscht: Der Button zeigt auf eine Seite, die es nicht mehr gibt
    await api('DELETE', `/api/admin/pages/${target}`);
    const r = await report();
    expect(r.findings.filter((f) => f.kind === 'link').map((f) => f.message)).toContain('Teaser: „Button-Link“ zeigt auf eine Seite, die es nicht mehr gibt.');
    // Dieselbe externe Adresse zählt einmal
    expect(r.externalCount).toBe(1);
  });

  it('prüft externe Links auf Wunsch wirklich', async () => {
    const { page } = await setup();
    server = http.createServer((req, res) => {
      res.statusCode = req.url === '/ok' ? 200 : req.url === '/nur-get' ? (req.method === 'HEAD' ? 405 : 200) : req.url === '/gesperrt' ? 403 : 404;
      res.end();
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const p = await page('Links');
    for (const path of ['/ok', '/nur-get', '/gesperrt', '/weg']) await element(p, { headline: path, link: { type: 'url', url: `${base}${path}` } });
    await element(p, { headline: 'tot', link: { type: 'url', url: 'http://127.0.0.1:9/nichts' } });

    const res = (await api('POST', '/api/admin/quality/links')).json() as { checked: number; findings: Finding[] };
    expect(res.checked).toBe(5);
    // Nur „funktioniert“ oder „funktioniert nicht“ – kein Fehlercode, keine Unterscheidung zwischen „Server antwortet
    // nicht“ und „antwortet mit Fehler“ (sonst ließe sich damit abtasten, welche Dienste im Netz des Servers laufen)
    expect(res.findings.map((f) => f.message).sort()).toEqual([`Der Link „${base}/weg“ funktioniert nicht.`, 'Der Link „http://127.0.0.1:9/nichts“ funktioniert nicht.'].sort());
    expect(res.findings.every((f) => f.kind === 'external' && f.pageId === p && f.elementId)).toBe(true);
  });

  it('ruft externe Links nur für Personen auf, die Seiten bearbeiten dürfen – und nur begrenzt oft je Person', async () => {
    const { page } = await setup();
    const p = await page('Links');
    await element(p, { headline: 'tot', link: { type: 'url', url: 'http://127.0.0.1:9/nichts' } });
    const viewer = ((await api('POST', '/api/admin/roles', { name: 'Nur lesen', permissions: ['pages.view'], pageMounts: [] })).json() as { id: number }).id;
    await api('POST', '/api/admin/users', { name: 'Vera', email: 'vera@example.com', password: 'auch-geheim-456', roleIds: [viewer] });
    const vera = await t.login('vera@example.com', 'auch-geheim-456');
    expect((await api('GET', '/api/admin/quality', undefined, vera)).statusCode).toBe(200);
    expect((await api('POST', '/api/admin/quality/links', undefined, vera)).statusCode).toBe(403);

    // Je Person ein Kontingent je Stunde – auch über wechselnde Adressen hinweg (die Bremse je Adresse greift dort nicht)
    const run = (i: number) => t.req({ method: 'POST', url: '/api/admin/quality/links', cookie: t.token, remoteAddress: `10.9.0.${i}` });
    for (let i = 1; i <= 10; i++) expect((await run(i)).statusCode, `Lauf ${i}`).toBe(200);
    const over = await run(11);
    expect(over.statusCode).toBe(429);
    expect(over.headers['retry-after']).toBeDefined();
  });

  it('zeigt nur den eigenen Seitenbereich und braucht das Recht, Seiten zu sehen', async () => {
    const { page } = await setup();
    const a = await page('Bereich A');
    const b = await page('Bereich B');
    await element(a);
    await element(b);
    const roleId = ((await api('POST', '/api/admin/roles', { name: 'Nur A', permissions: ['pages.view'], pageMounts: [a] })).json() as { id: number }).id;
    await api('POST', '/api/admin/users', { name: 'Rita', email: 'rita@example.com', password: 'auch-geheim-456', roleIds: [roleId] });
    const rita = await t.login('rita@example.com', 'auch-geheim-456');
    const mine = await report(rita);
    expect(mine.pages.map((p) => p.id)).toEqual([a]);
    expect(mine.findings.every((f) => f.pageId === a)).toBe(true);
    expect(mine.findings.length).toBeGreaterThan(0);

    const none = ((await api('POST', '/api/admin/roles', { name: 'Nichts', permissions: ['media.view'], pageMounts: [] })).json() as { id: number }).id;
    await api('POST', '/api/admin/users', { name: 'Max', email: 'max@example.com', password: 'auch-geheim-456', roleIds: [none] });
    const max = await t.login('max@example.com', 'auch-geheim-456');
    expect((await api('GET', '/api/admin/quality', undefined, max)).statusCode).toBe(403);
    expect((await api('POST', '/api/admin/quality/links', undefined, max)).statusCode).toBe(403);
  });

  it('nennt den Titel einer Seite außerhalb des eigenen Bereichs nicht', async () => {
    // Ein Link auf eine beliebige Seiten-Nummer verriet sonst den Arbeitstitel fremder, unveröffentlichter Seiten
    const { page } = await setup();
    const a = await page('Bereich A');
    const secret = await page('Geheim: Fusion mit Acme');
    const draft = await page('Entwurf in A', a);
    const roleId = ((await api('POST', '/api/admin/roles', { name: 'Nur A', permissions: ['pages.view', 'pages.edit', 'pages.publish'], pageMounts: [a] })).json() as { id: number }).id;
    await api('POST', '/api/admin/users', { name: 'Rita', email: 'rita@example.com', password: 'auch-geheim-456', roleIds: [roleId] });
    const rita = await t.login('rita@example.com', 'auch-geheim-456');
    expect((await api('POST', `/api/admin/pages/${a}/elements`, { type: 'teaser', data: { headline: 'Fremd', link: { type: 'page', pageId: secret } } }, rita)).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${a}/elements`, { type: 'teaser', data: { headline: 'Eigen', link: { type: 'page', pageId: draft } } }, rita)).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${a}/publish`, {}, rita)).statusCode).toBe(200);

    const links = (cookie?: string) => report(cookie).then((r) => r.findings.filter((f) => f.kind === 'link').map((f) => f.message).sort());
    const mine = await links(rita);
    expect(JSON.stringify(mine)).not.toContain('Fusion');
    expect(mine).toEqual(['Teaser: „Button-Link“ zeigt auf eine Seite, die nicht veröffentlicht ist.', 'Teaser: „Button-Link“ zeigt auf „Entwurf in A“ – diese Seite ist nicht veröffentlicht.']);
    // Wer die ganze Website sieht, bekommt den Titel wie bisher
    expect(await links()).toContain('Teaser: „Button-Link“ zeigt auf „Geheim: Fusion mit Acme“ – diese Seite ist nicht veröffentlicht.');
  });
});
