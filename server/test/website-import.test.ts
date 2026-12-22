import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import aiPages, { setModelRequestForTests } from '../../extensions/ai-pages/index';
import { IMPORT_LIMITS, crawlSite, extractPage, importPrompt, type FetchedPage } from '../../extensions/ai-pages/import';
import type { ModelRequestInput } from '../../extensions/ai-pages/access';

/** Website-Import: bestehende Seiten lesen und als Auftrag an den Seiten-Assistenten übergeben */
const page = (title: string, body: string, head = '') => `<!doctype html><html><head><title>${title}</title>${head}</head><body>
  <header><nav><a href="/">Start</a> <a href="/leistungen/">Leistungen</a> <a href="/kontakt">Kontakt</a> <a href="https://fremd.example/x">Partner</a> <a href="/flyer.pdf">Flyer</a></nav></header>
  <main>${body}</main><footer><p>© Tischlerei</p></footer><script>alert('nicht lesen')</script></body></html>`;
const SITE: Record<string, string> = {
  '/': page('Tischlerei M&uuml;ller', '<h1>M&ouml;bel nach Ma&szlig;</h1><p>Seit 1987 in <b>K&ouml;ln</b>.</p><img src="/a.jpg" alt="Werkstatt"><a class="btn primary" href="/kontakt">Angebot anfragen</a>', '<meta name="description" content="Tischlerei in K&ouml;ln">'),
  '/leistungen': page('Leistungen', '<h2>Was wir bauen</h2><ul><li>K&uuml;chen</li><li>Treppen</li></ul><p>Mehr unter <a href="/leistungen/kuechen#top">Küchen</a>.</p>'),
  '/leistungen/kuechen': page('Küchen', '<h1>Küchen</h1><p>Aus Eiche &#38; Esche.</p>'),
  '/kontakt': page('Kontakt', '<h1>Kontakt</h1><p>Ruf an: 0221 123</p><form><input name="geheim"></form>'),
};
const fake = (extra: Record<string, FetchedPage> = {}) => {
  const calls: string[] = [];
  const get = async (url: string): Promise<FetchedPage> => {
    calls.push(url);
    const u = new URL(url);
    if (extra[u.pathname]) return extra[u.pathname]!;
    const html = SITE[u.pathname];
    return html ? { status: 200, type: 'text/html; charset=utf-8', location: null, body: html } : { status: 404, type: 'text/html', location: null, body: '' };
  };
  return { get, calls };
};

describe('Website-Import: Seiten lesen', () => {
  it('holt Titel, Beschreibung und Inhalt aus dem Hauptbereich – ohne Navigation, Fuß, Skripte und Formulare', () => {
    const p = extractPage(SITE['/']!, 'https://alt.example/');
    expect(p).toMatchObject({ path: '/', title: 'Tischlerei Müller', description: 'Tischlerei in Köln' });
    expect(p.text.split('\n')).toEqual(['# Möbel nach Maß', 'Seit 1987 in Köln.', '[Bild: Werkstatt]', '[Button: Angebot anfragen → /kontakt]']);
    // Links: nur Seiten derselben Website, vereinheitlicht
    expect(p.links).toEqual(['https://alt.example/', 'https://alt.example/leistungen', 'https://alt.example/kontakt']);
    const contact = extractPage(SITE['/kontakt']!, 'https://alt.example/kontakt');
    expect(contact.text).toBe('# Kontakt\nRuf an: 0221 123');
    expect(JSON.stringify(contact)).not.toContain('geheim');
  });

  it('folgt den Links der Website in Reihenfolge, bis zur Obergrenze – und Weiterleitungen nur innerhalb der Website', async () => {
    const all = fake();
    const site = await crawlSite('alt.example', 10, all.get);
    expect(site.pages.map((p) => p.path)).toEqual(['/', '/leistungen', '/kontakt', '/leistungen/kuechen']);
    expect(site).toMatchObject({ skipped: 0, more: false });
    expect(all.calls.every((u) => u.startsWith('https://alt.example'))).toBe(true);

    const limited = await crawlSite('https://alt.example/', 2, fake().get);
    expect(limited.pages.map((p) => p.path)).toEqual(['/', '/leistungen']);
    expect(limited.more).toBe(true);

    // http → https / www. ist dieselbe Website; eine Weiterleitung zu einer fremden Adresse wird nicht verfolgt
    const moved = fake({ '/kontakt': { status: 301, type: '', location: 'https://www.alt.example/leistungen/kuechen', body: '' }, '/leistungen': { status: 302, type: '', location: 'https://boese.example/', body: '' } });
    const result = await crawlSite('https://alt.example', 10, moved.get);
    expect(result.pages.map((p) => p.path)).toEqual(['/', '/leistungen/kuechen']);
    expect(result.skipped).toBe(1);
    expect(moved.calls.some((u) => u.includes('boese.example'))).toBe(false);

    await expect(crawlSite('https://alt.example/gibt-es-nicht', 5, fake().get)).rejects.toThrow('Status 404');
    await expect(crawlSite('kein url', 5, fake().get)).rejects.toThrow();
  });

  it('baut daraus einen Auftrag, der nichts Vorhandenes anfasst', () => {
    const { instruction, material } = importPrompt([extractPage(SITE['/']!, 'https://alt.example/'), extractPage(SITE['/kontakt']!, 'https://alt.example/kontakt')], { images: false });
    // Der gelesene Inhalt ist Material – nicht Teil des Auftrags
    expect(material).toContain('=== Seite 2: /kontakt ===');
    expect(material).toContain('# Möbel nach Maß');
    expect(instruction).not.toContain('Möbel nach Maß');
    expect(instruction).toContain('nichts überschreiben, nichts löschen');
    expect(instruction).toContain('lass Bildfelder leer');
  });
});

/** Feindliches HTML: viele Anfänge ohne Ende dürfen den Server nicht minutenlang blockieren */
describe('Website-Import: bösartige Seiten', () => {
  const MB = 1_000_000;
  const fill = (unit: string, before = '', after = '') => before + unit.repeat(Math.ceil(MB / unit.length)) + after;
  const BLOCKS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'blockquote', 'figcaption', 'td', 'th', 'dt', 'dd', 'summary', 'button'];
  const HOSTILE: [string, string][] = [
    ['offene Kommentare <!--', fill('<!--')],
    ['offene <head>', fill('<head>')],
    ['offene <title> im Kopf', fill('<title>', '<head>', '</head>')],
    ['<meta> ohne passende Angabe im Kopf', fill('<meta name="x" ', '<head>', '></head>')],
    ['offene <main>', fill('<main>')],
    ['offene <article>', fill('<article>')],
    ['offene <body>', fill('<body>')],
    ...['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'form', 'header', 'nav', 'footer', 'aside'].map((t): [string, string] => [`offene <${t}>`, fill(`<${t}>`)]),
    ...BLOCKS.map((t): [string, string] => [`offene <${t}>`, fill(`<${t}>`, '<main>', '</main>')]),
    ['offene Button-Links', fill('<a class="btn">', '<main>', '</main>')],
    ['<a ohne „>“', fill('<a ')],
    ['<img ohne „>“', fill('<img ', '<main>', '</main>')],
    ['<p ohne „>“', fill('<p ', '<main>', '</main>')],
    ['<b ohne „>“', fill('<b ', '<main>', '</main>')],
    ['nur „<“', fill('<', '<main>', '</main>')],
    ['viele <a vor einem einzigen „>“', fill('<a ', '<main>', '>x</a></main>')],
    ['ein Link voller Schrägstriche', `<main><a href="/a${'/'.repeat(MB - 100)}x">x</a></main>`],
    ['Button-Klasse ohne Ende', `<main><a class="${fill('btn').slice(0, MB - 100)}>x</a></main>`],
    ['viele <a vor einer Button-Klasse, ohne Ende', fill('<a ', '<main>', 'class="btn">x</main>')],
    ['zehntausende verschiedene Links', Array.from({ length: MB / 16 }, (_, i) => `<a href="/${i}">`).join('')],
  ];
  it.each(HOSTILE)('%s: bleibt unter 1,5 Sekunden', (_, html) => {
    const start = performance.now();
    expect(() => extractPage(html, 'https://alt.example/')).not.toThrow();
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it('wertet sehr lange Seiten nur bis zur Obergrenze aus', () => {
    const html = `<html><head><title>Lang</title></head><body><p>vorne</p>${'x'.repeat(IMPORT_LIMITS.htmlChars)}<p>hinten</p><a href="/spaet">spät</a></body></html>`;
    const start = performance.now();
    const p = extractPage(html, 'https://alt.example/');
    expect(performance.now() - start).toBeLessThan(1500);
    expect(p.title).toBe('Lang');
    expect(p.text).toBe('vorne');
    expect(p.links).toEqual([]);
  });
});

describe('Website-Import: im Seiten-Assistenten', () => {
  let t: TestApp;
  let server: http.Server | null = null;
  afterEach(async () => {
    setModelRequestForTests(null);
    await t?.close();
    await new Promise((r) => (server ? server.close(() => r(null)) : r(null)));
    server = null;
  });
  const MODULE = '/api/admin/modules/ai-pages/assistent';
  const api = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, cookie = t.token) => t.req({ method, url, payload: payload as object, cookie });
  const view = async () => ((await api('GET', MODULE)).json() as { view: { blocks: { type: string; title?: string; text?: string; tone?: string; rows?: { prompt?: string; result?: string }[] }[] } }).view;
  const settled = async () => {
    for (let i = 0; i < 100; i++) {
      const v = await view();
      if (!v.blocks.some((b) => b.type === 'text' && b.text?.includes('arbeitet gerade'))) return v;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error('Auftrag wurde nicht fertig');
  };

  it('liest die Website, übergibt sie der KI und legt die Seiten als Entwürfe an', async () => {
    server = http.createServer((req, res) => {
      const html = SITE[(req.url ?? '/').replace(/\/$/, '') || '/'];
      res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(html ?? 'nix');
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    t = await createTestApp({ demo: true, extensions: [aiPages] });
    await api('POST', '/api/admin/extensions/ai-pages/enable');
    await api('PUT', '/api/admin/extensions/ai-pages/settings', { confirm: false });

    // Die Test-KI zuerst einrichten: Das Formular erscheint nur, wenn eine KI erreichbar ist –
    // sonst hinge der Test davon ab, ob auf dem Rechner zufällig Claude Code oder Codex installiert ist
    const calls: ModelRequestInput[] = [];
    const empty = { read: [], createImages: [], createTypes: [], createPages: [], updatePages: [], deletePages: [], createRecords: [], done: true, summary: '' };
    setModelRequestForTests(async (input) => {
      calls.push(input);
      return { stopReason: 'end_turn', text: JSON.stringify({ ...empty, summary: 'Zwei Seiten übernommen.', createPages: [{ title: 'Tischlerei Müller', parent: '', seoTitle: '', seoDescription: 'Tischlerei in Köln', elements: [] }, { title: 'Anfahrt', parent: '', seoTitle: '', seoDescription: '', elements: [] }] }) };
    });
    expect((await view()).blocks.some((b) => b.type === 'form' && b.title === 'Bestehende Website übernehmen')).toBe(true);
    const before = ((await api('GET', '/api/admin/pages')).json() as { id: number }[]).length;
    expect((await api('POST', `${MODULE}/actions/importieren`, { values: { url: origin, limit: '5' } })).statusCode).toBe(200);
    const done = await settled();

    // Die KI hat den gelesenen Inhalt bekommen – im Verlauf steht nur die kurze Fassung
    expect(JSON.stringify(calls[0])).toContain('Möbel nach Maß');
    expect(JSON.stringify(calls[0])).toContain('=== Seite 4: /leistungen/kuechen ===');
    expect(done.blocks.find((b) => b.type === 'text' && b.text?.includes('Website übernehmen'))?.text).toContain('4 Seiten gelesen');
    const pages = (await api('GET', '/api/admin/pages')).json() as { title: string; status: string }[];
    expect(pages.length).toBe(before + 2);
    expect(pages.filter((p) => ['Tischlerei Müller', 'Anfahrt'].includes(p.title)).map((p) => p.status)).toEqual(['draft', 'draft']);

    // Nicht erreichbar → klarer Hinweis, nichts geändert, die KI wird gar nicht erst gefragt
    calls.length = 0;
    await new Promise((r) => server!.close(() => r(null)));
    server = null;
    await api('POST', `${MODULE}/actions/importieren`, { values: { url: origin } });
    const failed = await settled();
    expect(failed.blocks.find((b) => b.type === 'text' && b.tone === 'warning')?.text).toContain('ließ sich nicht lesen');
    expect(calls.length).toBe(0);
    expect(((await api('GET', '/api/admin/pages')).json() as unknown[]).length).toBe(before + 2);
  });

  it('braucht das Recht, Seiten anzulegen', async () => {
    t = await createTestApp({ demo: true, extensions: [aiPages] });
    await api('POST', '/api/admin/extensions/ai-pages/enable');
    const role = ((await api('POST', '/api/admin/roles', { name: 'Nur bearbeiten', permissions: ['pages.view', 'pages.edit', 'ext.ai-pages.generate'] })).json() as { id: number }).id;
    await api('POST', '/api/admin/users', { name: 'Eva Editor', email: 'eva@example.com', password: 'auch-geheim-456', roleIds: [role] });
    const eva = await t.login('eva@example.com', 'auch-geheim-456');
    setModelRequestForTests(async () => ({ stopReason: 'end_turn', text: '{}' }));
    const res = await api('POST', `${MODULE}/actions/importieren`, { values: { url: 'https://alt.example' } }, eva);
    expect(res.statusCode).toBe(422);
    expect((res.json() as { message: string }).message).toContain('Seiten anzulegen');
  });
});
