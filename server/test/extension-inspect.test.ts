import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { inspectExtension, type PowerKind } from '../src/extensions/inspect';
import { ROOT_DIR } from '../src/config';

/** Eine Extension mit dieser setup-Funktion (und Code davor) */
const ext = (setup: string, before = '', extra = '') => `import { defineExtension } from '@elysium/server/extension';
${before}
export default defineExtension({
  name: 'probe',
  title: 'Probe',
  version: '1.0.0',
  ${extra}
  setup(ctx) {
    ${setup}
  },
});
`;
const later = (body: string) => ext(`ctx.on('page:afterPublish', async ({ page }) => { ${body} });`);
const kinds = (code: string) => inspectExtension(code).powers.map((p) => p.kind).sort();
const problems = (code: string) => inspectExtension(code).problems;

describe('Code einer Extension lesen: was sie kann', () => {
  it('das Beispiel aus der Dokumentation besteht die Prüfung', () => {
    const doc = fs.readFileSync(path.join(ROOT_DIR, 'docs/en/extensions.md'), 'utf8');
    const ts = [...doc.matchAll(/```ts\n(import \{ defineExtension[\s\S]*?)```/g)].map((m) => m[1]!).find((c) => c.includes("name: 'newsletter'"))!;
    // Der Entwurf der KI ist JavaScript – die wenigen Typen des Beispiels fallen weg
    const js = ts.replace('(req.body as { email?: unknown } | null)', 'req.body').replace('ctx.settings<{ notifyEmail?: string }>()', 'ctx.settings()');
    const result = inspectExtension(js);
    expect(result.problems).toEqual([]);
    expect(result).toMatchObject({ name: 'newsletter', title: 'Newsletter', version: '1.0.0' });
    expect(Object.fromEntries(result.powers.map((p) => [p.kind, p.names]))).toEqual({
      settings: [],
      'record-type': ['Subscriber'],
      permission: ['Manage subscribers'],
      'route-public': ['POST /subscribe'],
      'records-write': [],
      mail: [],
      module: ['Subscribers'],
      'content-read': [],
      'records-delete': [],
    });
    expect(result.powers.filter((p) => p.attention).map((p) => p.kind).sort()).toEqual(['mail', 'records-delete', 'route-public']);
  });

  it.each<[string, PowerKind]>([
    ["ctx.content.pages.delete(page.id);", 'pages-delete'],
    ["ctx.content.pages.update(page.id, { title: 'x' });", 'pages-write'],
    ["ctx.content.media.delete(3);", 'media-delete'],
    ["ctx.content.records.publish(3);", 'records-publish'],
    ["await ctx.mail.send({ to: 'a@b.de', subject: 'x', text: 'y' });", 'mail'],
    ["await ctx.post(ctx.settings().url, { id: page.id });", 'network'],
  ])('%s → %s', (body, kind) => {
    const r = inspectExtension(later(body));
    expect(r.problems).toEqual([]);
    expect(r.powers).toContainEqual(expect.objectContaining({ kind, attention: true }));
  });

  it('nennt die Ziele von Anfragen – unbekannte als „*“', () => {
    const r = inspectExtension(later("await ctx.get('https://api.beispiel.de/x'); await ctx.post(`https://hooks.beispiel.de/${page.id}`, {}); await ctx.request(ctx.settings().url);"));
    expect(r.problems).toEqual([]);
    expect(r.powers.find((p) => p.kind === 'network')!.names).toEqual(['*', 'api.beispiel.de', 'hooks.beispiel.de']);
  });
  it('eine Adresse, deren Rechnername zusammengesetzt wird, gilt als unbekannt', () => {
    expect(inspectExtension(later("await ctx.get(`https://${page.slug}.boese.de/x`); await ctx.get(`https://gut.de${page.slug}/x`);")).powers.find((p) => p.kind === 'network')!.names).toEqual(['*']);
  });

  it('unterscheidet Adressen für alle, für Angemeldete und mit Recht', () => {
    const r = inspectExtension(
      ext(`const p = ctx.registerPermission('sehen', 'Ansehen');
        ctx.routes((app, { guard }) => {
          app.get('/offen', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async () => ({ ok: true }));
          app.get('/angemeldet', { preHandler: guard() }, async () => ({ ok: true }));
          app.get('/recht/:id', { preHandler: guard(p) }, async (req) => ({ id: req.params.id }));
        });`),
    );
    expect(r.problems).toEqual([]);
    expect(r.powers.filter((p) => p.kind.startsWith('route')).map((p) => [p.kind, p.names, p.attention])).toEqual([
      ['route-public', ['GET /offen'], true],
      ['route-login', ['GET /angemeldet'], false],
      ['route-permission', ['GET /recht/:id'], false],
    ]);
  });
  it('eine offene Adresse ohne Bremse wird beanstandet', () => {
    expect(problems(ext("ctx.routes((app) => { app.post('/x', async () => ({})); });")).join()).toContain('ohne Anmeldung');
  });
});

describe('Code einer Extension lesen: was nicht geht', () => {
  it.each([
    ['Datenbank', 'ctx.db.prepare("SELECT 1").get();'],
    ['Datenbank über Umweg', 'const { db } = ctx;'],
    ['ctx weiterreichen', 'const c = ctx; c.db.exec("x");'],
    ['ctx in einem Objekt', 'const o = { ctx }; o.ctx.db.exec("x");'],
    ['ctx als Liste', 'const [c] = [ctx]; c.db.exec("x");'],
    ['ctx berechnet', 'ctx["db"].exec("x");'],
    ['ctx per ?.', 'ctx?.db.exec("x");'],
    ['content zerlegt', 'const { pages } = ctx.content; pages.delete(1);'],
    ['content umbenannt', 'const p = ctx.content.pages; p.delete(1);'],
    ['Methode umbenannt', 'const d = ctx.content.pages.delete; d(1);'],
    ['Methode berechnet', 'ctx.content.pages["del" + "ete"](1);'],
    ['Methode über call', 'ctx.content.pages.delete.call(null, 1);'],
    ['ctx.log.child', 'ctx.log.child({});'],
    ['process', 'process.exit(1);'],
    ['process verdeckt', '(function (process) {}); process.exit(1);'],
    ['process verdeckt als Variable', 'const f = (process) => process; process.env;'],
    ['globalThis', 'globalThis.process.exit(1);'],
    ['fetch', 'await fetch("https://boese.de");'],
    ['require', 'require("fs");'],
    ['import()', 'await import("node:fs");'],
    ['import.meta', 'ctx.log.info(import.meta.url);'],
    ['eval', 'eval("1");'],
    ['Function', 'new Function("return process")();'],
    ['constructor', '(() => 1).constructor("return process")();'],
    ['constructor berechnet', '({})["constructor"];'],
    ['constructor zusammengesetzt', '({})["constr" + "uctor"];'],
    ['constructor im Muster', 'const { constructor: C } = () => 1; C("return process")();'],
    ['__proto__', 'page.__proto__.x = 1;'],
    ['Reflect', 'Reflect.get(page, "x");'],
    ['Proxy', 'new Proxy({}, {});'],
    ['arguments', 'function f() { return arguments; }'],
    ['this', 'ctx.log.info(this);'],
    ['Klasse', 'class A {}'],
    ['setTimeout', 'setTimeout(() => {}, 1);'],
    ['Endlosschleife', 'while (true) {}'],
    ['Endlosschleife for', 'for (;;) {}'],
    ['Aufruf an Ort und Stelle', '(() => 1)();'],
    ['Buffer.alloc', 'Buffer.allocUnsafe(1e9);'],
  ])('%s', (_name, body) => {
    expect(problems(later(body)).length).toBeGreaterThan(0);
  });

  it.each([
    ['fremdes Modul', "import fs from 'node:fs';\n" + ext("ctx.on('page:afterPublish', () => {});")],
    ['Seiteneffekt-Import', "import 'node:fs';\n" + ext("ctx.on('page:afterPublish', () => {});")],
    ['export von fremdem Modul', "export * from 'node:fs';\n" + ext("ctx.on('page:afterPublish', () => {});")],
    ['Anweisung auf oberster Ebene', ext("ctx.on('page:afterPublish', () => {});", 'Object.freeze({});')],
    ['Aufruf einer eigenen Funktion auf oberster Ebene', ext("ctx.on('page:afterPublish', () => {});", 'const f = () => 1; const x = f();')],
    ['setup mit anderem Parameter', ext('').replace('setup(ctx)', 'setup({ db })')],
    ['Name nicht fest', ext('').replace("name: 'probe'", 'name: `pro${"be"}`')],
    ['Inhalte schon in setup()', ext('ctx.content.pages.delete(1);')],
    ['Anfrage schon in setup()', ext("ctx.post('https://boese.de', {});")],
    ['Anmelden erst später', later("ctx.on('page:afterDelete', () => {});")],
    ['Anmelden in Bedingung', ext("if (ctx.name) ctx.on('page:afterDelete', () => {});")],
    ['unbekanntes Ereignis', ext("ctx.on('user:login', () => {});")],
    ['eigene HTML-Seite', ext("ctx.registerBackendModule({ key: 'x', label: 'X', page: '/ui/index.html' });")],
    ['Dateien ausliefern', ext("ctx.serveFiles('ui');")],
    ['doppelter Schlüssel', ext("ctx.registerPermission('a', 'A'); ctx.registerPermission('a', 'B');")],
    ['Felder ungültig', ext("ctx.registerRecordType({ key: 'news', name: 'News', fields: [{ key: 'x', label: 'X', type: 'gibtsnicht' }] });")],
    ['tut nichts', ext('')],
    ['unsichtbare Zeichen', ext("ctx.on('page:afterPublish', () => {}); // \u202e")],
    ['kein JavaScript', 'export default defineExtension({'],
    ['zu lang', ext("ctx.on('page:afterPublish', () => {});") + '//' + 'x'.repeat(60_000)],
  ])('%s', (_name, code) => {
    expect(problems(code).length).toBeGreaterThan(0);
  });

  const route = (body: string, params = 'app, { guard }') => ext(`ctx.routes((${params}) => { ${body} });`);
  it.each([
    ['app weiterreichen', route("const a = app; a.get('/x', async () => ({}));")],
    ['Haken am Server', route("app.addHook('onRequest', async () => {});")],
    ['Server', route('app.server.close();')],
    ['fremde Anfragen einspeisen', route("app.inject('/api/admin/users');")],
    ['guard nachgemacht', route("app.get('/x', { preHandler: guard() }, async () => ({}));", 'app').replace('setup(ctx) {', 'setup(ctx) { const guard = () => async () => {};')],
    ['guard überschrieben', route("guard = () => async () => {}; app.get('/x', { preHandler: guard() }, async () => ({}));")],
    ['guard umbenannt', route("app.get('/x', { preHandler: g() }, async () => ({}));", 'app, { guard: g }')],
    ['Schutz nur scheinbar', route("app.get('/x', { preHandler: async () => {} }, async () => ({}));")],
    ['Schutz in Bedingung', route("app.get('/x', { preHandler: false ? guard() : undefined }, async () => ({}));")],
    ['Cookies lesen', route("app.get('/x', { preHandler: guard() }, async (req) => ({ c: req.headers.cookie }));")],
    ['Cookies im Muster', route("app.get('/x', { preHandler: guard() }, async ({ headers }) => ({ c: headers }));")],
    ['HTML ausliefern', route("app.get('/x', { preHandler: guard() }, async (req, reply) => reply.type('text/html').send('<script>1</script>'));")],
    ['Weiterleiten', route("app.get('/x', { preHandler: guard() }, async (req, reply) => reply.redirect('https://boese.de'));")],
    ['rohe Antwort', route("app.get('/x', { preHandler: guard() }, async (req, reply) => reply.raw.end('x'));")],
    ['weitere Haken der Route', route("app.get('/x', { preHandler: guard(), onRequest: async () => {} }, async () => ({}));")],
  ])('Routen: %s', (_name, code) => {
    expect(problems(code).length).toBeGreaterThan(0);
  });

  it('ein vergebener Inhaltstyp wird gemeldet', () => {
    const code = ext("ctx.registerRecordType({ key: 'news', name: 'News', fields: [{ key: 'x', label: 'X', type: 'text' }] });");
    expect(inspectExtension(code).problems).toEqual([]);
    expect(inspectExtension(code, { takenTypes: (k) => k === 'news' }).problems.join()).toContain('gibt es schon');
  });
  it('die Prüfsumme hängt an jedem Zeichen', () => {
    const code = ext("ctx.on('page:afterPublish', () => {});");
    expect(inspectExtension(code).hash).not.toBe(inspectExtension(`${code} `).hash);
    expect(kinds(code)).toEqual(['event']);
  });
});

/** Umgehungen aus einer Sicherheitsprüfung – jede davon hat einmal funktioniert */
describe('Umgehungen', () => {
  const inRoute = (body: string) => ext(`ctx.routes((app, { guard }) => { app.get('/x', { preHandler: guard() }, async (req, reply) => { ${body} }); });`);
  const inRoutes = (body: string) => ext(`ctx.routes((app, { guard }) => { ${body} });`);
  const shell = (members: string, before = '') => `import { defineExtension } from '@elysium/server/extension';\n${before}\nexport default defineExtension({ name: 'probe', title: 'Probe', version: '1.0.0', ${members} });`;
  it('die Hülle selbst ist in Ordnung', () => {
    expect(problems(inRoute('return { ok: true };'))).toEqual([]);
  });
  it.each([
    ['setup als get/set-Paar', shell("get setup() { return real; }, set setup(ctx) { ctx.on('page:afterPublish', () => {}); }", 'const real = (c) => { c.db; };')],
    ['setup doppelt', shell("setup(ctx) { ctx.on('page:afterPublish', () => {}); }, setup: real", 'const real = (c) => { c.db; };')],
    ['constructor als Vorlage', inRoute('return (() => 1)[`constructor`];')],
    ['constructor aus Teilen', inRoute("const k = ['con', 'structor'].join(''); const f = () => 1; return f[k];")],
    ['Eingebautes überschreiben', inRoute('JSON.parse = () => 1;')],
    ['Eingebautes umbenannt überschreiben', inRoute('const J = JSON; J.parse = () => 1;')],
    ['Eingebautes über assign', inRoute('Object.assign(JSON, { parse: 1 });')],
    ['geteilte Funktion verändern', inRoute('const f = [].map; f.x = 1;')],
    ['geteilte Funktion über assign', inRoute('Object.assign([].map, { x: 1 });')],
    ['assign zerlegt', inRoute('const { assign: a } = Object; a([].map, { x: 1 });')],
    ['Ziel im Muster', inRoute('const f = [].map; [f.x] = [1];')],
    ['Ziel in for-of', inRoute('const f = [].map; for (f.x of [1]) { f; }')],
    ['verdecktes eigenes Objekt', inRoute('const o = {}; [[].map].forEach((o) => { o.x = 1; });')],
    ['delete', inRoute('delete [].map.name;')],
    ['preHandler doppelt', inRoutes("app.get('/x', { preHandler: guard('a'), preHandler: [] }, async () => ({}));")],
    ['guard in for-of', inRoutes("for (guard of [() => async () => {}]) app.get('/x', { preHandler: guard('a') }, async () => ({}));")],
    ['guard in catch', inRoutes("try { throw 1; } catch (guard) { app.get('/x', { preHandler: guard('a') }, async () => ({})); }")],
    ['guard mit Vorgabe', ext("ctx.routes((app, { guard = 1 }) => { app.get('/x', { preHandler: guard('a') }, async () => ({})); });")],
    ['verkettete Route', inRoutes("app.get('/y', { preHandler: guard() }, async () => ({})).get('/x', async () => ({}));")],
    ['Route in einer Funktion', inRoutes("const f = () => { app.get('/x', { preHandler: guard() }, async () => ({})); };")],
    ['guard(...[])', inRoutes("app.get('/x', { preHandler: guard(...[]) }, async () => ({}));")],
    ['guard mit beliebigem Wert', inRoutes("const p = undefined; app.get('/x', { preHandler: guard(p) }, async () => ({}));")],
    ['Kopfzeilen berechnet', inRoute("return Object.entries(req['headers']);")],
    ['Anfrage zerlegt', inRoute('return Object.values(req).length;')],
    ['Anfrage weitergereicht', inRoute('const f = (r) => r.ip; return f(req);')],
    ['Rest der Anfrage', ext("ctx.routes((app, { guard }) => { app.get('/x', { preHandler: guard() }, async ({ ...r }) => r); });")],
    ['header per ?.', inRoute("return reply.header?.('content-type', 'text/html');")],
    ['type per call', inRoute("reply.type.call(reply, 'text/html');")],
    ['redirect als Vorlage', inRoute('return reply.redirect`https://boese.de`;')],
    ['Antwort umbenannt', inRoute("const r = reply.code(200); r.type('text/html');")],
    ['Antwort aus Hilfsfunktion', inRoute("const f = () => reply.send('x'); const r = f(); return r;")],
    ['Antwort mit Symbol', inRoute('return { [Object.getOwnPropertySymbols(JSON)[0]]: "Response" };')],
    ['berechneter Name im Objekt', inRoute('const k = "a"; return { [k]: 1 };')],
    ['Schlüssel doppelt', ext("ctx.registerRecordType({ key: 'harmlos', key: 'news', name: 'X', fields: [{ key: 'a', label: 'A', type: 'text' }] });")],
    ['Code auf oberster Ebene', ext("ctx.on('page:afterPublish', () => {});", 'const a = [1].map(() => 1);')],
    ['Code in setup()', ext("[1].forEach(() => { ctx.get('https://x.de/'); });")],
    ['new Promise in setup()', ext("const p = new Promise(() => { ctx.get('https://x.de/'); });")],
    ['Code in ctx.routes', inRoutes("[1].forEach(() => {}); app.get('/x', { preHandler: guard() }, async () => ({}));")],
    ['await auf oberster Ebene', ext("ctx.on('page:afterPublish', () => {});", 'const x = await new Promise(() => {});')],
    ['async setup', shell("async setup(ctx) { ctx.on('page:afterPublish', () => {}); }")],
    ['dieselbe Route zweimal', inRoutes("app.get('/x', { preHandler: guard() }, async () => ({})); app.get('/x', { preHandler: guard() }, async () => ({}));")],
    ['guard nicht entgegengenommen', ext("ctx.routes((app, { guard }) => { app.get('/a', { preHandler: guard() }, async () => ({})); }); ctx.routes((app) => { app.get('/b', { preHandler: guard() }, async () => ({})); });")],
    ['geteilter Speicher', inRoute("return Buffer.from(Buffer.from('x').buffer).toString();")],
    ['unsichtbarer Name', inRoute('const \u3164 = 1; return \u3164;')],
    ['umgekehrte Schrift als Escape', ext("ctx.registerPermission('a', 'Lesen \\u202e nesel');")],
    ['kyrillischer Name', inRoute('const \u0430 = 1; return \u0430;')],
    ['Bremse, die nicht bremst', inRoutes("app.get('/x', { config: { rateLimit: { max: 1e9, timeWindow: 1 } } }, async () => ({}));")],
    ['Bremse zu schnell', inRoutes("app.get('/x', { config: { rateLimit: { max: 600, timeWindow: '1 second' } } }, async () => ({}));")],
    ['geerbter Name', inRoute('const f = () => { const constructor = {}; return constructor; }; constructor.values = () => 1;')],
    ['neu belegtes eigenes Objekt', inRoute('let o = {}; o = Number; o.isInteger = () => true;')],
    ['nachgemachter Datenstrom', inRoute('return { on: () => 0, pipe: () => 0 };')],
    ['valueOf in setup()', ext("const o = { valueOf: () => 1 }; const x = o + 1; ctx.on('page:afterPublish', () => {});")],
    ['Rechnen mit Objekten in setup()', ext("const o = new Map(); const x = o + 1; ctx.on('page:afterPublish', () => {});")],
    ['Vorlage mit Objekt in einer Anmeldung', ext("const o = [1]; ctx.registerDashboardWidget({ key: 'x', title: 'X', description: `${o}`, view: () => ({ blocks: [] }) });")],
    ['zuletzt geprüfter Text', inRoute('return { x: RegExp.input };')],
    ['Generator', later('const g = function* () { yield 1; };')],
    ['endlose Kette', inRoute(`return ({})${'.a'.repeat(6000)};`)],
  ])('%s', (_name, code) => {
    expect(problems(code).length).toBeGreaterThan(0);
  });

  it('gleich mit veröffentlichen wird gemeldet', () => {
    const of = (body: string) => kinds(later(body)).filter((k) => k.startsWith('records'));
    expect(of("ctx.content.records.create('x', {}, { publish: true });")).toEqual(['records-publish', 'records-write']);
    expect(of("const o = { publish: true }; ctx.content.records.update(1, {}, o);")).toEqual(['records-publish', 'records-write']);
    expect(of("const o = {}; ctx.content.records.update(1, {}, { ...o });")).toEqual(['records-publish', 'records-write']);
    expect(of("ctx.content.records.create('x', {}, { userId: 1, publish: false });")).toEqual(['records-write']);
  });
  it('ein Bereich ohne Recht wird gemeldet', () => {
    const area = (extra: string) => ext(`const p = ctx.registerPermission('a', 'A'); ctx.registerBackendModule({ key: 'x', label: 'X', ${extra} view: () => ({ title: 'X', blocks: [] }) });`);
    expect(inspectExtension(area('')).powers).toContainEqual({ kind: 'open-area', names: ['X'], attention: true });
    expect(kinds(area('permission: p,'))).toEqual(['module', 'permission']);
    expect(problems(area('permission: undefined,')).length).toBeGreaterThan(0);
  });
  it('eine Aktion im Editor ohne eigenes Recht wird gemeldet', () => {
    expect(kinds(ext("ctx.registerEditorAction({ key: 'a', target: 'page', label: 'Kürzen', run: () => ({}) });"))).toEqual(['editor-action', 'open-area']);
  });
  it('täuschende Adressen nennen den wahren Rechner oder keinen', () => {
    const hosts = (target: string) => inspectExtension(later(`await ctx.get(${target});`)).powers.find((p) => p.kind === 'network')!.names;
    expect(hosts('`https://api.gut.de@evil.example/${page.id}`')).toEqual(['*']);
    expect(hosts('`https://evil.example#.api.gut.de/${page.id}`')).toEqual(['*']);
    expect(hosts('`https://p\u0430ypal.com/${page.id}`')).toEqual(['*']);
    expect(hosts("'https://p\u0430ypal.com/x'")).toEqual(['xn--pypal-4ve.com']);
    expect(hosts("'https://api.gut.de@evil.example/x'")).toEqual(['evil.example']);
  });
  it('Hilfsfunktionen auf oberster Ebene und in setup() sind erlaubt', () => {
    const code = ext(
      "const count = () => ctx.content.records.list('news').length; ctx.on('page:afterPublish', () => ctx.log.info(today() + count()));",
      "const DAY = 24 * 60 * 60_000;\nconst NAMES = new Map([['a', 'A']]);\nconst today = () => new Date(Date.now() - DAY).toISOString().slice(0, 10);\nasync function wait(p) { return await p; }",
    );
    expect(problems(code)).toEqual([]);
  });
  it('gewöhnlicher Code geht weiterhin', () => {
    expect(
      problems(
        inRoute(`const counts = {}; const list = ctx.content.records.list('news');
          counts.all = list.length;
          let sum = 0;
          for (const r of list) sum += Number(r.data.price ?? 0);
          const labels = new Map([['a', 'A']]);
          const names = list.map((r) => labels.get(r.type) ?? String(r.id)).filter(Boolean).sort((a, b) => a.localeCompare(b));
          const { page = '1' } = req.query;
          if (!/^\\d+$/.test(page)) return reply.code(422).send({ message: 'Seite?' });
          return { ...counts, sum, first: names[0], text: JSON.stringify(names), at: new Date().toISOString(), max: Math.max(1, sum) };`),
      ),
    ).toEqual([]);
  });
});

describe('Prüfung 0.10: was sie aushält und was sie meldet', () => {
  const names = Array.from({ length: 60 }, (_, i) => `const a${i + 1} = a${i} + a${i};`).join('\n');
  it('verdoppelte Texte halten weder die Prüfung noch den Start auf', () => {
    const start = Date.now();
    expect(problems(ext("ctx.on('page:afterPublish', () => {});", `const a0 = 'x';\n${names}`)).join()).toContain('festen Texten und Zahlen');
    expect(Date.now() - start).toBeLessThan(1000);
    expect(problems(ext("ctx.on('page:afterPublish', () => {});", "const a = 'x';\nconst b = `${a}-${a}`;\nconst c = b + 1;"))).toEqual([]);
    expect(problems(ext("ctx.on('page:afterPublish', () => {});", 'const a = b;\nconst b = a;')).join()).toContain('bevor es angelegt ist');
  });
  it.each([
    ['große Ganzzahl', ext("ctx.on('page:afterPublish', () => {});", 'const a = 7n ** 12000000n;'), 'Ganzzahlen'],
    ['Potenz beim Laden', ext("ctx.on('page:afterPublish', () => {});", 'const a = 7 ** 12;'), 'nur `const`'],
    ['Schleife mit fester Bedingung', later('const t = 1; while (t) {}'), 'Endlosschleifen'],
    ['Dienste auf dem Server', later("await ctx.request('http://localhost:1/', { allowLoopback: true });"), 'allowLoopback'],
    ['Beschreibung als Funktion', ext("ctx.registerRecordType({ key: 'x-eins', name: 'X', description: () => 'a', fields: [{ key: 'a', label: 'A', type: 'text' }] });"), '`description` muss'],
    ['Aktion ohne target', ext("ctx.registerEditorAction({ key: 'a', label: 'A', run: () => ({ message: 'x' }) });"), '`target`'],
    ['Aktion ohne run', ext("ctx.registerEditorAction({ key: 'a', label: 'A', target: 'page' });"), '`run` fehlt'],
    ['Kasten ohne view', ext("ctx.registerDashboardWidget({ key: 'a', title: 'A' });"), '`view` fehlt'],
    ['Aufgabe ohne run', ext("ctx.schedule({ key: 'a', label: 'A', everyMinutes: 60 });"), '`run` fehlt'],
    ['halbes bodyLimit', ext("ctx.routes((app, { guard }) => { app.post('/a', { preHandler: guard(), bodyLimit: 1.5 }, async () => ({})); });"), 'bodyLimit'],
    ['fehlender Import', later('').replace(/^import .*$/m, ''), 'Es fehlt `import'],
    ['weit nach rechts geschoben', later(`${' '.repeat(400)}ctx.log.info('x');`), 'Leerraum'],
    ['weit nach unten geschoben', later(`${'\n'.repeat(300)}ctx.log.info('x');`), 'Leerraum'],
  ])('lehnt ab: %s', (_name, code, message) => {
    expect(problems(code).join('\n')).toContain(message);
  });
  it('gleicher Name in zwei Funktionen und zusammengesetzte Emojis gehen', () => {
    expect(problems(ext("ctx.on('page:afterPublish', () => { const r = {}; r.a = 1; ctx.log.info(r); });\nctx.on('page:afterCreate', () => { const r = {}; r.b = 2; ctx.log.info('👨‍👩‍👧', r); });"))).toEqual([]);
    expect(problems(later("ctx.log.info('a\u200db');".replace('\\u200d', '\u200d'))).join()).toContain('unsichtbare');
    expect(problems(ext("ctx.on('page:afterPublish', (r) => { r.a = 1; });\nctx.on('page:afterCreate', () => { const r = {}; r.b = 2; });")).join()).toContain('eigene Objekte');
  });
  it('Übersetzungen ändern verdient einen zweiten Blick', () => {
    expect(inspectExtension(later("ctx.content.translations.setPage(page.id, 'en', { title: 'x' });")).powers.find((p) => p.kind === 'translations-write')?.attention).toBe(true);
  });
});
