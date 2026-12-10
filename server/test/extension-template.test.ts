import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { emptyDraft, generateExtension, validateDraft, type ExtensionDraft } from '../src/extensions/template';

/**
 * Der Baukasten im Backend erzeugt Code – hier wird er wirklich als Extension geladen und benutzt.
 * (Der Ordner liegt im Repo, damit `@elysium/server/extension` wie bei echten Extensions auflösbar ist.)
 */
let t: TestApp | undefined;
let dir: string | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

async function load(draft: ExtensionDraft) {
  expect(validateDraft(draft)).toEqual({});
  dir = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-ext-'));
  fs.mkdirSync(path.join(dir, draft.name));
  fs.writeFileSync(path.join(dir, draft.name, 'index.ts'), generateExtension(draft));
  t = await createTestApp({ config: { extensionsDir: dir } });
  const api = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => t!.req({ method, url, payload: payload as object, cookie: t!.token });
  const list = (await api('GET', '/api/admin/extensions')).json() as { name: string; error: string | null; events: string[]; hasRoutes: boolean; contentTypes: { key: string }[]; permissions: string[]; settingsFields: { key: string }[] }[];
  return { api, ext: list.find((e) => e.name === draft.name)! };
}

describe('Extension-Baukasten', () => {
  it('erzeugt mit allen Bausteinen eine Extension, die der Server lädt und die funktioniert', async () => {
    const draft: ExtensionDraft = {
      ...emptyDraft(),
      name: 'newsletter-sync',
      title: "Newsletter 'Sync'",
      description: 'Meldet neue Seiten\nan den Newsletter. */ console.log(1) /*',
      author: 'Team "Web"',
      events: ['page:afterPublish', 'element:afterSave', 'media:afterUpload'],
      transform: { enabled: true, key: 'newsletter' },
      contentType: {
        enabled: true,
        key: 'anmeldung',
        name: 'Newsletter-Anmeldung',
        group: 'Formulare',
        fields: [
          { key: 'headline', label: "Überschrift mit 'Zitat'", type: 'text', required: true, maxLength: 80 },
          { key: 'liste', label: 'Liste', type: 'select', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
          { key: 'punkte', label: 'Punkte', type: 'repeater', fields: [{ key: 'text', label: 'Text', type: 'text' }] },
        ],
      },
      settings: { enabled: true, fields: [{ key: 'apiKey', label: 'API-Schlüssel', type: 'text', secret: true }, { key: 'max', label: 'Maximum', type: 'number', min: 1, max: 10 }] },
      route: { enabled: true, path: '/status', protected: true, permissionLabel: 'Newsletter-Status ansehen' },
    };
    const { api, ext } = await load(draft);
    expect(ext, 'Extension wurde gefunden').toBeTruthy();
    expect(ext.error).toBeNull();
    expect(ext.events).toEqual(expect.arrayContaining(['page:afterPublish', 'element:afterSave', 'media:afterUpload', 'delivery:page']));
    expect(ext.contentTypes).toEqual([{ key: 'anmeldung', name: 'Newsletter-Anmeldung' }]);
    expect(ext.permissions).toEqual(['ext.newsletter-sync.use']);
    expect(ext.settingsFields.map((f) => f.key)).toEqual(['apiKey', 'max']);
    expect(ext.hasRoutes).toBe(true);

    // Einschalten und benutzen
    expect((await api('POST', '/api/admin/extensions/newsletter-sync/enable')).statusCode).toBe(200);
    expect((await api('PUT', '/api/admin/extensions/newsletter-sync/settings', { apiKey: 'geheim', max: 5 })).statusCode).toBe(200);
    const route = await api('GET', '/api/ext/newsletter-sync/status');
    expect(route.statusCode, route.body).toBe(200);
    expect(route.json()).toEqual({ ok: true, extension: 'newsletter-sync' });
    expect((await t!.app.inject({ method: 'GET', url: '/api/ext/newsletter-sync/status' })).statusCode).toBe(401);

    const page = (await api('POST', '/api/admin/pages', { title: 'Start' })).json() as { id: number };
    const el = await api('POST', `/api/admin/pages/${page.id}/elements`, { type: 'anmeldung', data: { headline: 'Hallo', liste: 'a', punkte: [{ text: 'eins' }] } });
    expect(el.statusCode, el.body).toBe(200);
    expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);
    const delivered = (await t!.app.inject({ method: 'GET', url: '/page/start' })).json() as { page: { newsletter: unknown; elements: { type: string }[] } };
    expect(delivered.page.newsletter).toEqual({ elements: 1, preview: false });
    expect(delivered.page.elements[0]!.type).toBe('anmeldung');
  });

  it('erzeugt auch ganz ohne Bausteine und mit öffentlicher Route gültigen Code', async () => {
    const { ext } = await load({ ...emptyDraft(), name: 'leer', title: 'Leer' });
    expect(ext.error).toBeNull();
    await t!.close();
    t = undefined;
    fs.rmSync(dir!, { recursive: true, force: true });

    const { api, ext: open } = await load({ ...emptyDraft(), name: 'offen', title: 'Offen', route: { enabled: true, path: '/hallo', protected: false, permissionLabel: '' } });
    expect(open.error).toBeNull();
    await api('POST', '/api/admin/extensions/offen/enable');
    expect((await t!.app.inject({ method: 'GET', url: '/api/ext/offen/hallo' })).statusCode).toBe(200);
  });

  it('eigener Bereich mit eigenen Datensätzen: nach dem Laden sofort benutzbar', async () => {
    const draft: ExtensionDraft = {
      ...emptyDraft(),
      name: 'news',
      title: 'News',
      description: 'Hier kann man News-Datensätze erstellen',
      records: { ...emptyDraft().records, enabled: true, key: 'news', name: 'News' },
      module: { enabled: true, key: 'uebersicht', label: 'News' },
      guard: { enabled: true },
      task: { enabled: true, everyMinutes: 15 },
    };
    const { api, ext } = await load(draft);
    expect(ext.error).toBeNull();
    await api('POST', '/api/admin/extensions/news/enable');

    // Menüpunkt + Ansicht
    expect((await api('GET', '/api/admin/modules')).json()).toEqual([{ extension: 'news', extensionTitle: 'News', key: 'uebersicht', label: 'News', icon: 'PuzzlePiece' }]);
    const view = (await api('GET', '/api/admin/modules/news/uebersicht')).json() as { view: { blocks: { type: string }[] } };
    expect(view.view.blocks.map((b) => b.type)).toEqual(['stats', 'table', 'form']);

    // Eintrag über das Formular des Bereichs anlegen → ist ein veröffentlichter Datensatz
    const added = await t!.req({ method: 'POST', url: '/api/admin/modules/news/uebersicht/actions/anlegen', cookie: t!.token, payload: { values: { titel: 'Erste Meldung', text: 'Hallo' } } });
    expect(added.statusCode, added.body).toBe(200);
    expect(added.json().view.blocks[1].rows).toEqual([{ id: added.json().view.blocks[1].rows[0].id, titel: 'Erste Meldung', text: 'Hallo' }]);
    expect((await t!.app.inject({ method: 'GET', url: '/api/delivery/records/news' })).json().items[0].data.titel).toBe('Erste Meldung');
    expect(((await api('GET', '/api/admin/record-types')).json() as { key: string }[]).map((x) => x.key)).toContain('news');

    // „Löschen“ nimmt nur Einträge dieses Bereichs an – die Kennung kommt vom Browser und könnte auf einen fremden Datensatz zeigen
    await api('POST', '/api/admin/content-types', { key: 'team', name: 'Team', kind: 'record', fields: [{ key: 'name', label: 'Name', type: 'text' }] });
    const foreign = (await api('POST', '/api/admin/records', { type: 'team', data: { name: 'Ada' } })).json() as { id: number };
    expect(foreign.id).toBeGreaterThan(0);
    const exists = (id: number) => !!t!.ctx.db.prepare('SELECT 1 FROM records WHERE id = ?').get(id);
    const act = (row: unknown) => t!.req({ method: 'POST', url: '/api/admin/modules/news/uebersicht/actions/loeschen', cookie: t!.token, payload: { row } });
    const refused = await act(foreign.id);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(exists(foreign.id)).toBe(true);
    expect((await act(999_999)).statusCode).toBe(422);
    const own = added.json().view.blocks[1].rows[0].id as number;
    expect((await act(own)).statusCode).toBe(200);
    expect(exists(own)).toBe(false);

    // Regelmäßige Aufgabe ist eingerichtet und läuft auf Knopfdruck
    const ran = await api('POST', '/api/admin/extensions/news/tasks/aufgabe/run');
    expect(ran.json()).toMatchObject({ lastOk: true, everyMinutes: 15 });
  });

  it('weist ungültige Angaben zurück', () => {
    const bad = validateDraft({
      ...emptyDraft(),
      name: 'Mit Leerzeichen',
      title: '',
      version: 'eins',
      transform: { enabled: true, key: 'mit-bindestrich' },
      contentType: { enabled: true, key: 'Groß', name: '', group: '', fields: [] },
      settings: { enabled: true, fields: [{ key: 'liste', label: 'L', type: 'repeater', fields: [{ key: 't', label: 'T', type: 'text', secret: true }] }] },
      route: { enabled: true, path: 'ohne-slash', protected: true, permissionLabel: '' },
    });
    expect(Object.keys(bad).sort()).toEqual(['contentTypeFields', 'contentTypeKey', 'contentTypeName', 'name', 'routePath', 'routePermission', 'settingsFields', 'title', 'transformKey', 'version']);
  });
});

describe('Extension auf dem Server anlegen', () => {
  const draft = (over: Partial<ExtensionDraft> = {}): ExtensionDraft => ({
    ...emptyDraft(),
    name: 'angelegt',
    title: 'Angelegt',
    events: ['page:afterPublish'],
    route: { enabled: true, path: '/status', protected: true, permissionLabel: 'Status ansehen' },
    ...over,
  });
  async function app(config: object = {}) {
    dir = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-ext-'));
    t = await createTestApp({ config: { extensionsDir: dir, ...config } });
    return (method: 'GET' | 'POST', url: string, payload?: unknown, cookie = t!.token) => t!.req({ method, url, payload: payload as object, cookie });
  }

  it('legt Ordner und index.ts an – und nach dem Neustart lädt der Server die Extension', async () => {
    // Dieselbe Datenbank über den „Neustart“ hinweg (liegt neben dem Extension-Ordner und wird mit ihm aufgeräumt)
    const data = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-data-'));
    const db = { dataDir: data, dbFile: path.join(data, 'test.sqlite'), uploadsDir: path.join(data, 'uploads') };
    const api = await app(db);
    expect((await api('GET', '/api/admin/extensions/scaffold')).json()).toMatchObject({ allowed: true });
    const res = await api('POST', '/api/admin/extensions/scaffold', draft());
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ path: 'extensions/angelegt/index.ts', restart: true });
    const file = path.join(dir!, 'angelegt', 'index.ts');
    // Auf der Platte steht genau die Vorlage – vom Server erzeugt, nicht vom Client geschickt
    expect(fs.readFileSync(file, 'utf8')).toBe(generateExtension(draft()));

    // Nichts wird überschrieben
    const again = await api('POST', '/api/admin/extensions/scaffold', draft({ title: 'Anders' }));
    expect(again.statusCode, again.body).toBe(409);
    expect(fs.readFileSync(file, 'utf8')).toContain("title: 'Angelegt'");

    // „Neustart“: eine neue Instanz mit demselben Ordner findet und lädt sie
    const keep = dir!;
    const session = t!.token;
    await t!.close();
    try {
      t = await createTestApp({ install: false, config: { extensionsDir: keep, ...db } });
      const list = (await t.req({ method: 'GET', url: '/api/admin/extensions', cookie: session })).json() as { name: string; error: string | null; hasRoutes: boolean; enabled: boolean }[];
      // … und sie ist ohne weiteren Handgriff eingeschaltet: die Route antwortet sofort
      expect(list.find((e) => e.name === 'angelegt')).toMatchObject({ error: null, hasRoutes: true, enabled: true });
      expect((await t.req({ method: 'GET', url: '/api/ext/angelegt/status', cookie: session })).statusCode).toBe(200);
    } finally {
      await t!.close();
      t = undefined;
      fs.rmSync(data, { recursive: true, force: true });
    }
  });

  it('nimmt nur geprüfte Angaben an und schreibt nie außerhalb des Extension-Ordners', async () => {
    const api = await app();
    for (const name of ['../boese', 'a/b', '..', 'Mit Leerzeichen', 'x', '']) {
      const res = await api('POST', '/api/admin/extensions/scaffold', draft({ name }));
      expect(res.statusCode, `${name}: ${res.body}`).toBe(422);
    }
    // Versuch, eigenen Code einzuschleusen: landet nur als maskierter Text in Zeichenketten bzw. wird abgelehnt
    const inj = await api('POST', '/api/admin/extensions/scaffold', draft({ name: 'harmlos', title: "x', setup(){ process.exit(1) }, y: '", description: "*/ process.exit(1); /*\n${process.exit(1)}`" }));
    expect(inj.statusCode, inj.body).toBe(200);
    expect((await api('POST', '/api/admin/extensions/scaffold', draft({ name: 'boese-route', route: { enabled: true, path: "/x', async () => process.exit(1)); //", protected: false, permissionLabel: '' } }))).statusCode).toBe(422);
    expect((await api('POST', '/api/admin/extensions/scaffold', draft({ name: 'boese-feld', transform: { enabled: true, key: 'a: process.exit(1), b' } }))).statusCode).toBe(422);
    expect(fs.readdirSync(dir!).sort()).toEqual(['harmlos']);
    expect(fs.readdirSync(path.dirname(dir!)).filter((f) => f === 'boese')).toEqual([]);

    // Die Datei mit den „bösen“ Texten ist gültiger, harmloser Code: Der Server lädt sie ohne Fehler (und läuft weiter)
    const keep = dir!;
    await t!.close();
    t = await createTestApp({ config: { extensionsDir: keep } });
    const list = (await t.req({ method: 'GET', url: '/api/admin/extensions', cookie: t.token })).json() as { name: string; title: string; error: string | null }[];
    expect(list.find((e) => e.name === 'harmlos')).toMatchObject({ error: null, title: "x', setup(){ process.exit(1) }, y: '" });
  });

  it('ist Administratoren vorbehalten und in Produktion nur auf ausdrücklichen Wunsch möglich', async () => {
    const api = await app();
    const role = (await api('POST', '/api/admin/roles', { name: 'Ext', permissions: ['extensions.manage'] })).json() as { id: number };
    await api('POST', '/api/admin/users', { name: 'E', email: 'e@example.com', password: 'auch-geheim-456', roleIds: [role.id] });
    const cookie = await t!.login('e@example.com', 'auch-geheim-456');
    expect((await api('POST', '/api/admin/extensions/scaffold', draft(), cookie)).statusCode).toBe(403);
    expect((await t!.app.inject({ method: 'POST', url: '/api/admin/extensions/scaffold', headers: { 'x-requested-with': 'elysium' }, payload: draft() })).statusCode).toBe(401);
    expect(fs.readdirSync(dir!)).toEqual([]);

    await t!.close();
    fs.rmSync(dir!, { recursive: true, force: true });
    const prod = await app({ allowScaffold: false });
    expect((await prod('GET', '/api/admin/extensions/scaffold')).json()).toMatchObject({ allowed: false });
    expect((await prod('POST', '/api/admin/extensions/scaffold', draft())).statusCode).toBe(403);
    expect(fs.readdirSync(dir!)).toEqual([]);
  });
});

describe('Extension deinstallieren', () => {
  const draft: ExtensionDraft = {
    ...emptyDraft(),
    name: 'weg-damit',
    title: 'Weg damit',
    records: { ...emptyDraft().records, enabled: true, key: 'weg-damit', name: 'Einträge' },
    module: { enabled: true, key: 'uebersicht', label: 'Weg damit' },
    route: { enabled: true, path: '/status', protected: true, permissionLabel: 'Status' },
  };

  it('nimmt sie sofort außer Betrieb und verschiebt den Ordner in den Papierkorb (Inhalte bleiben erhalten)', async () => {
    const { api } = await load(draft);
    await api('POST', '/api/admin/extensions/weg-damit/enable');
    const added = await t!.req({ method: 'POST', url: '/api/admin/modules/weg-damit/uebersicht/actions/anlegen', cookie: t!.token, payload: { values: { titel: 'Bleibt in der Datenbank' } } });
    expect(added.statusCode, added.body).toBe(200);
    // Die Liste nennt vorab, wie viele Inhalte betroffen sind (für die Rückfrage)
    const before = ((await api('GET', '/api/admin/extensions')).json() as { name: string; usage: { elements: number; records: number } }[]).find((e) => e.name === 'weg-damit')!;
    expect(before.usage).toEqual({ elements: 0, records: 1 });

    const res = await t!.req({ method: 'DELETE', url: '/api/admin/extensions/weg-damit', cookie: t!.token });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().trash).toMatch(/^extensions\/\.papierkorb\/weg-damit-\d{4}-/);
    expect(res.json().usage).toEqual({ elements: 0, records: 1 });

    // Ordner ist weg, liegt aber vollständig im Papierkorb
    expect(fs.existsSync(path.join(dir!, 'weg-damit'))).toBe(false);
    const trashed = fs.readdirSync(path.join(dir!, '.papierkorb'));
    expect(trashed).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir!, '.papierkorb', trashed[0]!, 'index.ts'), 'utf8')).toBe(generateExtension(draft));

    // Sofort außer Betrieb – ohne Neustart
    expect(((await api('GET', '/api/admin/extensions')).json() as { name: string }[]).map((e) => e.name)).not.toContain('weg-damit');
    expect((await api('GET', '/api/admin/modules')).json()).toEqual([]);
    expect((await api('GET', '/api/admin/modules/weg-damit/uebersicht')).statusCode).toBe(404);
    expect((await api('GET', '/api/ext/weg-damit/status')).statusCode).toBe(404);
    expect(((await api('GET', '/api/admin/record-types')).json() as { key: string }[]).map((x) => x.key)).not.toContain('weg-damit');
    expect((await t!.app.inject({ method: 'GET', url: '/api/delivery/records/weg-damit' })).statusCode).toBe(404);
    // Die Daten selbst sind noch da (kommen mit der Extension zurück)
    expect((t!.ctx.db.prepare("SELECT COUNT(*) AS c FROM records WHERE type_key = 'weg-damit'").get() as { c: number }).c).toBe(1);
    expect(t!.ctx.db.prepare("SELECT 1 FROM extensions WHERE name = 'weg-damit'").get()).toBeUndefined();

    // Nach einem Neustart wird der Papierkorb nicht als Extension geladen
    const keep = dir!;
    await t!.close();
    t = await createTestApp({ config: { extensionsDir: keep } });
    expect(((await t.req({ method: 'GET', url: '/api/admin/extensions', cookie: t.token })).json() as unknown[]).length).toBe(0);
    // Derselbe Name lässt sich wieder neu anlegen
    expect((await t.req({ method: 'POST', url: '/api/admin/extensions/scaffold', cookie: t.token, payload: draft })).statusCode).toBe(200);
  });

  it('ist Administratoren vorbehalten, in Produktion aus und fasst nichts außerhalb an', async () => {
    const { api } = await load(draft);
    const role = (await api('POST', '/api/admin/roles', { name: 'Ext', permissions: ['extensions.manage'] })).json() as { id: number };
    await api('POST', '/api/admin/users', { name: 'E', email: 'e@example.com', password: 'auch-geheim-456', roleIds: [role.id] });
    const cookie = await t!.login('e@example.com', 'auch-geheim-456');
    expect((await t!.req({ method: 'DELETE', url: '/api/admin/extensions/weg-damit', cookie })).statusCode).toBe(403);
    expect((await t!.app.inject({ method: 'DELETE', url: '/api/admin/extensions/weg-damit', headers: { 'x-requested-with': 'elysium' } })).statusCode).toBe(401);
    for (const name of ['..', '.papierkorb', '%2e%2e', 'gibt-es-nicht']) {
      const res = await t!.req({ method: 'DELETE', url: `/api/admin/extensions/${name}`, cookie: t!.token });
      expect([404, 422], name).toContain(res.statusCode);
    }
    expect(fs.existsSync(path.join(dir!, 'weg-damit', 'index.ts'))).toBe(true);

    // In Produktion (ohne ausdrückliche Freigabe) bleibt alles, wie es ist
    const keep = dir!;
    await t!.close();
    t = await createTestApp({ config: { extensionsDir: keep, allowScaffold: false } });
    expect((await t.req({ method: 'DELETE', url: '/api/admin/extensions/weg-damit', cookie: t.token })).statusCode).toBe(403);
    expect(fs.existsSync(path.join(keep, 'weg-damit', 'index.ts'))).toBe(true);
  });
});
