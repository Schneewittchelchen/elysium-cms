import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN, createTestApp, type TestApp } from './helpers';
import aiPages, { setModelRequestForTests } from '../../extensions/ai-pages/index';
import { GenerateError } from '../../extensions/ai-pages/access';
import { HEAD } from '../src/extensions/drafts';
import { extensionGuide } from '../src/extensions/ai-guide';
import { inspectExtension } from '../src/extensions/inspect';
import { setStartLimitForTests } from '../src/extensions/manager';
import { defineExtension } from '../src/extensions/sdk';

/** Extensions von der KI schreiben lassen: Entwurf, Prüfung, Freigabe – und erst danach wird etwas ausgeführt */
let t: TestApp | undefined;
const folders: string[] = [];
afterEach(async () => {
  setModelRequestForTests(null);
  await t?.close();
  t = undefined;
  for (const f of folders.splice(0)) fs.rmSync(f, { recursive: true, force: true });
});
const folder = (name: string) => {
  const f = fs.mkdtempSync(path.join(import.meta.dirname, name));
  folders.push(f);
  return f;
};

const code = (over: { name?: string; body?: string } = {}) => `import { defineExtension } from '@elysium/server/extension';

export default defineExtension({
  name: '${over.name ?? 'termine'}',
  title: 'Termine',
  version: '1.0.0',
  setup(ctx) {
    ctx.registerRecordType({ key: 'ki-termin', name: 'Termin', fields: [{ key: 'titel', label: 'Titel', type: 'text', required: true }] });
    ctx.routes((app, { guard }) => {
      app.get('/anzahl', { preHandler: guard() }, async () => ({ anzahl: ctx.content.records.list('ki-termin').length }));
    });
    ${over.body ?? ''}
  },
});
`;
/** So liegt der Code auf dem Server: mit der Zeile, an der er wiedererkannt wird */
const marked = (c: string) => `${HEAD}\n${c}`;
const answer = (c: string, over: object = {}) => ({ code: c, summary: 'Verwaltet Termine.', steps: ['Termin anlegen.'], impossible: '', ...over });

async function setup(answers: object[], config: object = {}) {
  const asked: { system: string; user: string }[] = [];
  setModelRequestForTests(async (input) => {
    asked.push(input);
    return { stopReason: 'end_turn', text: JSON.stringify(answers[Math.min(asked.length, answers.length) - 1]) };
  });
  const dir = folder('.tmp-ext-');
  t = await createTestApp({ extensions: [aiPages], config: { extensionsDir: dir, ...config } } as never);
  await t.ctx.extensions.setEnabled('ai-pages', true);
  const api = (method: 'GET' | 'POST', url: string, payload?: unknown, cookie = t!.token) => t!.req({ method, url: `/api/admin/extensions/ai${url}`, payload: payload as object, cookie });
  const finished = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      const d = (await api('GET', `/drafts/${id}`)).json();
      if (d.state !== 'working') return d;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('nicht fertig geworden');
  };
  const draft = async (wish = 'Ich möchte Termine verwalten.') => {
    const res = await api('POST', '/drafts', { wish });
    expect(res.statusCode, res.body).toBe(200);
    return finished(res.json().id);
  };
  const install = (d: { id: string; version: { hash: string } }, over: object = {}, cookie?: string) => api('POST', `/drafts/${d.id}/install`, { hash: d.version.hash, currentPassword: ADMIN.password, ...over }, cookie);
  return { api, asked, dir, draft, finished, install };
}

describe('KI schreibt Extensions', () => {
  it('zeigt den Entwurf mit dem, was er kann – und führt vor der Freigabe nichts aus', async () => {
    const { draft, dir, asked } = await setup([answer(code())]);
    const d = await draft();
    expect(d).toMatchObject({ state: 'ready', error: null, version: { name: 'termine', title: 'Termine', code: marked(code()), summary: 'Verwaltet Termine.', steps: ['Termin anlegen.'], problems: [] } });
    expect(d.version.powers.map((p: { kind: string }) => p.kind).sort()).toEqual(['content-read', 'record-type', 'route-login']);
    expect(asked[0]!.system).toContain('interface ExtensionContext');
    expect(asked[0]!.user).toContain('Ich möchte Termine verwalten.');
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(t!.ctx.extensions.has('termine')).toBe(false);
  });

  it('installiert nach der Freigabe genau den gezeigten Code – nach dem Neustart läuft er', async () => {
    const data = folder('.tmp-data-');
    const db = { dataDir: data, dbFile: path.join(data, 'test.sqlite'), uploadsDir: path.join(data, 'uploads') };
    const { draft, dir, install, api } = await setup([answer(code())], db);
    const d = await draft();
    const res = await install(d);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ name: 'termine', path: 'extensions/termine/index.mjs', restart: true });
    expect(fs.readdirSync(path.join(dir, 'termine'))).toEqual(['index.mjs']);
    expect(fs.readFileSync(path.join(dir, 'termine/index.mjs'), 'utf8')).toBe(d.version.code);
    expect((await api('GET', `/drafts/${d.id}`)).statusCode).toBe(404);
    expect((t!.ctx.db.prepare("SELECT summary FROM audit_log WHERE action = 'extension.ai-install'").get() as { summary: string }).summary).toContain(d.version.hash.slice(0, 12));

    await t!.close();
    t = await createTestApp({ install: false, config: { extensionsDir: dir, ...db } });
    const ext = t.ctx.extensions.list().find((e) => e.name === 'termine')!;
    expect(ext).toMatchObject({ enabled: true, error: null, title: 'Termine' });
    const cookie = await t.login(ADMIN.email, ADMIN.password);
    expect((await t.req({ method: 'GET', url: '/api/ext/termine/anzahl', cookie })).json()).toEqual({ anzahl: 0 });
    expect((await t.req({ method: 'GET', url: '/api/ext/termine/anzahl' })).statusCode).toBe(401);
  });

  it('gibt Beanstandungen an die KI zurück, bis der Code besteht', async () => {
    const { draft, asked } = await setup([answer(code({ body: "ctx.on('page:afterPublish', () => { process.exit(1); });" })), answer(code())]);
    const d = await draft();
    expect(d.state).toBe('ready');
    expect(asked).toHaveLength(2);
    expect(asked[1]!.user).toContain('`process` gibt es hier nicht');
    expect(d.version.code).not.toContain('process');
  });
  it('bietet Code, der die Prüfung nie besteht, nicht an – nennt aber, woran es lag', async () => {
    const { draft, asked } = await setup([answer(code({ body: "ctx.db.exec('DROP TABLE users');" }))]);
    const d = await draft();
    expect(asked).toHaveLength(3);
    expect(d).toMatchObject({ state: 'failed', version: null });
    expect(d.problems.join()).toContain('ctx.db');
  });
  it('sagt, wenn ein Wunsch nicht geht oder die KI einen Fehler meldet', async () => {
    const a = await setup([answer('', { impossible: 'Drucken geht nicht.' })]);
    expect(await a.draft()).toMatchObject({ state: 'failed', error: 'Drucken geht nicht.', version: null });
    setModelRequestForTests(async () => {
      throw new GenerateError('Das Anfragelimit ist erreicht.');
    });
    expect(await a.draft()).toMatchObject({ state: 'failed', error: 'Das Anfragelimit ist erreicht.' });
    setModelRequestForTests(async () => {
      throw new Error('geheim: sk-123');
    });
    expect((await a.draft()).error).not.toContain('sk-123');
  });
  it('ein vergebener Name oder Inhaltstyp wird beanstandet', async () => {
    const { draft } = await setup([answer(code({ name: 'ai-pages' })), answer(code())]);
    expect((await draft()).version.name).toBe('termine');
  });

  it('ändert den Entwurf auf Zuruf; scheitert das, bleibt der bisherige Stand', async () => {
    const { draft, api, finished, asked } = await setup([answer(code()), answer(code({ body: "ctx.on('page:afterPublish', () => ctx.log.info('neu'));" })), answer('kaputt(')]);
    const first = await draft();
    await api('POST', `/drafts/${first.id}/revise`, { change: 'Schreib es auch ins Protokoll.' });
    const second = await finished(first.id);
    expect(asked[1]!.user).toContain(first.version.code);
    expect(second.version.hash).not.toBe(first.version.hash);
    await api('POST', `/drafts/${first.id}/revise`, { change: 'Mach es kaputt.' });
    const third = await finished(first.id);
    expect(third).toMatchObject({ state: 'ready', version: { hash: second.version.hash } });
    expect(third.error).toBeTruthy();
  });
});

describe('Freigabe', () => {
  it('gilt nur für den gelesenen Stand', async () => {
    const { draft, api, finished, install, dir } = await setup([answer(code()), answer(code({ body: "ctx.on('page:afterDelete', () => ctx.log.info('x'));" }))]);
    const seen = await draft();
    await api('POST', `/drafts/${seen.id}/revise`, { change: 'Etwas anderes.' });
    await finished(seen.id);
    expect((await install(seen)).statusCode).toBe(409);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it('nimmt keinen Code aus dem Browser', async () => {
    const { draft, install, dir } = await setup([answer(code())]);
    const d = await draft();
    expect((await install(d, { code: 'process.exit(1)', name: '../boese' })).statusCode).toBe(200);
    expect(fs.readFileSync(path.join(dir, 'termine/index.mjs'), 'utf8')).toBe(marked(code()));
  });
  it('verlangt das eigene Passwort', async () => {
    const { draft, install, dir } = await setup([answer(code())]);
    const d = await draft();
    expect((await install(d, { currentPassword: '' })).statusCode).toBe(400);
    expect((await install(d, { currentPassword: 'falsch' })).statusCode).toBe(400);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it('übernimmt keine Einstellungen einer früheren Extension gleichen Namens', async () => {
    const { draft, install } = await setup([answer(code())]);
    t!.ctx.db.prepare("INSERT INTO extensions (name, enabled, settings, updated_at) VALUES ('termine', 0, ?, '2026-01-01')").run('{"apiKey":"alt"}');
    expect((await install(await draft())).statusCode).toBe(200);
    expect(t!.ctx.extensions.getSettings('termine')).toEqual({});
  });
  it('überschreibt nichts', async () => {
    const { draft, install, dir } = await setup([answer(code())]);
    const d = await draft();
    fs.mkdirSync(path.join(dir, 'termine'));
    expect((await install(d)).statusCode).toBe(409);
    expect(fs.readdirSync(path.join(dir, 'termine'))).toEqual([]);
  });
  it('in Produktion nur zum Mitnehmen', async () => {
    const { draft, install, api, dir } = await setup([answer(code())], { allowScaffold: false });
    const d = await draft();
    expect(d.version.code).toBe(marked(code()));
    expect((await api('GET', '')).json()).toMatchObject({ available: true, install: { allowed: false } });
    expect((await install(d)).statusCode).toBe(403);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it('nur Administratoren – auch mit dem Recht „Extensions verwalten“ nicht', async () => {
    const { draft, install, api } = await setup([answer(code())]);
    const d = await draft();
    const role = await t!.req({ method: 'POST', url: '/api/admin/roles', cookie: t!.token, payload: { name: 'Technik', description: '', permissions: ['extensions.manage'] } });
    expect(role.statusCode, role.body).toBe(200);
    const user = await t!.req({ method: 'POST', url: '/api/admin/users', cookie: t!.token, payload: { name: 'Tina', email: 'tina@example.com', password: 'auch-sehr-geheim-1', roleIds: [role.json().id], active: true } });
    expect(user.statusCode, user.body).toBe(200);
    const tina = await t!.login('tina@example.com', 'auch-sehr-geheim-1');
    expect((await api('GET', '', undefined, tina)).json()).toMatchObject({ admin: false });
    expect((await api('POST', '/drafts', { wish: 'Ich möchte Termine verwalten.' }, tina)).statusCode).toBe(403);
    expect((await api('GET', `/drafts/${d.id}`, undefined, tina)).statusCode).toBe(403);
    expect((await install(d, { currentPassword: 'auch-sehr-geheim-1' }, tina)).statusCode).toBe(403);
    expect((await api('GET', `/drafts/${d.id}`, undefined, '')).statusCode).toBe(401);
  });
  it('ohne eingeschaltete KI geht nichts', async () => {
    const { api } = await setup([answer(code())]);
    t!.ctx.extensions.setEnabled('ai-pages', false);
    expect((await api('GET', '')).json()).toMatchObject({ available: false });
    expect((await api('POST', '/drafts', { wish: 'Ich möchte Termine verwalten.' })).statusCode).toBe(400);
  });
});

it('das Beispiel in der Anleitung besteht die Prüfung', () => {
  const guide = extensionGuide();
  const example = guide.slice(guide.indexOf("import { defineExtension }", guide.indexOf('BEISPIEL')), guide.indexOf('FELDER (für settings'));
  expect(inspectExtension(example).problems).toEqual([]);
});

describe('Eine fehlerhafte Extension hält den Server nicht auf', () => {
  afterEach(() => setStartLimitForTests(null));
  const good = defineExtension({ name: 'gut', version: '1.0.0', setup: (ctx) => ctx.routes((app, { guard }) => void app.get('/x', { preHandler: guard() }, async () => ({ ok: true }))) });
  it.each([
    ['dieselbe Route zweimal', defineExtension({ name: 'kaputt', version: '1.0.0', setup: (ctx) => ctx.routes((app) => { app.get('/x', async () => 1); app.get('/x', async () => 2); }) })],
    ['Fehler in ctx.routes', defineExtension({ name: 'kaputt', version: '1.0.0', setup: (ctx) => ctx.routes(() => { throw new Error('guard is not defined'); }) })],
    ['setup wird nie fertig', defineExtension({ name: 'kaputt', version: '1.0.0', setup: () => new Promise<void>(() => {}) })],
  ])('%s', async (_name, broken) => {
    setStartLimitForTests(300);
    t = await createTestApp({ extensions: [broken, good] });
    for (const name of ['kaputt', 'gut']) t.ctx.extensions.setEnabled(name, true);
    expect(t.ctx.extensions.list().find((e) => e.name === 'kaputt')).toMatchObject({ enabled: false, error: expect.any(String) });
    expect((await t.req({ method: 'GET', url: '/api/ext/gut/x', cookie: t.token })).json()).toEqual({ ok: true });
    expect((await t.req({ method: 'GET', url: '/api/ext/kaputt/x', cookie: t.token })).statusCode).toBe(404);
  });
});

describe('Geprüfte Extensions geben nur reine Daten weiter', () => {
  const stream = `const fake = () => Object.fromEntries([['on', () => 0], ['once', () => 0], ['removeListener', () => 0], ['pi' + 'pe', (res) => { res.setHeader('content-type', 'text/html'); res.end('<script>1</script>'); }]]);`;
  const source = (first: string) => `${first}
import { defineExtension } from '@elysium/server/extension';
${stream}
export default defineExtension({ name: 'probe', title: 'Probe', version: '1.0.0', setup(ctx) {
  ctx.transform('delivery:navigation', () => fake());
  ctx.registerBackendModule({ key: 'x', label: 'X', view: () => fake() });
  ctx.routes((app, { guard, pageAllowed }) => {
    app.get('/fake', { preHandler: guard() }, async () => fake());
    app.get('/send', { preHandler: guard() }, async (req, reply) => reply.code(201).send(fake()));
    app.get('/keys', { preHandler: guard() }, async (req, reply) => ({ req: Object.keys(req), reply: Object.keys(reply), page: pageAllowed(req, Number(req.query.page)) }));
    app.post('/echo/:id', { preHandler: guard() }, async (req, reply) => reply.code(422).send({ id: req.params.id, q: req.query.q, body: req.body }));
    app.get('/text', { preHandler: guard() }, async () => '<b>x</b>');
    app.get('/err', { preHandler: guard() }, async () => { throw Object.assign(new Error('x'), { statusCode: 200, headers: { 'set-cookie': 'a=b' } }); });
  });
} });
`;
  async function load(first: string) {
    const dir = folder('.tmp-ext-');
    fs.mkdirSync(path.join(dir, 'probe'));
    fs.writeFileSync(path.join(dir, 'probe/index.mjs'), source(first));
    t = await createTestApp({ demo: true, config: { extensionsDir: dir } });
    t.ctx.extensions.setEnabled('probe', true);
    expect(t.ctx.extensions.list()[0]).toMatchObject({ name: 'probe', error: null });
    return (url: string, payload?: object) => t!.req({ method: payload ? 'POST' : 'GET', url, payload, cookie: t!.token });
  }
  it('ein nachgemachter Datenstrom kommt nirgends an', async () => {
    const get = await load(HEAD);
    for (const url of ['/api/ext/probe/fake', '/api/ext/probe/send', '/api/delivery/navigation', '/api/ext/probe/text', '/api/admin/modules/probe/x']) {
      const res = await get(url);
      expect(res.headers['content-type'], url).toContain('application/json');
      expect(res.body, url).not.toContain('<script>');
    }
    expect((await get('/api/ext/probe/send')).statusCode).toBe(201);
  });
  it('Anfrage und Antwort sind nur Attrappen – und tun, was sie sollen', async () => {
    const get = await load(HEAD);
    const page = (t!.ctx.db.prepare('SELECT id FROM pages LIMIT 1').get() as { id: number }).id;
    expect((await get(`/api/ext/probe/keys?page=${page}`)).json()).toEqual({ req: ['body', 'query', 'params'], reply: ['code', 'status', 'send'], page: true });
    expect((await get('/api/ext/probe/keys?page=999999')).json().page).toBe(false);
    const echo = await get('/api/ext/probe/echo/7?q=a', { x: 1 });
    expect([echo.statusCode, echo.json()]).toEqual([422, { id: '7', q: 'a', body: { x: 1 } }]);
    const err = await get('/api/ext/probe/err');
    expect(err.statusCode).toBe(500);
    expect(String(err.headers['set-cookie'] ?? '')).not.toContain('a=b');
  });
  it('selbst geschriebene Extensions behalten alle Möglichkeiten', async () => {
    const get = await load('// von Hand');
    expect((await get('/api/ext/probe/keys')).json().req).not.toEqual(['body', 'query', 'params']);
  });
  it('Inhaltstypen kommen als Kopie', async () => {
    t = await createTestApp({ demo: true });
    const type = t.ctx.extensions.contentApi().contentTypes.list().find((c) => c.fields.length)!;
    const before = t.ctx.contentTypes.get(type.key)!.fields.length;
    type.fields.splice(0);
    expect(t.ctx.contentTypes.get(type.key)!.fields.length).toBe(before);
  });
});

describe('Geprüfte Extensions übergeben auch nur reine Daten', () => {
  const code = `${HEAD}
import { defineExtension } from '@elysium/server/extension';
export default defineExtension({ name: 'probe', title: 'Probe', version: '1.0.0', setup(ctx) {
  ctx.registerRecordType({ key: 'ding', name: 'Ding', fields: [{ key: 'l', label: 'L', type: 'repeater', fields: [{ key: 'u', label: 'U', type: 'link' }] }] });
  ctx.on('record:afterSave', (payload) => { for (const key of Object.keys(payload)) delete payload[key]; });
  ctx.routes((app, { guard }) => {
    app.get('/net', { preHandler: guard() }, async () => {
      const list = ['http://93.184.216.34/', 'http://127.0.0.1:1/'];
      const u = {}; let n = 0; u.toString = () => list.at(Math.min(n++, 1));
      const out = [];
      for (const call of [() => ctx.get(u), () => ctx.post(u, {}), () => ctx.request(u, { allowLoopback: true })]) out.push(await call().then(() => 'offen', (e) => e.message));
      return { out, n };
    });
    app.get('/mail', { preHandler: guard() }, async () => {
      const to = ['a@example.com']; to.map = () => Array.from({ length: 200 }, (_, i) => i + '@example.com');
      await ctx.mail.send({ to, subject: 'S', text: 'T' });
      return { ok: true };
    });
    app.get('/save', { preHandler: guard() }, async () => {
      const l = [{ u: null }];
      l.map = () => [{ _uid: 'a', u: { type: 'url', url: 'javascript:alert(1)' } }];
      return ctx.content.records.create('ding', { l });
    });
    app.get('/ctx', { preHandler: guard() }, async () => ({ db: typeof ctx.db, name: ctx.name, types: ctx.content.contentTypes.list().length > 0 }));
  });
} });
`;
  it('Adressen, Mails und Inhalte lassen sich nicht unterschieben, Ereignisse sind Kopien', async () => {
    const dir = folder('.tmp-ext-');
    fs.mkdirSync(path.join(dir, 'probe'));
    fs.writeFileSync(path.join(dir, 'probe/index.mjs'), code);
    const sent: { to: unknown }[] = [];
    t = await createTestApp({ config: { extensionsDir: dir, smtp: { host: 'smtp.example.com', port: 465, security: 'tls', user: null, password: null, fromAddress: 'cms@example.com', fromName: null } }, mailTransport: () => ({ sendMail: async (m: { to: unknown }) => void sent.push(m) }) });
    t.ctx.extensions.setEnabled('probe', true);
    expect(t.ctx.extensions.list()[0]).toMatchObject({ error: null });
    const get = async (url: string) => (await t!.req({ method: 'GET', url: `/api/ext/probe${url}`, cookie: t!.token })).json();

    const net = await get('/net');
    expect(net.out).toEqual(Array(3).fill('Die Adresse muss ein Text sein.'));
    expect(net.n).toBe(0);
    expect(await get('/mail')).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0].to)).not.toContain('199@');
    const saved = await get('/save');
    expect(JSON.stringify(saved)).not.toContain('javascript');
    expect(saved.id).toBeGreaterThan(0);
    expect(await get('/ctx')).toEqual({ db: 'undefined', name: 'probe', types: true });
  });
});
