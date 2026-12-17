import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN, createTestApp, type TestApp } from './helpers';
import { Authenticator, ORIGIN } from './passkey-device';
import { createLink, dropLink, voidOlderLinks } from '../src/auth/links';
import { setPasswordFromCli } from '../src/core/cli-actions';
import { hashPassword } from '../src/lib/crypto';
import { totpAt, totpStep } from '../src/auth/totp';
import { hideTokens } from '../src/app';

/** „Passwort vergessen“ und Passwort setzen über einen Einmal-Link */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const PUBLIC = 'https://cms.example.com';
const SMTP = { host: 'smtp.example.com', port: 587, security: 'starttls', user: 'cms', password: 'mail-geheim', fromAddress: 'cms@example.com', fromName: 'Elysium' };
const EDITOR = { name: 'Eva Redakteurin', email: 'eva@example.com', password: 'auch-geheim-456' };
const NEW_PASSWORD = 'ganz-neues-passwort-1';

const api = (method: string, url: string, payload?: unknown, cookie: string | null = t.token, headers: Record<string, string> = {}) =>
  t.req({ method: method as 'GET', url, payload: payload as object, cookie: cookie ?? undefined, headers });
const forgot = (email: string, headers: Record<string, string> = {}) => api('POST', '/api/auth/forgot', { email }, null, headers);
const getLink = (token: string, headers: Record<string, string> = {}) => api('POST', '/api/auth/link/info', { token }, null, headers);
const useToken = (token: string, password = NEW_PASSWORD, extra: Record<string, unknown> = {}, cookie: string | null = null, headers: Record<string, string> = {}) =>
  api('POST', '/api/auth/link', { token, password, ...extra }, cookie, headers);
const login = (email: string, password: string, extra: Record<string, unknown> = {}) => api('POST', '/api/auth/login', { email, password, ...extra }, null);
const adminId = () => (t.ctx.db.prepare('SELECT id FROM users WHERE email = ?').get(ADMIN.email) as { id: number }).id;
const mailsTo = (email: string) => t.mails.filter((m) => m.to === email);
const tokenOf = (text: string) => /\/admin\/reset#token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';

/** App mit eingerichtetem Mail-Versand (Mails landen in `t.mails`) */
async function setup(opts: Parameters<typeof createTestApp>[0] = { mail: 'capture' }) {
  t = await createTestApp({ ...opts, config: { publicUrl: PUBLIC, ...opts.config } });
  const res = await api('PUT', '/api/admin/mail', SMTP);
  expect(res.statusCode, res.body).toBe(200);
}

async function createEditor(isActive = true) {
  const role = await api('POST', '/api/admin/roles', { name: 'Nur ansehen', permissions: ['pages.view'], pageMounts: [] });
  expect(role.statusCode, role.body).toBe(200);
  const res = await api('POST', '/api/admin/users', { ...EDITOR, roleIds: [(role.json() as { id: number }).id], isActive });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { id: number }).id;
}

/** Log der App mitlesen (JSON-Zeilen von pino) */
function logCapture() {
  const text: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      text.push(String(chunk));
      done();
    },
  });
  const entries = () => text.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { level: number; msg?: string; reason?: string; cause?: unknown });
  return { stream, text: () => text.join(''), entries };
}

/**
 * Die Arbeit von „forgot“ läuft nach der Antwort, der Reihe nach. Ist die Mail an ein anderes Konto angekommen, sind
 * alle Anfragen davor erledigt – so lässt sich auch prüfen, dass etwas *nicht* gesendet wurde.
 */
async function settle(control: string) {
  expect((await forgot(control)).statusCode).toBe(200);
  await vi.waitFor(() => expect(mailsTo(control)).toHaveLength(1));
}

describe('Passwort vergessen', () => {
  it('same answer for known and unknown addresses', async () => {
    await setup();
    const unknown = await forgot('niemand@example.com');
    const known = await forgot(ADMIN.email);
    expect(unknown.statusCode).toBe(200);
    expect(known.statusCode).toBe(unknown.statusCode);
    expect(known.body).toBe(unknown.body);
    expect(known.json()).toEqual({ ok: true });
    await vi.waitFor(() => expect(mailsTo(ADMIN.email)).toHaveLength(1));
    expect(t.mails).toHaveLength(1);
    expect(mailsTo('niemand@example.com')).toHaveLength(0);
    // Die Mail in der Sprache der Person (ohne eigene Wahl: Deutsch), mit dem Namen der Website
    expect(t.mails[0]!.subject).toBe('Neues Passwort für Testseite');
  });

  it('forgot normalises the address', async () => {
    await setup();
    expect((await forgot('  Ada@Example.COM ')).json()).toEqual({ ok: true });
    await vi.waitFor(() => expect(mailsTo(ADMIN.email)).toHaveLength(1));
  });

  it('inactive accounts get no mail', async () => {
    await setup();
    await createEditor(false);
    expect((await forgot(EDITOR.email)).json()).toEqual({ ok: true });
    await settle(ADMIN.email);
    expect(mailsTo(EDITOR.email)).toHaveLength(0);
  });

  it('throttles per account', async () => {
    await setup();
    await createEditor();
    expect((await forgot(ADMIN.email)).json()).toEqual({ ok: true });
    expect((await forgot(ADMIN.email)).json()).toEqual({ ok: true });
    await settle(EDITOR.email);
    await vi.waitFor(() => expect(mailsTo(ADMIN.email)).toHaveLength(1));
    expect(mailsTo(ADMIN.email)).toHaveLength(1);
  });

  it('link points to the public address, never the Host header', async () => {
    await setup();
    await forgot(ADMIN.email, { host: 'evil.example', 'x-forwarded-host': 'evil.example' });
    await vi.waitFor(() => expect(t.mails).toHaveLength(1));
    const { text, html } = t.mails[0]!;
    // Das Token steht hinter „#“: Der Browser schickt es nie an den Server (Log, Proxy) und nie als Referer
    expect(text).toContain(`${PUBLIC}/admin/reset#token=`);
    expect(text).not.toContain('?token=');
    expect(html).not.toContain('?token=');
    expect(text).not.toContain('evil.example');
    expect(html).not.toContain('evil.example');
    // Gespeichert ist nur der Hash des Tokens
    const token = tokenOf(text);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = t.ctx.db.prepare('SELECT token_hash FROM auth_links').all() as { token_hash: string }[];
    expect(stored).toHaveLength(1);
    expect(stored[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored[0]!.token_hash).not.toContain(token);
    // Der Link führt zum Konto
    expect((await getLink(token)).statusCode).toBe(200);
  });

  it('mail failure does not change the answer', async () => {
    const failing = () => ({
      sendMail: async () => {
        throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNECTION' });
      },
    });
    const log = logCapture();
    await setup({ mailTransport: failing, logStream: log.stream, config: { logLevel: 'warn' } });
    // Ein früher geschickter Link gilt weiter, wenn die neue Mail nicht hinausgeht
    const earlier = createLink(t.ctx.db, adminId(), 'reset', null);
    const res = await forgot(ADMIN.email);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    const entry = () =>
      t.ctx.db.prepare("SELECT user_id, entity_id, summary, ip FROM audit_log WHERE action = 'auth.reset.mail-failed'").get() as
        | { user_id: number | null; entity_id: string; summary: string; ip: string | null }
        | undefined;
    await vi.waitFor(() => expect(entry()).toBeTruthy());
    expect(entry()).toMatchObject({ user_id: null, entity_id: String(adminId()), ip: '127.0.0.1' });
    expect(entry()!.summary).toContain('Mail-Server nicht erreichbar');
    // … und im Log des Servers (Warnung, nur der Grund)
    const warning = log.entries().find((e) => e.msg === 'Mail zum Zurücksetzen des Passworts nicht gesendet');
    expect(warning).toMatchObject({ level: 40 });
    expect(warning!.reason).toContain('Mail-Server nicht erreichbar');
    // Der ursprüngliche Fehler steht im Log (der Mail-Server hat nichts geantwortet) – nicht im Aktivitätsprotokoll
    expect(warning!.cause).toEqual({ code: 'ECONNECTION', message: 'connect ECONNREFUSED' });
    expect(entry()!.summary).not.toContain('ECONNREFUSED');
    expect((await getLink(earlier)).statusCode).toBe(200);
    expect(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM auth_links').get()).toEqual({ n: 1 });
  });

  it('a new mail ends the earlier link only once it is out', async () => {
    await setup();
    const earlier = createLink(t.ctx.db, adminId(), 'reset', null);
    expect((await forgot(ADMIN.email)).statusCode).toBe(200);
    await vi.waitFor(() => expect(mailsTo(ADMIN.email)).toHaveLength(1));
    expect((await getLink(earlier)).statusCode).toBe(410);
    expect((await getLink(tokenOf(mailsTo(ADMIN.email)[0]!.text))).statusCode).toBe(200);
  });

  it('404 without mail setup', async () => {
    t = await createTestApp({ mail: 'capture', config: { publicUrl: PUBLIC } });
    const res = await forgot(ADMIN.email);
    expect(res.statusCode).toBe(404);
    expect(t.mails).toHaveLength(0);
  });

  it('404 when sending is switched off, an earlier link still works', async () => {
    await setup();
    const earlier = createLink(t.ctx.db, adminId(), 'reset', null);
    expect((await api('PUT', '/api/admin/mail/enabled', { enabled: false })).statusCode).toBe(200);
    const res = await forgot(ADMIN.email);
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toBe('Der Mail-Versand ist nicht eingerichtet.');
    expect(t.mails).toHaveLength(0);
    // Einlösen braucht keinen Versand
    expect((await useToken(earlier)).statusCode).toBe(200);
    expect((await login(ADMIN.email, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('is rate limited per network', async () => {
    await setup();
    for (let i = 0; i < 5; i++) expect((await forgot(`x${i}@example.com`)).statusCode).toBe(200);
    expect((await forgot('x5@example.com')).statusCode).toBe(429);
    // Ein anderes Netz ist davon nicht betroffen
    expect((await t.req({ method: 'POST', url: '/api/auth/forgot', payload: { email: 'x6@example.com' }, remoteAddress: '203.0.113.9' })).statusCode).toBe(200);
  });
});

describe('Einmal-Link', () => {
  it('shows whose link it is, with a masked address', async () => {
    await setup();
    const res = await getLink(createLink(t.ctx.db, adminId(), 'reset', null));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ kind: 'reset', email: 'a***@example.com', name: ADMIN.name, passkey: false, inactive: false, uiLanguage: null });
    const gone = await getLink('gibt-es-nicht');
    expect(gone.statusCode).toBe(410);
    expect(gone.json().error).toBe('LINK_GONE');
  });

  it('a link works exactly once', async () => {
    await setup();
    const token = createLink(t.ctx.db, adminId(), 'reset', null);
    const first = await useToken(token, 'erstes-passwort-1');
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toEqual({ ok: true, email: ADMIN.email });
    // Keine Sitzung: Danach geht es zur Anmeldung
    expect(first.cookies).toHaveLength(0);
    const second = await useToken(token, 'zweites-passwort-2');
    expect(second.statusCode).toBe(410);
    expect(second.json().error).toBe('LINK_GONE');
    expect((await login(ADMIN.email, 'erstes-passwort-1')).statusCode).toBe(200);
    expect((await login(ADMIN.email, 'zweites-passwort-2')).statusCode).toBe(401);
    expect((await getLink(token)).statusCode).toBe(410);
  });

  it('a double click sets the password once', async () => {
    await setup();
    const token = createLink(t.ctx.db, adminId(), 'reset', null);
    const results = await Promise.all([useToken(token, 'erstes-passwort-1'), useToken(token, 'zweites-passwort-2')]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 410]);
    const winner = results[0]!.statusCode === 200 ? 'erstes-passwort-1' : 'zweites-passwort-2';
    expect((await login(ADMIN.email, winner)).statusCode).toBe(200);
    const done = t.ctx.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auth.reset.done'").get() as { n: number };
    expect(done.n).toBe(1);
  });

  it('expires after one hour', async () => {
    await setup();
    const token = createLink(t.ctx.db, adminId(), 'reset', null);
    const row = t.ctx.db.prepare('SELECT created_at, expires_at FROM auth_links').get() as { created_at: string; expires_at: string };
    expect(Date.parse(row.expires_at) - Date.parse(row.created_at)).toBe(60 * 60_000);
    t.ctx.db.prepare('UPDATE auth_links SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
    expect((await getLink(token)).statusCode).toBe(410);
    expect((await useToken(token)).statusCode).toBe(410);
    expect((await login(ADMIN.email, ADMIN.password)).statusCode).toBe(200);
  });

  it('invitations last seven days', async () => {
    await setup();
    createLink(t.ctx.db, adminId(), 'invite', adminId());
    const row = t.ctx.db.prepare('SELECT created_at, expires_at FROM auth_links').get() as { created_at: string; expires_at: string };
    expect(Date.parse(row.expires_at) - Date.parse(row.created_at)).toBe(7 * 24 * 60 * 60_000);
  });

  it('names the language of the mail, so the page can follow it', async () => {
    await setup();
    t.ctx.db.prepare('UPDATE users SET ui_language = ? WHERE id = ?').run('en', adminId());
    expect((await getLink(createLink(t.ctx.db, adminId(), 'reset', null))).json()).toMatchObject({ uiLanguage: 'en' });
    // Unbekannte Werte nennt die Antwort nicht
    t.ctx.db.prepare('UPDATE users SET ui_language = ? WHERE id = ?').run('xx', adminId());
    expect((await getLink(createLink(t.ctx.db, adminId(), 'reset', null))).json()).toMatchObject({ uiLanguage: null });
  });

  it('only the newest link counts, once its mail is out', async () => {
    await setup();
    const old = createLink(t.ctx.db, adminId(), 'reset', null);
    const fresh = createLink(t.ctx.db, adminId(), 'reset', null);
    // Ein neuer Link allein ändert nichts – erst wenn seine Mail hinaus ist, gelten ältere nicht mehr
    expect((await getLink(old)).statusCode).toBe(200);
    createLink(t.ctx.db, adminId(), 'invite', adminId());
    voidOlderLinks(t.ctx.db, fresh);
    expect((await getLink(old)).statusCode).toBe(410);
    expect((await useToken(old)).statusCode).toBe(410);
    expect((await getLink(fresh)).statusCode).toBe(200);
    // Nur dieselbe Art: Der Einladungs-Link bleibt offen
    expect(t.ctx.db.prepare("SELECT used_at FROM auth_links WHERE kind = 'invite'").get()).toEqual({ used_at: null });
    expect((await useToken(fresh)).statusCode).toBe(200);
  });

  it('two links at once never void each other', async () => {
    await setup();
    const first = createLink(t.ctx.db, adminId(), 'reset', null);
    const second = createLink(t.ctx.db, adminId(), 'reset', null);
    // Die zweite Mail ist zuerst hinaus, dann die erste: Der neueste Link bleibt
    voidOlderLinks(t.ctx.db, second);
    voidOlderLinks(t.ctx.db, first);
    expect((await getLink(first)).statusCode).toBe(410);
    expect((await getLink(second)).statusCode).toBe(200);
  });

  it('a link whose mail failed disappears, the earlier one stays', async () => {
    await setup();
    const earlier = createLink(t.ctx.db, adminId(), 'reset', null);
    const failed = createLink(t.ctx.db, adminId(), 'reset', null);
    dropLink(t.ctx.db, failed);
    expect((await getLink(failed)).statusCode).toBe(410);
    expect((await getLink(earlier)).statusCode).toBe(200);
  });

  it('password change voids reset links', async () => {
    await setup();
    const editorId = await createEditor();
    // Eigenes Passwort im Profil
    const own = createLink(t.ctx.db, adminId(), 'reset', null);
    expect((await api('POST', '/api/auth/password', { currentPassword: ADMIN.password, newPassword: NEW_PASSWORD })).statusCode).toBe(200);
    expect((await getLink(own)).statusCode).toBe(410);
    // Ein Admin setzt das Passwort einer anderen Person
    const other = createLink(t.ctx.db, editorId, 'reset', null);
    expect((await api('PATCH', `/api/admin/users/${editorId}`, { password: 'vom-admin-gesetzt-1' })).statusCode).toBe(200);
    expect((await getLink(other)).statusCode).toBe(410);
    // Über die Kommandozeile
    const cli = createLink(t.ctx.db, editorId, 'reset', null);
    setPasswordFromCli(t.ctx.db, editorId, await hashPassword('per-cli-gesetzt-1'), false);
    expect((await getLink(cli)).statusCode).toBe(410);
  });

  it('ends sessions and revokes tokens', async () => {
    await setup();
    const other = await t.login(ADMIN.email, ADMIN.password);
    const token = await api('POST', '/api/admin/tokens', { name: 'Agent', scope: 'mcp', currentPassword: ADMIN.password });
    expect(token.statusCode, token.body).toBe(200);
    const tokens = () => (t.ctx.db.prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE created_by = ?').get(adminId()) as { n: number }).n;
    expect(tokens()).toBe(1);

    expect((await useToken(createLink(t.ctx.db, adminId(), 'reset', null))).statusCode).toBe(200);
    expect((await api('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await api('GET', '/api/auth/me', undefined, other)).statusCode).toBe(401);
    expect(tokens()).toBe(0);
    expect(t.ctx.db.prepare("SELECT 1 FROM audit_log WHERE action = 'auth.reset.done'").get()).toBeTruthy();
  });

  it('lifts a lock after failed sign-ins', async () => {
    await setup();
    t.ctx.db.prepare('UPDATE users SET failed_logins = 3, locked_until = ? WHERE id = ?').run(new Date(Date.now() + 15 * 60_000).toISOString(), adminId());
    expect((await useToken(createLink(t.ctx.db, adminId(), 'reset', null))).statusCode).toBe(200);
    expect((await login(ADMIN.email, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it("sets the password of the link's account only", async () => {
    await setup();
    const editorId = await createEditor();
    const editorSession = await t.login(EDITOR.email, EDITOR.password);
    // Im selben Browser ist gerade die Administratorin angemeldet
    const res = await useToken(createLink(t.ctx.db, editorId, 'reset', null), NEW_PASSWORD, {}, t.token);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ ok: true, email: EDITOR.email });
    expect((await api('GET', '/api/auth/me')).statusCode).toBe(200);
    expect((await api('GET', '/api/auth/me', undefined, editorSession)).statusCode).toBe(401);
    expect((await login(EDITOR.email, NEW_PASSWORD)).statusCode).toBe(200);
    expect((await login(ADMIN.email, ADMIN.password)).statusCode).toBe(200);
    // Im Protokoll: von wo – aber nicht die Administratorin als Handelnde
    const entry = t.ctx.db.prepare("SELECT user_id, entity_id, ip FROM audit_log WHERE action = 'auth.reset.done'").get();
    expect(entry).toEqual({ user_id: null, entity_id: String(editorId), ip: '127.0.0.1' });
  });

  it('authenticator app is still required', async () => {
    await setup();
    const started = (await api('POST', '/api/auth/totp/setup', { currentPassword: ADMIN.password })).json() as { secret: string };
    expect((await api('POST', '/api/auth/totp/enable', { code: totpAt(started.secret, totpStep()) })).statusCode).toBe(200);
    expect((await useToken(createLink(t.ctx.db, adminId(), 'reset', null))).statusCode).toBe(200);
    const res = await login(ADMIN.email, NEW_PASSWORD);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: false, twoFactor: true });
    expect(res.cookies).toHaveLength(0);
  });

  it('passkey accounts must confirm a passkey', async () => {
    await setup();
    const HOST = { origin: ORIGIN, host: 'localhost:4000' };
    const register = async (device: Authenticator, cookie: string, password: string) => {
      const options = (await api('POST', '/api/auth/passkeys/options', { currentPassword: password }, cookie, HOST)).json() as { id: string; publicKey: { challenge: string } };
      const res = await api('POST', '/api/auth/passkeys', { id: options.id, name: 'Handy', credential: device.create(options.publicKey.challenge) }, cookie, HOST);
      expect(res.statusCode, res.body).toBe(200);
    };
    // Ein Gerät, das bei jeder Nutzung hochzählt
    const device = new Authenticator('ec', true);
    await register(device, t.token, ADMIN.password);
    // Ein Passkey, der einem anderen Konto gehört
    await createEditor();
    const stranger = new Authenticator();
    await register(stranger, await t.login(EDITOR.email, EDITOR.password), EDITOR.password);

    const token = createLink(t.ctx.db, adminId(), 'reset', null);
    type Info = { passkey: boolean; publicKey: { id: string; publicKey: { challenge: string; rpId?: string; allowCredentials: { type: string; id: string }[] } } };
    const info = (await getLink(token, HOST)).json() as Info;
    expect(info.passkey).toBe(true);
    expect(info.publicKey.publicKey.rpId).toBe('localhost');
    expect(info.publicKey.publicKey.allowCredentials).toEqual([{ type: 'public-key', id: device.credentialId.toString('base64url') }]);
    // Ohne Origin (gleiche Adresse, GET): der Browser nimmt seine eigene Adresse
    const plain = (await getLink(token)).json() as Info;
    expect(plain.passkey).toBe(true);
    expect(plain.publicKey.publicKey.rpId).toBeUndefined();

    // Ohne Passkey: nichts geändert, der Link gilt weiter
    const without = await useToken(token, NEW_PASSWORD, {}, null, HOST);
    expect(without.statusCode).toBe(401);
    expect((await getLink(token, HOST)).statusCode).toBe(200);
    // Der Passkey eines anderen Kontos zählt nicht
    const next = (await getLink(token, HOST)).json() as Info;
    const wrong = await useToken(token, NEW_PASSWORD, { passkey: { id: next.publicKey.id, credential: stranger.get(next.publicKey.publicKey.challenge) } }, null, HOST);
    expect(wrong.statusCode).toBe(401);
    expect((await login(ADMIN.email, NEW_PASSWORD)).statusCode).toBe(401);

    const last = (await getLink(token, HOST)).json() as Info;
    const ok = await useToken(token, NEW_PASSWORD, { passkey: { id: last.publicKey.id, credential: device.get(last.publicKey.publicKey.challenge) } }, null, HOST);
    expect(ok.statusCode, ok.body).toBe(200);
    // Der Zähler des Geräts ist übernommen – eine Kopie mit altem Stand fiele beim nächsten Mal auf
    const stored = t.ctx.db.prepare('SELECT counter, last_used_at FROM passkeys WHERE credential_id = ?').get(device.credentialId.toString('base64url')) as {
      counter: number;
      last_used_at: string | null;
    };
    expect(device.counter).toBe(1);
    expect(stored.counter).toBe(1);
    expect(stored.last_used_at).toBeTruthy();
    expect((await login(ADMIN.email, NEW_PASSWORD)).statusCode).toBe(200);
    expect((await getLink(token, HOST)).statusCode).toBe(410);
  });

  it('keeps the token out of the server log', async () => {
    const log = logCapture();
    await setup({ mail: 'capture', logStream: log.stream, config: { logLevel: 'info' } });
    const token = createLink(t.ctx.db, adminId(), 'reset', null);
    expect((await getLink(token)).statusCode).toBe(200);
    // Links aus älteren Mails tragen das Token noch in der Adresse – auch die stehen nur verdeckt im Log
    expect((await api('GET', `/admin/reset?token=${token}`, undefined, null)).statusCode).toBeLessThan(500);
    const requests = log.entries().filter((e) => e.msg === 'incoming request');
    expect(requests.length).toBeGreaterThan(0);
    expect(log.text()).toContain('/admin/reset?token=***');
    expect(log.text()).not.toContain(token);
  });

  it('takes the token only from the request body, never from the address', async () => {
    await setup();
    const token = createLink(t.ctx.db, adminId(), 'reset', null);
    // Die frühere Abfrage mit dem Token in der Adresse gibt es nicht mehr
    const old = await api('GET', `/api/auth/link?token=${token}`, undefined, null);
    expect(old.statusCode).toBe(404);
    expect(old.body).not.toContain('a***@example.com');
    expect((await api('POST', `/api/auth/link/info?token=${token}`, {}, null)).statusCode).toBe(410);
    expect((await api('POST', `/api/auth/link?token=${token}`, { password: NEW_PASSWORD }, null)).statusCode).toBe(422);
    // Der Link gilt weiter
    expect((await getLink(token)).statusCode).toBe(200);
  });

  it('hides tokens in logged addresses', () => {
    expect(hideTokens('/api/auth/link?token=abc_DEF-123')).toBe('/api/auth/link?token=***');
    expect(hideTokens('/admin/reset?x=1&token=abc&y=2')).toBe('/admin/reset?x=1&token=***&y=2');
    expect(hideTokens('/api/pages?preview=1')).toBe('/api/pages?preview=1');
  });
});
