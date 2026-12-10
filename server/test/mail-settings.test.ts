import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN, createTestApp, type TestApp } from './helpers';
import type { SmtpConfig } from '../src/core/mail';

const BODY = {
  host: 'smtp.example.com',
  port: 587,
  security: 'starttls',
  user: 'cms',
  password: 'sehr-geheimes-mailpasswort',
  fromAddress: 'cms@example.com',
  fromName: 'Elysium',
  baseUrl: 'https://cms.example.com',
};
const ENV_SMTP: SmtpConfig = { host: 'smtp.env.example', port: 465, security: 'tls', user: 'env', password: 'env-geheim', fromAddress: 'env@example.com', fromName: null };

let t: TestApp | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

const get = (app: TestApp, cookie = app.token) => app.req({ method: 'GET', url: '/api/admin/mail', cookie });
const put = (app: TestApp, payload: unknown, cookie = app.token) => app.req({ method: 'PUT', url: '/api/admin/mail', payload: payload as object, cookie });
const setEnabled = (app: TestApp, enabled: unknown, cookie = app.token) => app.req({ method: 'PUT', url: '/api/admin/mail/enabled', payload: { enabled } as object, cookie });

describe('mail settings API', () => {
  it('GET never returns the password', async () => {
    t = await createTestApp({ config: { publicUrl: undefined } });
    const before = await get(t);
    expect(before.statusCode).toBe(200);
    expect(before.json()).toEqual({ source: 'none', configured: false, enabled: true, available: false, smtp: null, passwordSet: false, baseUrl: null, baseUrlFromEnv: false, plainTextRefused: false });

    const saved = await put(t, BODY);
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain(BODY.password);
    const res = await get(t);
    expect(res.body).not.toContain(BODY.password);
    expect(res.json()).toEqual({
      source: 'settings',
      configured: true,
      enabled: true,
      available: true,
      smtp: { host: 'smtp.example.com', port: 587, security: 'starttls', user: 'cms', fromAddress: 'cms@example.com', fromName: 'Elysium' },
      passwordSet: true,
      baseUrl: 'https://cms.example.com',
      baseUrlFromEnv: false,
      plainTextRefused: false,
    });
  });

  it('PUT without password keeps it', async () => {
    t = await createTestApp({ config: { publicUrl: undefined } });
    await put(t, BODY);
    const { password: _, ...withoutPassword } = BODY;
    expect((await put(t, { ...withoutPassword, port: 2525, fromName: 'Neu' })).statusCode).toBe(200);
    expect(t.ctx.mail.smtp()).toMatchObject({ port: 2525, fromName: 'Neu', password: BODY.password });
    // null löscht es – zusammen mit dem Benutzernamen, der ohne Passwort nichts nützt
    expect((await put(t, { ...withoutPassword, password: null })).statusCode).toBe(422);
    expect(t.ctx.mail.smtp()?.password).toBe(BODY.password);
    expect((await put(t, { ...withoutPassword, user: null, password: null })).statusCode).toBe(200);
    expect(t.ctx.mail.smtp()?.password).toBeNull();
    expect((await get(t)).json().passwordSet).toBe(false);
  });

  it('an empty password field keeps the stored one', async () => {
    t = await createTestApp({ config: { publicUrl: undefined } });
    await put(t, BODY);
    // Ein leeres Feld im Formular heißt „nicht geändert“
    expect((await put(t, { ...BODY, password: '' })).statusCode).toBe(200);
    expect(t.ctx.mail.smtp()?.password).toBe(BODY.password);
    // Gilt aber nur für denselben Server – für einen anderen muss es neu angegeben werden
    expect((await put(t, { ...BODY, host: 'mail.other.example', password: '' })).statusCode).toBe(422);
    expect(t.ctx.mail.smtp()).toMatchObject({ host: BODY.host, password: BODY.password });
  });

  it('logs only real changes', async () => {
    t = await createTestApp({ config: { publicUrl: undefined } });
    const count = () => (t!.ctx.db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'mail.settings'").get() as { c: number }).c;
    await put(t, BODY);
    expect(count()).toBe(1);
    // Nochmals gespeichert, ohne etwas zu ändern (auch ohne Passwort)
    const { password: _, ...withoutPassword } = BODY;
    expect((await put(t, BODY)).statusCode).toBe(200);
    expect((await put(t, withoutPassword)).statusCode).toBe(200);
    expect(count()).toBe(1);
    await put(t, { ...BODY, fromName: 'Neu' });
    expect(count()).toBe(2);
  });

  it('a new server needs the password again', async () => {
    t = await createTestApp({ config: { publicUrl: undefined } });
    await put(t, BODY);
    const { password: _, ...withoutPassword } = BODY;
    // Sonst ginge das gespeicherte Passwort an einen anderen Server
    const moved = await put(t, { ...withoutPassword, host: 'mail.other.example' });
    expect(moved.statusCode).toBe(422);
    expect(moved.json().details.fields.password).toBe('Bitte das Passwort angeben');
    expect(t.ctx.mail.smtp()).toMatchObject({ host: BODY.host, password: BODY.password });
    // Auch ohne Benutzername wandert es nicht mit
    expect((await put(t, { ...withoutPassword, host: 'mail.other.example', user: null })).statusCode).toBe(200);
    expect(t.ctx.mail.smtp()).toMatchObject({ host: 'mail.other.example', password: null });
  });

  it('PUT with env config only changes baseUrl', async () => {
    t = await createTestApp({ config: { smtp: ENV_SMTP, publicUrl: undefined } });
    const res = await put(t, BODY);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe('Die Werte für den Mail-Server kommen aus Umgebungsvariablen und lassen sich hier nicht ändern.');
    expect(t.ctx.mail.baseUrl()).toBeNull();

    expect((await put(t, { baseUrl: 'https://cms.example.com/' })).statusCode).toBe(200);
    const view = (await get(t)).json();
    expect(view).toMatchObject({ source: 'env', configured: true, passwordSet: true, baseUrl: 'https://cms.example.com', baseUrlFromEnv: false });
    expect(view.smtp).toEqual({ host: 'smtp.env.example', port: 465, security: 'tls', user: 'env', fromAddress: 'env@example.com', fromName: null });
    expect(JSON.stringify(view)).not.toContain('env-geheim');
    // Die gespeicherten SMTP-Werte bleiben, wie sie sind (hier: keine)
    expect(t.ctx.settings.get<Record<string, unknown>>('mail', {})).toEqual({ baseUrl: 'https://cms.example.com' });
  });

  it('env without sender and link address shows what is missing', async () => {
    // Die Felder sind gesperrt – der Reiter nennt dann die fehlenden Variablen, dafür braucht er die leeren Werte
    t = await createTestApp({ config: { smtp: { ...ENV_SMTP, fromAddress: '' }, publicUrl: undefined } });
    expect((await get(t)).json()).toMatchObject({ source: 'env', configured: false, smtp: { host: 'smtp.env.example', fromAddress: '' }, baseUrl: null, baseUrlFromEnv: false, plainTextRefused: false });
  });

  it('env with plain text to a remote server is not set up, and says why', async () => {
    t = await createTestApp({ config: { smtp: { ...ENV_SMTP, security: 'none', port: 25 }, publicUrl: 'https://cms.example.com' } });
    expect((await get(t)).json()).toMatchObject({ source: 'env', configured: false, plainTextRefused: true });
    expect((await t.req({ method: 'GET', url: '/api/meta' })).json().mail).toBe(false);
    await t.close();
    t = await createTestApp({ config: { smtp: { ...ENV_SMTP, host: 'mailpit', security: 'none', port: 1025 }, publicUrl: 'https://cms.example.com' } });
    expect((await get(t)).json()).toMatchObject({ configured: true, plainTextRefused: false });
  });

  it('base URL from the environment cannot be changed here', async () => {
    t = await createTestApp({ config: { publicUrl: 'https://public.example' } });
    expect((await get(t)).json()).toMatchObject({ baseUrl: 'https://public.example', baseUrlFromEnv: true });
    const res = await put(t, BODY);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe('Die Adresse für Links kommt aus der Umgebungsvariable ELYSIUM_PUBLIC_URL und lässt sich hier nicht ändern.');
    const { baseUrl: _, ...withoutBaseUrl } = BODY;
    expect((await put(t, withoutBaseUrl)).statusCode).toBe(200);
    expect((await get(t)).json()).toMatchObject({ configured: true, baseUrl: 'https://public.example' });
  });

  it('validates the values', async () => {
    t = await createTestApp({ config: { publicUrl: undefined } });
    const invalid = async (patch: Record<string, unknown>, field: string) => {
      const res = await put(t!, { ...BODY, ...patch });
      expect(res.statusCode, JSON.stringify(patch)).toBe(422);
      expect(Object.keys(res.json().details.fields), JSON.stringify(patch)).toContain(field);
    };
    // Zeilenumbrüche würden im Mail-Kopf zu neuen Kopfzeilen
    await invalid({ host: 'smtp.example.com\r\nX: y' }, 'host');
    await invalid({ user: 'cms\nX' }, 'user');
    await invalid({ password: 'a\rb' }, 'password');
    await invalid({ fromName: 'Elysium\r\nBcc: x@example.com' }, 'fromName');
    await invalid({ fromAddress: 'cms@example.com\r\nBcc: x@example.com' }, 'fromAddress');
    await invalid({ baseUrl: 'https://cms.example.com\n/x' }, 'baseUrl');
    await invalid({ fromAddress: 'keine-adresse' }, 'fromAddress');
    await invalid({ port: 0 }, 'port');
    await invalid({ port: 65536 }, 'port');
    await invalid({ security: 'ssl' }, 'security');
    await invalid({ baseUrl: 'ftp://cms.example.com' }, 'baseUrl');
    await invalid({ baseUrl: 'https://cms.example.com/?x=1' }, 'baseUrl');
    await invalid({ host: '' }, 'host');
    // Längen mit deutscher Meldung
    for (const [field, value] of [['host', 'a'.repeat(201)], ['user', 'a'.repeat(201)], ['password', 'a'.repeat(201)], ['fromName', 'a'.repeat(201)], ['fromAddress', `cms@${`${'a'.repeat(50)}.`.repeat(4)}com`], ['baseUrl', `https://cms.example.com/${'a'.repeat(190)}`]] as const) {
      const res = await put(t, { ...BODY, [field]: value });
      expect(res.statusCode, field).toBe(422);
      expect(res.json().details.fields[field], field).toBe('Höchstens 200 Zeichen');
    }
    expect(t.ctx.settings.get('mail', null)).toBeNull();

    // Unverschlüsselt nur zu einem lokalen Mail-Server – schon beim Speichern
    const plain = await put(t, { ...BODY, security: 'none' });
    expect(plain.statusCode).toBe(400);
    expect(plain.json().message).toMatch(/^Ohne Verschlüsselung/);
    expect((await put(t, { ...BODY, host: 'mailpit', port: 1025, security: 'none', user: null, password: null })).statusCode).toBe(200);

    // Schrägstrich am Ende fällt weg, leere Felder werden zu null
    expect((await put(t, { ...BODY, baseUrl: 'https://cms.example.com/elysium/', user: '', fromName: '' })).statusCode).toBe(200);
    expect((await get(t)).json()).toMatchObject({ baseUrl: 'https://cms.example.com/elysium', smtp: { user: null, fromName: null } });
    expect((await put(t, { ...BODY, baseUrl: null })).statusCode).toBe(200);
    expect((await get(t)).json()).toMatchObject({ baseUrl: null, configured: false });
  });

  it('a user name needs a password', async () => {
    t = await createTestApp({ config: { publicUrl: undefined } });
    // Ohne Passwort scheiterte erst das Senden an der Anmeldung – also schon beim Speichern melden
    for (const password of [undefined, '', null]) {
      const res = await put(t, { ...BODY, password });
      expect(res.statusCode, String(password)).toBe(422);
      expect(res.json().details.fields.password, String(password)).toBe('Bitte das Passwort angeben');
    }
    expect(t.ctx.settings.get('mail', null)).toBeNull();
    // Ohne Benutzername braucht es keins (etwa ein Mail-Server im eigenen Netz)
    expect((await put(t, { ...BODY, user: null, password: undefined })).statusCode).toBe(200);
    // Ist eins gespeichert, bleibt es beim Speichern ohne Angabe …
    expect((await put(t, BODY)).statusCode).toBe(200);
    expect((await put(t, { ...BODY, password: undefined })).statusCode).toBe(200);
    expect((await get(t)).json()).toMatchObject({ passwordSet: true, configured: true });
    // … aber nur für denselben Server
    const moved = await put(t, { ...BODY, host: 'smtp.other.example', password: undefined });
    expect(moved.statusCode).toBe(422);
    expect(moved.json().details.fields.password).toBe('Bitte das Passwort angeben');
    expect((await get(t)).json().smtp.host).toBe('smtp.example.com');
  });

  it('is not set up while the password for the user name is missing', async () => {
    // Aus älteren Ständen oder von Hand gespeichert: Benutzername ohne Passwort
    t = await createTestApp({ config: { publicUrl: undefined } });
    t.ctx.settings.set('mail', { ...BODY, password: null });
    expect((await get(t)).json()).toMatchObject({ configured: false, available: false, passwordSet: false, smtp: { user: 'cms' } });
    expect((await t.req({ method: 'GET', url: '/api/meta' })).json().mail).toBe(false);
  });

  it('refuses addresses of internal services of the server as mail server', async () => {
    // Etwa die Metadaten-Adresse eines Cloud-Anbieters: Dorthin soll auch der Mail-Versand keine Verbindung aufbauen
    t = await createTestApp({ config: { publicUrl: undefined } });
    for (const host of ['169.254.169.254', '[fd00:ec2::254]', '100.100.100.200']) {
      const res = await put(t, { ...BODY, host });
      expect(res.statusCode, host).toBe(400);
      expect(res.json().message, host).toBe('Diese Adresse ist als Mail-Server gesperrt (interne Dienste des Servers).');
    }
    expect(t.ctx.settings.get('mail', null)).toBeNull();
    // Von Hand gespeichert: gilt als nicht eingerichtet, und gesendet wird nichts
    t.ctx.settings.set('mail', { ...BODY, host: '169.254.169.254' });
    expect((await get(t)).json()).toMatchObject({ configured: false, available: false });
    const err = (await t.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '' }, { evenIfOff: true }).catch((e: unknown) => e)) as { message: string; refused: boolean };
    expect(err.message).toBe('Diese Adresse ist als Mail-Server gesperrt (interne Dienste des Servers).');
    expect(err.refused).toBe(true);
    expect(t.mails).toHaveLength(0);
    // Der eigene Rechner und das interne Netz bleiben erlaubt – dort stehen Mail-Server häufig
    expect((await put(t, { ...BODY, host: '10.0.0.5' })).statusCode).toBe(200);
    expect((await put(t, { ...BODY, host: '127.0.0.1', port: 1025, security: 'none', user: null, password: null })).statusCode).toBe(200);
  });

  it('meta reports mail only when complete', async () => {
    t = await createTestApp({ config: { publicUrl: undefined } });
    const meta = async () => (await t!.req({ method: 'GET', url: '/api/meta' })).json().mail;
    expect(await meta()).toBe(false);
    await put(t, { ...BODY, baseUrl: null });
    expect(await meta()).toBe(false);
    await put(t, BODY);
    expect(await meta()).toBe(true);
  });

  it('needs settings.manage', async () => {
    t = await createTestApp();
    const role = (await t.req({ method: 'POST', url: '/api/admin/roles', payload: { name: 'Schreiben', permissions: ['pages.view', 'pages.edit'] }, cookie: t.token })).json() as { id: number };
    await t.req({ method: 'POST', url: '/api/admin/users', payload: { name: 'Eva Editor', email: 'eva@example.com', password: 'auch-geheim-456', roleIds: [role.id] }, cookie: t.token });
    const eva = await t.login('eva@example.com', 'auch-geheim-456');
    expect((await get(t, eva)).statusCode).toBe(403);
    expect((await put(t, BODY, eva)).statusCode).toBe(403);
    expect((await t.req({ method: 'POST', url: '/api/admin/mail/test', cookie: eva })).statusCode).toBe(403);
    expect((await get(t, '')).statusCode).toBe(401);
  });

  it('changing the mail server or the address for links needs an administrator', async () => {
    t = await createTestApp({ mail: 'capture', config: { publicUrl: undefined } });
    await put(t, BODY);
    const role = (await t.req({ method: 'POST', url: '/api/admin/roles', payload: { name: 'Einstellungen', permissions: ['settings.manage'] }, cookie: t.token })).json() as { id: number };
    await t.req({ method: 'POST', url: '/api/admin/users', payload: { name: 'Sam Settings', email: 'sam@example.com', password: 'auch-geheim-456', roleIds: [role.id] }, cookie: t.token });
    const sam = await t.login('sam@example.com', 'auch-geheim-456');
    // Wer den Mail-Server oder die Adresse für Links umstellt, bekäme die Mail zum Zurücksetzen des Admin-Passworts
    const moved = await put(t, { ...BODY, host: 'smtp.angreifer.example', password: 'x-geheim-123456' }, sam);
    expect(moved.statusCode).toBe(403);
    expect((moved.json() as { message: string }).message).toMatch(/Administrator/);
    expect((await put(t, { ...BODY, baseUrl: 'https://angreifer.example' }, sam)).statusCode).toBe(403);
    expect(t.ctx.mail.smtp()).toMatchObject({ host: 'smtp.example.com' });
    expect(t.ctx.mail.baseUrl()).toBe('https://cms.example.com');
    // Ansehen, der Schalter und die Test-Mail bleiben beim Recht „Einstellungen ändern“
    expect((await get(t, sam)).statusCode).toBe(200);
    expect((await t.req({ method: 'POST', url: '/api/admin/mail/test', cookie: sam })).statusCode).toBe(200);
    expect((await setEnabled(t, false, sam)).statusCode).toBe(200);
  });

  it('test mail goes to me', async () => {
    t = await createTestApp({ mail: 'capture', config: { publicUrl: undefined } });
    // Ohne Einrichtung: klare Meldung statt Versand
    const missing = await t.req({ method: 'POST', url: '/api/admin/mail/test', cookie: t.token });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().message).toBe('Der Mail-Versand ist nicht eingerichtet.');

    await put(t, BODY);
    // In der Sprache der Person, die angemeldet ist
    t.ctx.db.prepare('UPDATE users SET ui_language = ? WHERE email = ?').run('en', ADMIN.email);
    const res = await t.req({ method: 'POST', url: '/api/admin/mail/test', cookie: t.token });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(t.mails).toHaveLength(1);
    expect(t.mails[0]).toMatchObject({ to: ADMIN.email, subject: 'Test email from Testseite', from: '"Elysium" <cms@example.com>' });
    // Nennt die Adresse, zu der Links in Mails führen
    expect(t.mails[0]!.text).toContain('Links in emails lead to https://cms.example.com');
    const audit = t.ctx.db.prepare("SELECT action FROM audit_log WHERE action LIKE 'mail.%' ORDER BY id").all() as { action: string }[];
    // Auch der missglückte Versuch steht im Protokoll
    expect(audit.map((a) => a.action)).toEqual(['mail.test', 'mail.settings', 'mail.test']);
  });

  it('test mail reports the server reply separately', async () => {
    const reply = '550 5.7.1 Sender address rejected';
    t = await createTestApp({ config: { publicUrl: undefined }, mailTransport: () => ({ sendMail: () => Promise.reject(Object.assign(new Error('rejected'), { code: 'EENVELOPE', response: reply })) }) });
    await put(t, BODY);
    const res = await t.req({ method: 'POST', url: '/api/admin/mail/test', cookie: t.token });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'BAD_REQUEST', message: 'Die Mail konnte nicht gesendet werden.', details: { detail: reply } });
  });

  it('a failed test mail logs the original error, the answer stays a fixed sentence', async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const refused = () => ({ sendMail: () => Promise.reject(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:587'), { code: 'ECONNECTION' })) });
    t = await createTestApp({ config: { publicUrl: undefined, logLevel: 'warn' }, logStream: stream, mailTransport: refused });
    await put(t, BODY);
    const res = await t.req({ method: 'POST', url: '/api/admin/mail/test', cookie: t.token });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe('Mail-Server nicht erreichbar – Server und Port prüfen.');
    expect(res.body).not.toContain('ECONNREFUSED');
    const entries = lines.join('').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { msg?: string; cause?: unknown });
    expect(entries.find((e) => e.msg === 'Test-Mail nicht gesendet')?.cause).toEqual({ code: 'ECONNECTION', message: 'connect ECONNREFUSED 10.0.0.1:587' });
  });

  it('the switch turns sending off and on, and is logged', async () => {
    t = await createTestApp({ config: { publicUrl: undefined } });
    await put(t, BODY);
    const entries = () => t!.ctx.db.prepare("SELECT summary FROM audit_log WHERE action = 'mail.enabled' ORDER BY id").all() as { summary: string }[];
    const off = await setEnabled(t, false);
    expect(off.statusCode, off.body).toBe(200);
    expect(off.json()).toMatchObject({ enabled: false, configured: true, available: false });
    expect((await t.req({ method: 'GET', url: '/api/meta' })).json().mail).toBe(false);
    expect(entries()).toEqual([{ summary: 'Mail-Versand ausgeschaltet' }]);
    // Nochmals aus: keine Änderung, kein zweiter Eintrag
    expect((await setEnabled(t, false)).statusCode).toBe(200);
    expect(entries()).toHaveLength(1);
    const on = await setEnabled(t, true);
    expect(on.json()).toMatchObject({ enabled: true, configured: true, available: true });
    expect(entries()).toEqual([{ summary: 'Mail-Versand ausgeschaltet' }, { summary: 'Mail-Versand eingeschaltet' }]);
    expect((await t.req({ method: 'GET', url: '/api/meta' })).json().mail).toBe(true);
    // Die übrigen Werte bleiben, wie sie sind
    expect(t.ctx.mail.smtp()).toMatchObject({ host: BODY.host, password: BODY.password });
    // Nur true oder false
    expect((await setEnabled(t, 'nein')).statusCode).toBe(422);
  });

  it('saving server values keeps the switch off', async () => {
    t = await createTestApp({ config: { publicUrl: undefined } });
    await put(t, BODY);
    await setEnabled(t, false);
    const saved = await put(t, { ...BODY, fromName: 'Neu' });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ enabled: false, available: false });
    expect(t.ctx.mail.enabled()).toBe(false);
  });

  it('the switch works with env config', async () => {
    t = await createTestApp({ config: { smtp: ENV_SMTP, publicUrl: 'https://cms.example.com' } });
    expect((await get(t)).json()).toMatchObject({ source: 'env', configured: true, enabled: true, available: true });
    const off = await setEnabled(t, false);
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ source: 'env', configured: true, enabled: false, available: false });
    expect(t.ctx.settings.get<Record<string, unknown>>('mail', {})).toEqual({ enabled: false });
    // Auch ohne Einrichtung lässt sich der Schalter setzen
    await t.close();
    t = await createTestApp({ config: { publicUrl: undefined } });
    expect((await setEnabled(t, false)).json()).toMatchObject({ source: 'none', enabled: false, available: false });
  });

  it('test mail still goes out when switched off', async () => {
    t = await createTestApp({ mail: 'capture', config: { publicUrl: undefined } });
    await put(t, BODY);
    await setEnabled(t, false);
    const res = await t.req({ method: 'POST', url: '/api/admin/mail/test', cookie: t.token });
    expect(res.statusCode, res.body).toBe(200);
    expect(t.mails).toHaveLength(1);
  });

  it('the switch needs settings.manage', async () => {
    t = await createTestApp();
    const role = (await t.req({ method: 'POST', url: '/api/admin/roles', payload: { name: 'Schreiben', permissions: ['pages.view', 'pages.edit'] }, cookie: t.token })).json() as { id: number };
    await t.req({ method: 'POST', url: '/api/admin/users', payload: { name: 'Eva Editor', email: 'eva@example.com', password: 'auch-geheim-456', roleIds: [role.id] }, cookie: t.token });
    const eva = await t.login('eva@example.com', 'auch-geheim-456');
    expect((await setEnabled(t, false, eva)).statusCode).toBe(403);
    expect(t.ctx.mail.enabled()).toBe(true);
  });
});
