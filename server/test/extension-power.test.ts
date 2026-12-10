import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { defineExtension } from '../src/extensions/sdk';

/** Was Extensions im Backend können: eigene Bereiche, eigene Daten, Eingreifen vor dem Speichern, Aufgaben. */
let t: TestApp;
let dir: string | undefined;
afterEach(async () => {
  await t?.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = t.token) =>
  t.req({ method, url, payload: payload as object, cookie });
const text = (headline: string) => ({ headline, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] } });

let taskRuns = 0;
const newsletter = defineExtension({
  name: 'newsletter',
  title: 'Newsletter',
  version: '1.0.0',
  setup(ctx) {
    // Eigene Daten: ein Datensatz-Typ als Ablage
    ctx.registerRecordType({ key: 'abonnent', name: 'Abonnent', fields: [{ key: 'email', label: 'E-Mail', type: 'text', required: true, maxLength: 120 }, { key: 'aktiv', label: 'Aktiv', type: 'boolean' }] });
    const view = ctx.registerPermission('view', 'Abonnenten ansehen');

    // Eigener Bereich im Backend – ohne eine Zeile Frontend-Code
    ctx.registerBackendModule({
      key: 'abonnenten',
      label: 'Abonnenten',
      icon: 'Envelope',
      permission: view,
      view: ({ user }) => {
        const list = ctx.content.records.list('abonnent');
        return {
          title: 'Abonnenten',
          description: `Angemeldet als ${user.name}`,
          blocks: [
            { type: 'stats', items: [{ label: 'Gesamt', value: list.length }] },
            { type: 'table', columns: [{ key: 'email', label: 'E-Mail' }], rows: list.map((r) => ({ id: r.id, email: String(r.data.email) })), rowActions: [{ action: 'entfernen', label: 'Entfernen', danger: true }] },
            { type: 'form', action: 'anlegen', submitLabel: 'Hinzufügen', fields: [{ key: 'email', label: 'E-Mail', type: 'text', required: true }] },
            { type: 'actions', items: [{ action: 'kaputt', label: 'Kaputt' }] },
          ],
        };
      },
      actions: {
        anlegen: ({ values, user }) => {
          if (!String(values.email).includes('@')) throw ctx.reject('Das ist keine E-Mail-Adresse.');
          ctx.content.records.create('abonnent', { email: values.email, aktiv: true }, { publish: true, userId: user.id });
          return { message: 'Hinzugefügt' };
        },
        entfernen: ({ row }) => {
          ctx.content.records.delete(Number(row));
          return { message: 'Entfernt' };
        },
        kaputt: () => {
          throw new Error('interner Fehler mit Geheimnis');
        },
      },
    });

    // Vorher-Ereignisse: prüfen, verändern, ablehnen
    ctx.before('element:beforeSave', ({ data }) => {
      if (String(data.headline ?? '').includes('VERBOTEN')) throw ctx.reject('Dieses Wort ist nicht erlaubt.');
      if (typeof data.headline === 'string') return { ...data, headline: data.headline.trim().replace(/\s+/g, ' '), unbekannt: 'wird verworfen' };
    });
    ctx.before('record:beforeSave', ({ type, data }) => {
      if (type === 'abonnent' && String(data.email).endsWith('@spam.example')) throw ctx.reject('Diese Domain ist gesperrt.');
    });
    ctx.before('page:beforePublish', ({ page }) => {
      if (page.title.includes('Entwurf')) throw ctx.reject('Seiten mit „Entwurf“ im Titel werden nicht veröffentlicht.');
    });
    ctx.before('page:beforeDelete', ({ page }) => {
      if (page.title === 'Impressum') throw ctx.reject('Das Impressum darf nicht gelöscht werden.');
    });
    ctx.before('record:beforeDelete', ({ record }) => {
      if (record.data.email === 'chef@example.com') throw ctx.reject('Die Chefin bleibt im Verteiler.');
    });
    ctx.before('record:beforeUnpublish', ({ record }) => {
      if (record.data.email === 'chef@example.com') throw ctx.reject('Die Chefin bleibt aktiv.');
    });
    ctx.before('page:beforePublish', () => {
      throw new Error('Programmierfehler – darf die Redaktion nicht blockieren');
    });

    ctx.transform('delivery:navigation', (nav) => [...nav, { id: 0, title: 'Newsletter', path: '/newsletter', kind: 'page', children: [] }]);

    ctx.schedule({ key: 'versand', label: 'Versand', everyMinutes: 30, run: () => void taskRuns++ });
    ctx.schedule({
      key: 'defekt',
      label: 'Defekt',
      everyMinutes: 5,
      run: () => {
        throw new Error('SMTP nicht erreichbar');
      },
    });
  },
});

async function setup() {
  taskRuns = 0;
  t = await createTestApp({ extensions: [newsletter] });
  expect((await api('POST', '/api/admin/extensions/newsletter/enable')).statusCode).toBe(200);
}

describe('Eigene Bereiche im Backend', () => {
  it('zeigt den Menüpunkt, baut die Ansicht aus Bausteinen und führt Formulare und Knöpfe aus', async () => {
    await setup();
    expect((await api('GET', '/api/admin/modules')).json()).toEqual([{ extension: 'newsletter', extensionTitle: 'Newsletter', key: 'abonnenten', label: 'Abonnenten', icon: 'Envelope' }]);

    const first = (await api('GET', '/api/admin/modules/newsletter/abonnenten')).json() as { view: { title: string; description: string; blocks: { type: string; items?: { value: number }[]; rows?: unknown[] }[] } };
    expect(first.view.title).toBe('Abonnenten');
    expect(first.view.description).toBe('Angemeldet als Ada Admin');
    expect(first.view.blocks.map((b) => b.type)).toEqual(['stats', 'table', 'form', 'actions']);
    expect(first.view.blocks[0]!.items![0]!.value).toBe(0);

    // Formular: Werte werden gegen die Felder geprüft …
    expect((await api('POST', '/api/admin/modules/newsletter/abonnenten/actions/anlegen', { values: {} })).statusCode).toBe(422);
    // … die Extension kann mit einer eigenen Meldung ablehnen …
    const rejected = await api('POST', '/api/admin/modules/newsletter/abonnenten/actions/anlegen', { values: { email: 'keine-adresse' } });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json().message).toBe('Das ist keine E-Mail-Adresse.');
    // … und bei Erfolg kommt die Meldung samt frischer Ansicht zurück
    const added = await api('POST', '/api/admin/modules/newsletter/abonnenten/actions/anlegen', { values: { email: 'ada@example.com' } });
    expect(added.statusCode, added.body).toBe(200);
    expect(added.json().message).toBe('Hinzugefügt');
    const rows = added.json().view.blocks[1].rows as { id: number; email: string }[];
    expect(rows).toEqual([{ id: rows[0]!.id, email: 'ada@example.com' }]);

    // Die eigenen Daten sind ganz normale Datensätze: im Backend unter „Datensätze“ und in der Auslieferung
    expect(((await api('GET', '/api/admin/record-types')).json() as { key: string; count: number }[]).find((x) => x.key === 'abonnent')).toMatchObject({ count: 1 });
    expect((await t.app.inject({ method: 'GET', url: '/api/delivery/records/abonnent' })).json().total).toBe(1);

    // Zeilen-Knopf
    const removed = await api('POST', '/api/admin/modules/newsletter/abonnenten/actions/entfernen', { row: rows[0]!.id });
    expect(removed.json()).toMatchObject({ message: 'Entfernt' });
    expect(removed.json().view.blocks[1].rows).toEqual([]);

    // Programmierfehler der Extension: klare Meldung, keine Interna
    const broken = await api('POST', '/api/admin/modules/newsletter/abonnenten/actions/kaputt', {});
    expect(broken.statusCode).toBe(500);
    expect(broken.body).not.toContain('Geheimnis');
    expect((await api('POST', '/api/admin/modules/newsletter/abonnenten/actions/gibt-es-nicht', {})).statusCode).toBe(404);
    expect((await api('POST', '/api/admin/modules/newsletter/abonnenten/actions/constructor', {})).statusCode).toBe(404);
  });

  it('beachtet das Recht des Moduls und verschwindet, wenn die Extension ausgeschaltet wird', async () => {
    await setup();
    const role = (await api('POST', '/api/admin/roles', { name: 'Ohne', permissions: ['pages.view'] })).json() as { id: number };
    await api('POST', '/api/admin/users', { name: 'O', email: 'o@example.com', password: 'auch-geheim-456', roleIds: [role.id] });
    const other = await t.login('o@example.com', 'auch-geheim-456');
    expect((await api('GET', '/api/admin/modules', undefined, other)).json()).toEqual([]);
    expect((await api('GET', '/api/admin/modules/newsletter/abonnenten', undefined, other)).statusCode).toBe(403);
    expect((await api('POST', '/api/admin/modules/newsletter/abonnenten/actions/anlegen', { values: { email: 'x@example.com' } }, other)).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/api/admin/modules' })).statusCode).toBe(401);

    await api('POST', '/api/admin/extensions/newsletter/disable');
    expect((await api('GET', '/api/admin/modules')).json()).toEqual([]);
    expect((await api('GET', '/api/admin/modules/newsletter/abonnenten')).statusCode).toBe(404);
  });
});

describe('Vorher-Ereignisse', () => {
  it('können ablehnen und verändern – Verändertes wird erneut geprüft', async () => {
    await setup();
    const page = (await api('POST', '/api/admin/pages', { title: 'Start' })).json() as { id: number };
    const bad = await api('POST', `/api/admin/pages/${page.id}/elements`, { type: 'text', data: text('VERBOTEN!') });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().message).toBe('Dieses Wort ist nicht erlaubt.');

    const ok = await api('POST', `/api/admin/pages/${page.id}/elements`, { type: 'text', data: text('  Viele    Leerzeichen  ') });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data.headline).toBe('Viele Leerzeichen');
    expect(ok.json().data).not.toHaveProperty('unbekannt');
    const patched = await api('PATCH', `/api/admin/elements/${ok.json().id}`, { data: text('Neu   gesetzt') });
    expect(patched.json().data.headline).toBe('Neu gesetzt');
    expect((await api('PATCH', `/api/admin/elements/${ok.json().id}`, { data: text('VERBOTEN') })).statusCode).toBe(422);

    // Datensätze
    const rec = await api('POST', '/api/admin/records', { type: 'abonnent', data: { email: 'x@spam.example' } });
    expect(rec.statusCode).toBe(422);
    expect(rec.json().message).toBe('Diese Domain ist gesperrt.');
  });

  it('können Veröffentlichen und Löschen verhindern; Programmierfehler blockieren niemanden', async () => {
    await setup();
    const draft = (await api('POST', '/api/admin/pages', { title: 'Entwurf Preise' })).json() as { id: number };
    const pub = await api('POST', `/api/admin/pages/${draft.id}/publish`, {});
    expect(pub.statusCode).toBe(422);
    expect(pub.json().message).toContain('werden nicht veröffentlicht');
    expect((await api('PATCH', `/api/admin/pages/${draft.id}`, { status: 'published' })).statusCode).toBe(422);
    expect((await api('GET', `/api/admin/pages/${draft.id}`)).json().status).toBe('draft');

    // Der zweite Handler wirft einen normalen Fehler – das Veröffentlichen einer erlaubten Seite klappt trotzdem
    const fine = (await api('POST', '/api/admin/pages', { title: 'Preise' })).json() as { id: number };
    expect((await api('POST', `/api/admin/pages/${fine.id}/publish`, {})).statusCode).toBe(200);

    // Löschen: auch wenn die geschützte Seite nur als Unterseite mit gelöscht würde
    const imprint = (await api('POST', '/api/admin/pages', { title: 'Impressum', parentId: fine.id })).json() as { id: number };
    expect((await api('DELETE', `/api/admin/pages/${imprint.id}`)).statusCode).toBe(422);
    expect((await api('DELETE', `/api/admin/pages/${fine.id}`)).statusCode).toBe(422);
    expect((await api('GET', `/api/admin/pages/${imprint.id}`)).statusCode).toBe(200);

    // Datensätze: Zurückziehen und Löschen (auch über MCP – dieselben Routen)
    const chef = (await api('POST', '/api/admin/records', { type: 'abonnent', data: { email: 'chef@example.com' } })).json() as { id: number };
    expect((await api('POST', `/api/admin/records/${chef.id}/publish`, {})).statusCode).toBe(200);
    const unpub = await api('POST', `/api/admin/records/${chef.id}/unpublish`, {});
    expect(unpub.statusCode).toBe(422);
    expect(unpub.json().message).toBe('Die Chefin bleibt aktiv.');
    const del = await api('DELETE', `/api/admin/records/${chef.id}`);
    expect(del.statusCode).toBe(422);
    expect(del.json().message).toBe('Die Chefin bleibt im Verteiler.');
    expect((await api('GET', `/api/admin/records/${chef.id}`)).json()).toMatchObject({ status: 'published' });

    // Ausgeschaltet greift nichts davon
    await api('POST', '/api/admin/extensions/newsletter/disable');
    expect((await api('POST', `/api/admin/pages/${draft.id}/publish`, {})).statusCode).toBe(200);
  });
});

describe('Navigation erweitern & regelmäßige Aufgaben', () => {
  it('verändert die ausgelieferte Navigation', async () => {
    await setup();
    const nav = (await t.app.inject({ method: 'GET', url: '/api/delivery/navigation' })).json() as { title: string }[];
    expect(nav.map((n) => n.title)).toContain('Newsletter');
  });

  it('führt Aufgaben auf Knopfdruck aus und merkt sich das Ergebnis', async () => {
    await setup();
    const ext = () => api('GET', '/api/admin/extensions').then((r) => (r.json() as { name: string; tasks: { key: string; lastOk: boolean | null; lastError: string | null; lastRunAt: string | null }[]; modules: unknown[] }[]).find((e) => e.name === 'newsletter')!);
    expect((await ext()).tasks.map((x) => [x.key, x.lastOk])).toEqual([['versand', null], ['defekt', null]]);
    expect((await ext()).modules).toEqual([{ key: 'abonnenten', label: 'Abonnenten' }]);

    const ran = await api('POST', '/api/admin/extensions/newsletter/tasks/versand/run');
    expect(ran.statusCode, ran.body).toBe(200);
    expect(ran.json()).toMatchObject({ key: 'versand', lastOk: true, lastError: null });
    expect(taskRuns).toBe(1);
    const failed = await api('POST', '/api/admin/extensions/newsletter/tasks/defekt/run');
    expect(failed.json()).toMatchObject({ lastOk: false, lastError: 'SMTP nicht erreichbar' });
    expect((await ext()).tasks.find((x) => x.key === 'defekt')).toMatchObject({ lastOk: false });

    expect((await api('POST', '/api/admin/extensions/newsletter/tasks/gibt-es-nicht/run')).statusCode).toBe(404);
    await api('POST', '/api/admin/extensions/newsletter/disable');
    expect((await api('POST', '/api/admin/extensions/newsletter/tasks/versand/run')).statusCode).toBe(409);
    expect(taskRuns).toBe(1);
  });
});

describe('Eigene Backend-Seite', () => {
  it('liefert Dateien der Extension nur an Angemeldete, nie von außerhalb des Ordners, und lässt sich einbetten', async () => {
    dir = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-ext-'));
    fs.mkdirSync(path.join(dir, 'eigene-seite', 'ui'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'eigene-seite', 'geheim.txt'), 'nicht ausliefern');
    fs.writeFileSync(path.join(dir, 'eigene-seite', 'ui', 'index.html'), '<!doctype html><title>Meine Seite</title><script src="app.js"></script>');
    fs.writeFileSync(path.join(dir, 'eigene-seite', 'ui', 'app.js'), 'document.title = "ok";');
    fs.writeFileSync(
      path.join(dir, 'eigene-seite', 'index.ts'),
      `import { defineExtension } from '@elysium/server/extension';
export default defineExtension({
  name: 'eigene-seite',
  version: '1.0.0',
  setup(ctx) {
    ctx.serveFiles('ui');
    ctx.registerBackendModule({ key: 'start', label: 'Meine Seite', page: '/ui/index.html' });
  },
});
`,
    );
    t = await createTestApp({ config: { extensionsDir: dir } });
    await api('POST', '/api/admin/extensions/eigene-seite/enable');
    expect((await api('GET', '/api/admin/modules/eigene-seite/start')).json()).toMatchObject({ page: '/api/ext/eigene-seite/ui/index.html' });

    const html = await api('GET', '/api/ext/eigene-seite/ui/index.html');
    expect(html.statusCode, html.body).toBe(200);
    expect(html.headers['content-type']).toContain('text/html');
    expect(html.body).toContain('Meine Seite');
    // Einbetten im Backend erlaubt (gleicher Ursprung), Skripte weiterhin nur vom eigenen Server
    expect(html.headers['content-security-policy']).toContain("frame-ancestors 'self'");
    expect(html.headers['content-security-policy']).toContain("script-src 'self'");
    expect((await api('GET', '/api/ext/eigene-seite/ui/app.js')).headers['content-type']).toContain('javascript');

    expect((await t.app.inject({ method: 'GET', url: '/api/ext/eigene-seite/ui/index.html' })).statusCode).toBe(401);
    for (const url of ['/api/ext/eigene-seite/ui/../geheim.txt', '/api/ext/eigene-seite/ui/..%2fgeheim.txt', '/api/ext/eigene-seite/ui/..%2findex.ts', '/api/ext/eigene-seite/ui/gibt-es-nicht.html']) {
      const res = await api('GET', url);
      expect(res.statusCode, url).toBe(404);
      expect(res.body).not.toContain('nicht ausliefern');
    }
    // Das übrige Backend bleibt nicht einbettbar
    expect((await api('GET', '/api/admin/pages')).headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });
});

/** Bereich mit Reitern, Knöpfe als Link, Recht „eines von mehreren“, Datensätze außerhalb von „Datensätze“ */
let badLink = false;
let badTabs = false;
let badDetails = false;
let seen: string | null = null;
const ablage = defineExtension({
  name: 'ablage',
  title: 'Ablage',
  version: '1.0.0',
  setup(ctx) {
    ctx.registerRecordType({
      key: 'notiz',
      name: 'Notiz',
      menu: false,
      delivery: 'pages',
      fields: [
        { key: 'titel', label: 'Titel', type: 'text', required: true },
        { key: 'intern', label: 'Notiz', type: 'text' },
      ],
    });
    ctx.registerContentType({ key: 'notiz-zeigen', name: 'Notiz zeigen', fields: [{ key: 'notiz', label: 'Notiz', type: 'record', recordType: 'notiz' }] });
    const lesen = ctx.registerPermission('lesen', 'Eingang lesen');
    ctx.registerBackendModule({
      key: 'ablage',
      label: 'Ablage',
      permission: [lesen, 'records.edit'],
      view: ({ user }) => ({
        title: 'Ablage',
        tab: 'eingang',
        blocks: [{ type: 'text', text: 'Für alle Reiter' }],
        tabs: [
          {
            key: 'notizen',
            label: 'Notizen',
            blocks: [
              { type: 'actions', items: [{ to: badLink ? '//evil.example/x' : '/records/notiz/new', label: 'Neue Notiz', primary: true }] },
              { type: 'form', action: 'merken', fields: [{ key: 'titel', label: 'Titel', type: 'text', required: true }] },
            ],
          },
          ...(user.can(lesen)
            ? [
                {
                  key: 'eingang',
                  label: 'Eingang',
                  badge: 3,
                  blocks: [
                    { type: 'stats' as const, items: [{ label: 'Neu', value: 3 }] },
                    // Zeilen zum Aufklappen: Die Liste zeigt das Nötigste, alles Weitere erst nach einem Klick
                    {
                      type: 'table' as const,
                      columns: [{ key: 'von', label: 'Von' }],
                      details: { title: 'Nachricht', openAction: 'gesehen' },
                      rows: [{ id: 7, von: 'Max', _details: badDetails ? ([{ label: 'Text' }] as unknown as { label: string; value: string }[]) : [{ label: 'Text', value: 'Hallo,\nbis morgen.' }] }],
                    },
                  ],
                },
              ]
            : []),
          ...(badTabs ? [{ key: 'notizen', label: 'Doppelt', blocks: [] }] : []),
        ],
      }),
      actions: {
        gesehen: ({ row }) => {
          seen = row;
        },
        merken: ({ values }) => {
          ctx.content.records.create('notiz', { titel: values.titel });
          return { message: 'Gemerkt' };
        },
      },
    });
    // Veröffentlichter Stand eines Datensatzes – ohne Änderungen, die noch niemand veröffentlicht hat
    ctx.routes((app) => {
      app.get('/live/:id', async (req) => ({ live: ctx.content.records.published(Number((req.params as { id: string }).id)) }));
    });
  },
});

describe('Reiter, Links und eigene Ablage', () => {
  async function start() {
    badLink = false;
    badTabs = false;
    t = await createTestApp({ extensions: [ablage] });
    expect((await api('POST', '/api/admin/extensions/ablage/enable')).statusCode).toBe(200);
  }
  const MOD = '/api/admin/modules/ablage/ablage';

  it('liefert Reiter mit eigenen Bausteinen; Formulare in Reitern werden geprüft wie sonst auch', async () => {
    await start();
    const res = await api('GET', MOD);
    expect(res.statusCode, res.body).toBe(200);
    const view = res.json().view as { tab: string; blocks: { type: string }[]; tabs: { key: string; label: string; badge?: number; blocks: { type: string; items?: unknown[] }[] }[] };
    expect(view.tab).toBe('eingang');
    expect(view.blocks.map((b) => b.type)).toEqual(['text']);
    expect(view.tabs.map((x) => [x.key, x.label, x.badge])).toEqual([
      ['notizen', 'Notizen', undefined],
      ['eingang', 'Eingang', 3],
    ]);
    // Knopf, der in einen anderen Bereich des Backends führt
    expect(view.tabs[0]!.blocks[0]!.items).toEqual([{ to: '/records/notiz/new', label: 'Neue Notiz', primary: true }]);

    expect((await api('POST', `${MOD}/actions/merken`, { values: {} })).statusCode).toBe(422);
    const ok = await api('POST', `${MOD}/actions/merken`, { values: { titel: 'Milch kaufen' } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().message).toBe('Gemerkt');
    expect(ok.json().view.tabs).toHaveLength(2);

    // Links nur innerhalb des Backends, jeder Reiter nur einmal
    badLink = true;
    expect((await api('GET', MOD)).statusCode).toBe(500);
    badLink = false;
    badTabs = true;
    expect((await api('GET', MOD)).statusCode).toBe(500);
  });

  it('liefert Zeilen mit Einzelheiten zum Aufklappen und nimmt die Aktion beim Öffnen an', async () => {
    await start();
    badDetails = false;
    seen = null;
    const view = (await api('GET', MOD)).json().view as { tabs: { key: string; blocks: { type: string; details?: unknown; rows?: unknown[] }[] }[] };
    const table = view.tabs.find((x) => x.key === 'eingang')!.blocks.find((b) => b.type === 'table')!;
    expect(table.details).toEqual({ title: 'Nachricht', openAction: 'gesehen' });
    expect(table.rows).toEqual([{ id: 7, von: 'Max', _details: [{ label: 'Text', value: 'Hallo,\nbis morgen.' }] }]);
    expect((await api('POST', `${MOD}/actions/gesehen`, { row: 7 })).statusCode).toBe(200);
    expect(seen).toBe('7');
    // Einzelheiten sind Paare aus Bezeichnung und Text – anderes stellt das Backend nicht dar
    badDetails = true;
    expect((await api('GET', MOD)).statusCode).toBe(500);
    badDetails = false;
  });

  it('zeigt den Bereich, wenn eines der genannten Rechte reicht', async () => {
    await start();
    const user = async (email: string, permissions: string[]) => {
      const role = (await api('POST', '/api/admin/roles', { name: email, permissions })).json() as { id: number };
      expect((await api('POST', '/api/admin/users', { name: email, email, password: 'auch-geheim-456', roleIds: [role.id] })).statusCode).toBe(200);
      return t.login(email, 'auch-geheim-456');
    };
    const editor = await user('r@example.com', ['pages.view', 'records.edit']);
    expect(((await api('GET', '/api/admin/modules', undefined, editor)).json() as { key: string }[]).map((m) => m.key)).toEqual(['ablage']);
    const view = (await api('GET', MOD, undefined, editor)).json().view as { tab?: string; tabs: { key: string }[] };
    expect(view.tabs.map((x) => x.key)).toEqual(['notizen']);
    // Den Standard-Reiter gibt es für diese Person nicht – dann gilt der erste
    expect(view.tab).toBeUndefined();

    const reader = await user('l@example.com', ['ext.ablage.lesen']);
    expect((await api('GET', MOD, undefined, reader)).statusCode).toBe(200);

    const none = await user('n@example.com', ['pages.view']);
    expect((await api('GET', '/api/admin/modules', undefined, none)).json()).toEqual([]);
    expect((await api('GET', MOD, undefined, none)).statusCode).toBe(403);
    expect((await api('POST', `${MOD}/actions/merken`, { values: { titel: 'x' } }, none)).statusCode).toBe(403);
  });

  it('hält eigene Datensätze aus der Liste „Datensätze“ heraus und liefert sie nur über Seiten aus', async () => {
    await start();
    const types = (await api('GET', '/api/admin/record-types')).json() as { key: string }[];
    expect(types.map((x) => x.key)).not.toContain('notiz');
    const all = (await api('GET', '/api/admin/content-types')).json() as { key: string; menu?: boolean }[];
    expect(all.find((x) => x.key === 'notiz')).toMatchObject({ menu: false });

    const created = await api('POST', '/api/admin/records', { type: 'notiz', data: { titel: 'Termin Zahnarzt', intern: 'geheime-notiz@example.com' } });
    expect(created.statusCode, created.body).toBe(200);
    const id = (created.json() as { id: number }).id;
    expect((await api('POST', `/api/admin/records/${id}/publish`, {})).statusCode).toBe(200);
    expect(((await api('GET', '/api/admin/records?type=notiz')).json() as unknown[]).length).toBe(1);
    // Im Backend sichtbar …
    expect(((await api('GET', `/api/admin/records/${id}`)).json() as { data: { intern: string } }).data.intern).toBe('geheime-notiz@example.com');

    // Nach außen nur als Verweis von einer Seite: nicht einzeln, nicht in der Liste, nicht in der Suche
    expect((await t.app.inject({ method: 'GET', url: `/api/delivery/records/notiz/${id}` })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: '/api/delivery/records/notiz' })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: '/api/delivery/search?q=Zahnarzt' })).json().total).toBe(0);
    const page = (await api('POST', '/api/admin/pages', { title: 'Notizen', slug: 'notizen', parentId: null })).json() as { id: number };
    expect((await api('POST', `/api/admin/pages/${page.id}/elements`, { type: 'notiz-zeigen', data: { notiz: id } })).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);
    const delivered = await t.app.inject({ method: 'GET', url: '/page/notizen' });
    expect(delivered.statusCode).toBe(200);
    expect(delivered.body).toContain('Termin Zahnarzt');
    expect(delivered.body).toContain('geheime-notiz@example.com');

    // Veröffentlichter Stand für Extensions: ohne offene Änderungen
    expect((await api('PATCH', `/api/admin/records/${id}`, { data: { titel: 'Termin verschoben' } })).statusCode).toBe(200);
    const live = (await api('GET', `/api/ext/ablage/live/${id}`)).json() as { live: { id: number; type: string; data: { titel: string } } | null };
    expect(live.live).toMatchObject({ id, type: 'notiz', data: { titel: 'Termin Zahnarzt' } });
    expect((await api('POST', `/api/admin/records/${id}/unpublish`, {})).statusCode).toBe(200);
    expect((await api('GET', `/api/ext/ablage/live/${id}`)).json()).toEqual({ live: null });
  });
});
