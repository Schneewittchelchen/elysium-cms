import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { VISITS_OTHER, type VisitSummary } from '../src/content/visits';
import { SESSION_COOKIE } from '../src/auth/session';

/** Besucherstatistik: Aufrufe und Besucher je Tag und Seite – ohne Cookies, ohne Personen zu speichern */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: string, url: string, payload?: unknown, cookie = t.token) => t.req({ method: method as 'GET', url, payload: payload as object, cookie });
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0';

async function setup() {
  t = await createTestApp();
  await api('POST', '/api/admin/content-types', { key: 'absatz', name: 'Absatz', kind: 'element', fields: [{ key: 'headline', label: 'Überschrift', type: 'text' }] });
  const page = async (title: string, publish = true) => {
    const id = ((await api('POST', '/api/admin/pages', { title, parentId: null })).json() as { id: number }).id;
    await api('POST', `/api/admin/pages/${id}/elements`, { type: 'absatz', data: { headline: title } });
    if (publish) await api('POST', `/api/admin/pages/${id}/publish`, {});
    return { id, path: t.ctx.pages.pathOf(id) };
  };
  return { page };
}
const summary = async (range = '7d', cookie = t.token) => (await api('GET', `/api/admin/visits?range=${range}`, undefined, cookie)).json() as VisitSummary;

describe('Besucherstatistik', () => {
  it('zeigt die Zahlen nur mit dem Recht „Statistiken ansehen“', async () => {
    await setup();
    const login = async (email: string, permissions: string[]) => {
      const role = ((await api('POST', '/api/admin/roles', { name: email, permissions, pageMounts: [] })).json() as { id: number }).id;
      expect((await api('POST', '/api/admin/users', { name: email, email, password: 'auch-geheim-456', roleIds: [role] })).statusCode).toBe(200);
      return t.login(email, 'auch-geheim-456');
    };
    const ohne = await login('ohne@example.com', ['pages.view', 'pages.edit']);
    const mit = await login('mit@example.com', ['pages.view', 'stats.view']);
    expect((await api('GET', '/api/admin/visits?range=7d', undefined, ohne)).statusCode).toBe(403);
    expect((await api('GET', '/api/admin/visits?range=7d', undefined, mit)).statusCode).toBe(200);
    expect((await api('GET', '/api/admin/visits?range=7d')).statusCode).toBe(200);

    // Auch die Kacheln der Übersicht mit Besucherzahlen gibt es nur mit dem Recht
    const widgets = async (cookie: string) => ((await api('GET', '/api/admin/dashboard', undefined, cookie)).json() as { available: { key: string }[]; data: Record<string, unknown> });
    const without = await widgets(ohne);
    expect(without.available.map((w) => w.key)).not.toEqual(expect.arrayContaining(['visits']));
    expect(without.available.map((w) => w.key)).not.toEqual(expect.arrayContaining(['visitPages']));
    expect(without.data.visits).toBeUndefined();
    expect((await widgets(mit)).available.map((w) => w.key)).toEqual(expect.arrayContaining(['visits', 'visitPages']));

    // Das Recht steht in der Liste, aus der Rollen zusammengestellt werden
    const list = (await api('GET', '/api/admin/permissions')).json() as { key: string; label: string; group: string }[];
    expect(list.find((x) => x.key === 'stats.view')).toEqual({ key: 'stats.view', label: 'Statistiken ansehen', group: 'Inhalte' });

    // Neue Installationen: Die Redaktion sieht die Zahlen, wer nur schreibt, nicht
    const roles = (await api('GET', '/api/admin/roles')).json() as { name: string; permissions: string[] }[];
    expect(roles.find((r) => r.name === 'Redaktion')!.permissions).toContain('stats.view');
    expect(roles.find((r) => r.name === 'Autor')!.permissions).not.toContain('stats.view');
  });

  it('zählt Aufrufe und Besucher getrennt, je Tag und je Seite', async () => {
    const { page } = await setup();
    const about = await page('Über uns');
    const now = new Date();
    const hit = (path: string, ip = '10.0.0.1', userAgent = SAFARI, source = '') => t.ctx.visits.record({ path, ip, userAgent, source }, now);

    expect(hit(about.path)).toBe(true);
    expect(hit(`${about.path}?utm=x#oben`)).toBe(true); // dieselbe Person, dieselbe Seite: ein Aufruf mehr, kein Besucher mehr
    expect(hit(about.path, '10.0.0.2')).toBe(true);
    expect(hit('/gibt-es-nicht', '10.0.0.2')).toBe(true); // die Website darf Adressen haben, die das CMS nicht kennt
    expect(hit(about.path, '10.0.0.1', FIREFOX, 'www.Suchmaschine.example')).toBe(true); // anderer Browser = anderer Besucher

    const s = await summary();
    expect(s.hasData).toBe(true);
    expect(s.totals).toMatchObject({ views: 5, visitors: 3 });
    expect(s.series).toHaveLength(7);
    expect(s.series.at(-1)).toMatchObject({ views: 5, visitors: 3 });
    expect(s.pages[0]).toMatchObject({ pageId: about.id, title: 'Über uns', path: about.path, views: 4, visitors: 3 });
    expect(s.pages[1]).toMatchObject({ pageId: null, title: null, path: '/gibt-es-nicht', views: 1, visitors: 1 });
    // Herkunft zählt einmal je Besucher: zwei kamen direkt, einer von der Suchmaschine (ohne „www.“)
    expect(s.sources).toEqual([
      { source: '', visitors: 2 },
      { source: 'suchmaschine.example', visitors: 1 },
    ]);
  });

  it('lässt Suchmaschinen, kaputte Angaben und Müll draußen', async () => {
    const { page } = await setup();
    const about = await page('Über uns');
    const rec = (path: string, userAgent = SAFARI, ip = '10.0.0.1') => t.ctx.visits.record({ path, ip, userAgent });
    expect(rec(about.path, 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')).toBe(false);
    expect(rec(about.path, 'curl/8.4.0')).toBe(false);
    expect(rec(about.path, '')).toBe(false);
    expect(rec('kein-pfad')).toBe(false);
    expect(rec(`/${'x'.repeat(400)}`)).toBe(false);
    expect((await summary()).hasData).toBe(false);

    // Viele erfundene Adressen an einem Tag landen in einer Sammelzeile, statt die Tabelle zu füllen
    for (let i = 0; i < 320; i++) rec(`/unsinn-${i}`);
    const rows = t.ctx.db.prepare('SELECT path, views FROM visit_pages WHERE page_id IS NULL').all() as { path: string; views: number }[];
    expect(rows).toHaveLength(301);
    expect(rows.find((r) => r.path === VISITS_OTHER)?.views).toBe(20);
    // Bekannte Seiten zählen trotzdem weiter
    expect(rec(about.path)).toBe(true);
    expect(t.ctx.db.prepare('SELECT views FROM visit_pages WHERE page_id = ?').get(about.id)).toEqual({ views: 1 });
  });

  it('vergisst am nächsten Tag, wer da war – und zählt dieselbe Person neu', async () => {
    const { page } = await setup();
    const about = await page('Über uns');
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
    const rec = (at: Date) => t.ctx.visits.record({ path: about.path, ip: '10.0.0.1', userAgent: SAFARI }, at);
    rec(yesterday);
    rec(yesterday);
    const first = t.ctx.db.prepare('SELECT visitor FROM visit_seen').all() as { visitor: string }[];
    expect(first.length).toBeGreaterThan(0);
    rec(now);
    const second = t.ctx.db.prepare('SELECT day, visitor FROM visit_seen').all() as { day: string; visitor: string }[];
    // Nur noch der heutige Tag – und mit neuem Zufallswert ein anderer Fingerabdruck als gestern
    expect(new Set(second.map((r) => r.day)).size).toBe(1);
    expect(second.some((r) => first.some((f) => f.visitor === r.visitor))).toBe(false);
    expect(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM visit_salt').get()).toEqual({ n: 1 });

    const s = await summary('7d');
    expect(s.totals).toMatchObject({ views: 3, visitors: 2 });
    expect(s.series.slice(-2)).toMatchObject([{ views: 2, visitors: 1 }, { views: 1, visitors: 1 }]);
    // Vergleichszeitraum und Monatsansicht
    const long = t.ctx.visits.summary('12m', now);
    expect(long.unit).toBe('month');
    expect(long.series).toHaveLength(12);
    expect(long.series.reduce((n, p) => n + p.views, 0)).toBe(3);
    const next = t.ctx.visits.summary('7d', new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7, 12));
    expect(next.totals).toMatchObject({ views: 0, visitors: 0 });
    expect(next.previous).toMatchObject({ views: 3, visitors: 2 });
  });

  it('zeigt, wie besucht wird: Geräte, Einstieg, Kampagnen, Dauer, Besuche mit nur einer Seite, Ereignisse', async () => {
    const { page } = await setup();
    const about = await page('Über uns');
    const contact = await page('Kontakt');
    const start = new Date();
    start.setHours(10, 0, 0, 0);
    const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
    const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

    // Anna: am Rechner, kommt über eine Kampagne, sieht zwei Seiten in vier Minuten
    t.ctx.visits.record({ path: about.path, ip: '10.0.0.1', userAgent: CHROME, width: 1440, language: 'de-DE,de;q=0.9', campaign: '  Frühjahr 2027 ' }, at(0));
    t.ctx.visits.record({ path: contact.path, ip: '10.0.0.1', userAgent: CHROME, width: 1440 }, at(4));
    // Ben: am Handy, eine Seite und wieder weg
    t.ctx.visits.record({ path: contact.path, ip: '10.0.0.2', userAgent: IPHONE, width: 390, language: 'en-GB' }, at(5));
    // Anna kommt nach einer langen Pause wieder: Die Pause zählt nicht zur Dauer
    t.ctx.visits.record({ path: about.path, ip: '10.0.0.1', userAgent: CHROME, width: 1440 }, at(120));
    expect(t.ctx.visits.event({ name: 'Formular abgeschickt', ip: '10.0.0.1', userAgent: CHROME }, at(121))).toBe(true);
    expect(t.ctx.visits.event({ name: 'Formular abgeschickt', ip: '10.0.0.2', userAgent: IPHONE }, at(121))).toBe(true);
    expect(t.ctx.visits.event({ name: '   ', ip: '10.0.0.2', userAgent: IPHONE }, at(121))).toBe(false);
    expect(t.ctx.visits.event({ name: 'x', ip: '10.0.0.2', userAgent: 'Googlebot/2.1' }, at(121))).toBe(false);

    const s = t.ctx.visits.summary('7d', at(122));
    expect(s.totals).toEqual({ views: 4, visitors: 2, bounces: 1, duration: 240 });
    expect(s.online).toBe(1); // Anna war vor zwei Minuten da, Ben vor fast zwei Stunden
    expect(s.devices).toEqual([{ value: 'Computer', count: 1 }, { value: 'Smartphone', count: 1 }]);
    expect(s.browsers).toEqual([{ value: 'Chrome', count: 1 }, { value: 'Safari', count: 1 }]);
    expect(s.systems).toEqual([{ value: 'Windows', count: 1 }, { value: 'iOS', count: 1 }]);
    expect(s.languages).toEqual([{ value: 'de', count: 1 }, { value: 'en', count: 1 }]);
    expect(s.campaigns).toEqual([{ value: 'Frühjahr 2027', count: 1 }]);
    expect(s.events).toEqual([{ value: 'Formular abgeschickt', count: 2 }]);
    expect(s.entries.map((e) => [e.title, e.visitors])).toEqual([['Kontakt', 1], ['Über uns', 1]]);

    // Ein Besucher, der schon vor der Erweiterung gezählt wurde: Gerät und Browser werden beim nächsten Aufruf nachgeholt – einmal
    t.ctx.db.prepare("UPDATE visit_seen SET known = 0, last_at = 0 WHERE path = ''").run();
    t.ctx.visits.record({ path: about.path, ip: '10.0.0.2', userAgent: IPHONE, width: 390 }, at(123));
    t.ctx.visits.record({ path: contact.path, ip: '10.0.0.2', userAgent: IPHONE, width: 390 }, at(124));
    const later = t.ctx.visits.summary('7d', at(125));
    expect(later.devices).toEqual([{ value: 'Smartphone', count: 2 }, { value: 'Computer', count: 1 }]);
    expect(later.totals).toMatchObject({ visitors: 2, bounces: 0, duration: 300 });
    expect(later.entries.reduce((n, e) => n + e.visitors, 0)).toBe(2); // Einstieg und Herkunft werden nicht doppelt gezählt

    // Über die Schnittstelle: Ereignis und Seitenaufruf kommen über dieselbe Adresse
    const send = (body: object) => t.app.inject({ method: 'POST', url: '/api/delivery/visit', payload: JSON.stringify(body), headers: { 'content-type': 'text/plain', 'user-agent': IPHONE, 'accept-language': 'fr-FR' } });
    expect((await send({ e: 'Download: preisliste.pdf' })).statusCode).toBe(204);
    expect((await send({ p: about.path, w: 800, c: 'Newsletter' })).statusCode).toBe(204);
    const live = await summary();
    expect(live.events.find((e) => e.value === 'Download: preisliste.pdf')).toEqual({ value: 'Download: preisliste.pdf', count: 1 });
    expect(live.devices.find((d) => d.value === 'Tablet')).toEqual({ value: 'Tablet', count: 1 });
    expect(live.languages.find((l) => l.value === 'fr')).toEqual({ value: 'fr', count: 1 });
    expect(live.campaigns.find((c) => c.value === 'Newsletter')).toEqual({ value: 'Newsletter', count: 1 });
  });

  it('nimmt die Meldung der Website ohne Anmeldung an und verrät dabei nichts', async () => {
    const { page } = await setup();
    const about = await page('Über uns');
    const draft = await page('Geheim', false);
    const send = (body: string, headers: Record<string, string> = {}) =>
      t.app.inject({ method: 'POST', url: '/api/delivery/visit', payload: body, headers: { 'content-type': 'text/plain;charset=UTF-8', 'user-agent': SAFARI, origin: 'https://www.firma.example', ...headers } });

    // So schickt es navigator.sendBeacon: als Text, ohne Cookie, ohne den Header des Backends
    expect((await send(JSON.stringify({ p: about.path, r: 'news.example' }))).statusCode).toBe(204);
    // Ein Wechsel innerhalb der Website ist keine Herkunft
    expect((await send(JSON.stringify({ p: about.path, r: 'www.firma.example' }), { 'user-agent': FIREFOX })).statusCode).toBe(204);
    // Wer im selben Browser im Backend angemeldet ist, wird trotzdem gezählt (das Cookie hängt dann an der Meldung)
    expect((await send(JSON.stringify({ p: about.path }), { 'user-agent': `${SAFARI} Edg/1`, cookie: `${SESSION_COOKIE}=${t.token}` })).statusCode).toBe(204);
    // Unbrauchbares wird genauso beantwortet – nur nicht gezählt
    expect((await send('kein json')).statusCode).toBe(204);
    expect((await send(JSON.stringify({ p: 42 }))).statusCode).toBe(204);
    expect((await send(JSON.stringify({ p: draft.path }))).statusCode).toBe(204);

    const s = await summary();
    expect(s.totals).toMatchObject({ views: 4, visitors: 3 });
    expect(s.sources).toEqual([
      { source: '', visitors: 2 },
      { source: 'news.example', visitors: 1 },
    ]);
    // Ein Entwurf ist für Besucher keine Seite: Er taucht höchstens als unbekannte Adresse auf, nie mit Titel
    expect(s.pages.find((p) => p.path === draft.path)).toMatchObject({ pageId: null, title: null });
    // Ohne Anmeldung gibt es keine Auswertung
    expect((await t.req({ method: 'GET', url: '/api/admin/visits' })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/visits.js' })).statusCode).toBe(200);
  });

  it('verrät außerhalb des eigenen Bereichs weder Titel noch Adresse einer Seite, die nicht mehr öffentlich ist', async () => {
    // Die Zahlen hängen an der Seite: Nach dem Zurückziehen und Umbenennen standen sonst Arbeitstitel und neue Adresse
    // einer fremden Seite in der Auswertung
    const { page } = await setup();
    const mine = await page('Bereich A');
    const live = await page('Öffentlich B');
    const gone = await page('Angebot B');
    const now = new Date();
    for (const p of [mine, live, gone]) t.ctx.visits.record({ path: p.path, ip: '10.0.0.1', userAgent: SAFARI, source: '' }, now);
    expect((await api('PATCH', `/api/admin/pages/${gone.id}`, { status: 'draft', title: 'Geheim: Relaunch Q3', slug: 'geheim-relaunch-q3' })).statusCode).toBe(200);

    const roleId = ((await api('POST', '/api/admin/roles', { name: 'Nur A', permissions: ['pages.view', 'stats.view'], pageMounts: [mine.id] })).json() as { id: number }).id;
    expect((await api('POST', '/api/admin/users', { name: 'Rita', email: 'rita@example.com', password: 'auch-geheim-456', roleIds: [roleId] })).statusCode).toBe(200);
    const rita = await t.login('rita@example.com', 'auch-geheim-456');

    const seen = await summary('7d', rita);
    expect(JSON.stringify(seen)).not.toMatch(/Geheim|geheim-relaunch/);
    const row = (path: string) => seen.pages.find((p) => p.path === path);
    expect(row(mine.path)).toMatchObject({ pageId: mine.id, title: 'Bereich A' });
    // Was öffentlich ist, darf mit Titel erscheinen – der Weg in den Editor bleibt beim eigenen Bereich
    expect(row(live.path)).toMatchObject({ pageId: null, title: 'Öffentlich B' });
    // Die zurückgezogene Seite bleibt eine Zeile mit der Adresse, unter der Besucher sie kannten
    expect(row(gone.path)).toMatchObject({ pageId: null, title: null, views: 1 });
    const widget = JSON.stringify((await api('GET', '/api/admin/dashboard', undefined, rita)).json());
    expect(widget).not.toMatch(/Geheim|geheim-relaunch/);

    // Ohne Einschränkung steht dort der heutige Stand
    expect((await summary()).pages.find((p) => p.pageId === gone.id)).toMatchObject({ title: 'Geheim: Relaunch Q3', path: '/geheim-relaunch-q3' });
  });
});
