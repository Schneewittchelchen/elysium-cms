import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { MailError, type MailTransportFactory } from '../src/core/mail';
import { defineExtension, type ExtensionMail } from '../src/extensions/sdk';

/** Mails aus Extensions: `ctx.mail` mit Prüfung der Adressen, Standard-Layout und Limit je Extension */
let t: TestApp;
afterEach(async () => {
  vi.useRealTimers();
  await t?.close();
});

const PUBLIC = 'https://cms.example.com';
const SMTP = { host: 'smtp.example.com', port: 587, security: 'starttls', user: 'cms', password: 'mail-geheim', fromAddress: 'cms@example.com', fromName: 'Elysium' };
const LIMIT = 'Zu viele Mails in kurzer Zeit – höchstens 60 pro Stunde.';

const api = (method: string, url: string, payload?: unknown) => t.req({ method: method as 'GET', url, payload: payload as object, cookie: t.token });

/** App mit eingeschalteter Test-Extension; `mail` ist deren `ctx.mail` */
async function setup(opts: { publicUrl?: string | null; smtp?: boolean; trial?: boolean; transport?: MailTransportFactory } = {}) {
  let mail: ExtensionMail | null = null;
  const def = defineExtension({
    name: 'mail-test',
    version: '1.0.0',
    setup(ctx) {
      mail = ctx.mail;
    },
  });
  const publicUrl = opts.publicUrl === undefined ? PUBLIC : opts.publicUrl;
  t = await createTestApp({ ...(opts.transport ? { mailTransport: opts.transport } : { mail: 'capture' }), extensions: [def], config: { ...(publicUrl ? { publicUrl } : {}), ...(opts.trial ? { trial: true } : {}) } });
  expect((await api('POST', '/api/admin/extensions/mail-test/enable')).statusCode).toBe(200);
  if (opts.smtp !== false) {
    const res = await api('PUT', '/api/admin/mail', SMTP);
    expect(res.statusCode, res.body).toBe(200);
  }
  return mail!;
}

const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error);

describe('ctx.mail', () => {
  it('sends a mail in the standard layout', async () => {
    const mail = await setup();
    expect(mail.available()).toBe(true);
    await mail.send({ to: 'a@example.com', subject: 'Hallo', text: 'Zeile 1\nZeile 2\n\nAbsatz', link: { url: 'https://cms.example.com/admin/x', label: 'Öffnen' } });
    expect(t.mails).toHaveLength(1);
    const [m] = t.mails;
    expect(m!.to).toBe('a@example.com');
    expect(m!.subject).toBe('Hallo');
    expect(m!.html).toContain('Zeile 1<br>Zeile 2');
    expect(m!.html).toContain('<p style="margin:0 0 16px">Absatz</p>');
    expect(m!.html).toContain('href="https://cms.example.com/admin/x"');
    expect(m!.html).toContain('>Öffnen</a>');
    expect(m!.text).toContain('Zeile 1\nZeile 2\n\nAbsatz');
    expect(m!.text).toContain('https://cms.example.com/admin/x');
  });

  it('sends one mail to several recipients and keeps the reply-to address', async () => {
    const mail = await setup();
    await mail.send({ to: ['a@example.com', 'b@example.com'], subject: 'Neu', text: 'Text', replyTo: 'kunde@example.org' });
    expect(t.mails).toHaveLength(1);
    expect(t.mails[0]).toMatchObject({ to: 'a@example.com, b@example.com', replyTo: 'kunde@example.org' });
  });

  it('escapes html', async () => {
    const mail = await setup();
    await mail.send({ to: 'a@example.com', subject: 'Hallo', text: '<script>alert(1)</script>', link: { url: 'https://cms.example.com/?a=1&b="2"', label: '<b>Los</b>' } });
    const html = t.mails[0]!.html;
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;b&gt;Los&lt;/b&gt;');
    expect(html).toContain('href="https://cms.example.com/?a=1&amp;b=&quot;2&quot;"');
  });

  it('rejects bad recipients and reply-to', async () => {
    const mail = await setup();
    const base = { to: 'a@example.com', subject: 'Hallo', text: 'Text' };
    const eleven = Array.from({ length: 11 }, (_, i) => `p${i}@example.com`);
    const bad = [
      { ...base, to: 'kein-mail' },
      { ...base, to: [] },
      { ...base, to: eleven },
      { ...base, to: 'a@example.com, b@example.com' },
      { ...base, replyTo: 'a@example.com\r\nBcc: x@evil.test' },
      { ...base, replyTo: 'kein-mail' },
      { ...base, link: { url: 'javascript:alert(1)', label: 'Los' } },
      { ...base, link: { url: 'nicht/absolut', label: 'Los' } },
    ];
    for (const m of bad) {
      const err = await failure(mail.send(m));
      expect(err, JSON.stringify(m)).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(MailError);
    }
    expect(t.mails).toHaveLength(0);
  });

  it('limits to 60 per hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-07T10:00:00Z') });
    const mail = await setup();
    const m = { to: 'a@example.com', subject: 'Hallo', text: 'Text' };
    // Abgelehnte Aufrufe zählen nicht
    expect(await failure(mail.send({ ...m, to: 'kein-mail' }))).toBeInstanceOf(Error);
    for (let i = 0; i < 60; i++) await mail.send(m);
    const err = await failure(mail.send(m));
    expect(err).toBeInstanceOf(MailError);
    expect(err!.message).toBe(LIMIT);
    expect(t.mails).toHaveLength(60);
    // Eine Stunde später ist wieder Platz
    vi.setSystemTime(new Date('2026-12-07T11:00:01Z'));
    await mail.send(m);
    expect(t.mails).toHaveLength(61);
  });

  it('calls refused before sending do not count', async () => {
    const mail = await setup();
    const m = { to: 'a@example.com', subject: 'Hallo', text: 'Text' };
    expect((await api('PUT', '/api/admin/mail/enabled', { enabled: false })).statusCode).toBe(200);
    for (let i = 0; i < 3; i++) expect((await failure(mail.send(m)))!.message).toBe('Der Mail-Versand ist ausgeschaltet.');
    expect((await api('PUT', '/api/admin/mail/enabled', { enabled: true })).statusCode).toBe(200);
    for (let i = 0; i < 60; i++) await mail.send(m);
    expect((await failure(mail.send(m)))!.message).toBe(LIMIT);
    expect(t.mails).toHaveLength(60);
  });

  it('failed attempts at the mail server count', async () => {
    // Ein Mail-Server, der nicht antwortet: Jeder Versuch zählt, sonst bremste nichts eine Extension, die es immer wieder versucht
    let reachable = false;
    const sent: string[] = [];
    const mail = await setup({
      transport: () => ({
        sendMail: async (m) => {
          if (!reachable) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNECTION' });
          sent.push(m.to);
        },
      }),
    });
    const m = { to: 'a@example.com', subject: 'Hallo', text: 'Text' };
    for (let i = 0; i < 10; i++) {
      const err = await failure(mail.send(m));
      expect(err).toBeInstanceOf(MailError);
      expect(err!.message).toBe('Mail-Server nicht erreichbar – Server und Port prüfen.');
    }
    reachable = true;
    for (let i = 0; i < 50; i++) await mail.send(m);
    expect((await failure(mail.send(m)))!.message).toBe(LIMIT);
    expect(sent).toHaveLength(50);
  });

  it('respects the switch and the trial run', async () => {
    const mail = await setup();
    expect((await api('PUT', '/api/admin/mail/enabled', { enabled: false })).statusCode).toBe(200);
    expect(mail.available()).toBe(false);
    const off = await failure(mail.send({ to: 'a@example.com', subject: 'Hallo', text: 'Text' }));
    expect(off).toBeInstanceOf(MailError);
    expect(off!.message).toBe('Der Mail-Versand ist ausgeschaltet.');
    expect(t.mails).toHaveLength(0);
    await t.close();

    const trial = await setup({ trial: true });
    expect(trial.available()).toBe(false);
    const err = await failure(trial.send({ to: 'a@example.com', subject: 'Hallo', text: 'Text' }));
    expect(err).toBeInstanceOf(MailError);
    expect(err!.message).toBe('Beim Probelauf eines Updates werden keine Mails gesendet.');
    expect(t.mails).toHaveLength(0);
  });

  it('lang picks account, then site language, then English', async () => {
    const mail = await setup();
    const res = await api('POST', '/api/admin/users', { name: 'Fran', email: 'fran@example.com', password: 'auch-geheim-456', uiLanguage: 'fr', roleIds: [] });
    expect(res.statusCode, res.body).toBe(200);
    expect(mail.lang('Fran@Example.com')).toBe('fr');
    expect(mail.lang('fremd@example.org')).toBe('de');
    t.ctx.settings.setSite({ ...t.ctx.settings.site(), languages: [{ code: 'pt', name: 'Português' }] });
    expect(mail.lang('fremd@example.org')).toBe('en');
    // Die Sprache der Mail folgt `lang` – hier der Hinweis unter dem Knopf
    await mail.send({ to: 'fran@example.com', subject: 'Salut', text: 'Texte', lang: mail.lang('fran@example.com'), link: { url: `${PUBLIC}/admin`, label: 'Ouvrir' } });
    expect(t.mails[0]!.html).toContain('<html lang="fr">');
  });

  it('adminUrl', async () => {
    const mail = await setup();
    expect(mail.adminUrl('/ext/forms/einsendungen')).toBe('https://cms.example.com/admin/ext/forms/einsendungen');
    await t.close();
    const without = await setup({ publicUrl: null, smtp: false });
    expect(without.adminUrl('/ext/forms/einsendungen')).toBeNull();
  });
});
