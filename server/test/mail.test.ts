import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { MailError, mailCause, smtpTransport, validateSmtp, type MailSettings, type SmtpConfig } from '../src/core/mail';
import { HttpError } from '../src/lib/errors';
import { loadConfig } from '../src/config';

const SMTP: SmtpConfig = {
  host: 'smtp.example.com',
  port: 587,
  security: 'starttls',
  user: 'cms',
  password: 'geheim',
  fromAddress: 'cms@example.com',
  fromName: 'Elysium',
};
const SETTINGS: MailSettings = { ...SMTP, baseUrl: null };

let t: TestApp | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

describe('MailService', () => {
  it('env wins entirely', async () => {
    t = await createTestApp({ config: { smtp: { host: 'B', port: 25, security: 'none', user: null, password: null, fromAddress: 'env@example.com', fromName: null } } });
    t.ctx.settings.set('mail', { ...SETTINGS, host: 'A' });
    const smtp = t.ctx.mail.smtp();
    expect(smtp?.host).toBe('B');
    expect(t.ctx.mail.source()).toBe('env');
    // Benutzer und Passwort kommen aus der Umgebung (dort nicht gesetzt), nicht aus den Einstellungen
    expect(smtp?.user).toBeNull();
    expect(smtp?.password).toBeNull();
    expect(smtp?.fromAddress).toBe('env@example.com');
  });

  it('reads SMTP from the environment, all or nothing', () => {
    const keys = ['ELYSIUM_SMTP_HOST', 'ELYSIUM_SMTP_PORT', 'ELYSIUM_SMTP_SECURE', 'ELYSIUM_SMTP_USER', 'ELYSIUM_SMTP_PASSWORD', 'ELYSIUM_MAIL_FROM'];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      for (const k of keys) delete process.env[k];
      expect(loadConfig().smtp).toBeUndefined();
      Object.assign(process.env, { ELYSIUM_SMTP_HOST: 'smtp.example.com', ELYSIUM_SMTP_PORT: '465', ELYSIUM_MAIL_FROM: 'Elysium <cms@example.com>' });
      expect(loadConfig().smtp).toEqual({ host: 'smtp.example.com', port: 465, security: 'tls', user: null, password: null, fromAddress: 'cms@example.com', fromName: 'Elysium' });
      Object.assign(process.env, { ELYSIUM_SMTP_PORT: '', ELYSIUM_SMTP_SECURE: 'ssl', ELYSIUM_SMTP_USER: 'u', ELYSIUM_SMTP_PASSWORD: 'p', ELYSIUM_MAIL_FROM: 'cms@example.com' });
      // Unbekannte Verschlüsselung wird nie zu „unverschlüsselt“
      expect(loadConfig().smtp).toEqual({ host: 'smtp.example.com', port: 587, security: 'starttls', user: 'u', password: 'p', fromAddress: 'cms@example.com', fromName: null });
    } finally {
      for (const k of keys) if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('reads the settings without environment, and reports nothing when incomplete', async () => {
    t = await createTestApp();
    expect(t.ctx.mail.source()).toBe('none');
    expect(t.ctx.mail.smtp()).toBeNull();
    t.ctx.settings.set('mail', { ...SETTINGS, fromAddress: '' });
    expect(t.ctx.mail.smtp()).toBeNull();
    t.ctx.settings.set('mail', SETTINGS);
    expect(t.ctx.mail.source()).toBe('settings');
    expect(t.ctx.mail.smtp()).toEqual(SMTP);
  });

  it('not configured without base URL', async () => {
    t = await createTestApp({ config: { publicUrl: undefined } });
    t.ctx.settings.set('mail', SETTINGS);
    expect(t.ctx.mail.smtp()).not.toBeNull();
    expect(t.ctx.mail.baseUrl()).toBeNull();
    expect(t.ctx.mail.configured()).toBe(false);
    t.ctx.settings.set('mail', { ...SETTINGS, baseUrl: 'https://cms.example.com' });
    expect(t.ctx.mail.configured()).toBe(true);
  });

  it('not configured when plain text would go to a remote server', async () => {
    // ELYSIUM_SMTP_SECURE=none mit einem fremden Server: Jede Mail würde abgelehnt – also gilt das als nicht eingerichtet
    const env = { ...SMTP, security: 'none' as const };
    t = await createTestApp({ config: { publicUrl: 'https://cms.example.com', smtp: env } });
    expect(t.ctx.mail.smtp()).not.toBeNull();
    expect(t.ctx.mail.configured()).toBe(false);
    expect((await t.req({ method: 'GET', url: '/api/meta' })).json().mail).toBe(false);
    await t.close();
    // Ein lokaler Server (Mailpit) darf unverschlüsselt
    t = await createTestApp({ config: { publicUrl: 'https://cms.example.com', smtp: { ...env, host: 'mailpit' } } });
    expect(t.ctx.mail.configured()).toBe(true);
  });

  it('publicUrl beats saved base URL', async () => {
    t = await createTestApp({ config: { publicUrl: 'https://a.example' } });
    t.ctx.settings.set('mail', { ...SETTINGS, baseUrl: 'https://b.example' });
    expect(t.ctx.mail.baseUrl()).toBe('https://a.example');
  });

  it('refuses plain text to remote hosts', () => {
    const plain = { ...SMTP, security: 'none' as const };
    expect(() => validateSmtp(plain)).toThrow(/Ohne Verschlüsselung/);
    // Als Eingabefehler (400), nicht als Serverfehler
    const err = (() => {
      try {
        validateSmtp(plain);
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).statusCode).toBe(400);
    for (const host of ['localhost', 'mailpit', '127.0.0.1', '::1']) expect(() => validateSmtp({ ...plain, host })).not.toThrow();
    expect(() => validateSmtp({ ...SMTP, security: 'tls' })).not.toThrow();
  });

  it('without encryption nodemailer does not switch to STARTTLS on its own', () => {
    const options = (cfg: SmtpConfig) => (smtpTransport(cfg) as unknown as { options: { secure?: boolean; requireTLS?: boolean; ignoreTLS?: boolean } }).options;
    // Gewählt ist „keine“ – ein lokaler Relay mit eigenem Zertifikat darf daran nicht scheitern
    expect(options({ ...SMTP, host: 'mailpit', security: 'none' })).toMatchObject({ secure: false, requireTLS: false, ignoreTLS: true });
    expect(options({ ...SMTP, security: 'starttls' })).toMatchObject({ secure: false, requireTLS: true, ignoreTLS: false });
    expect(options({ ...SMTP, security: 'tls' })).toMatchObject({ secure: true, ignoreTLS: false });
  });

  it('waits at most 10 s for the server greeting', () => {
    // Port 465 mit STARTTLS: Der Server wartet auf TLS, die Begrüßung kommt nie – ohne Limit wartete nodemailer 30 s
    const options = (smtpTransport({ ...SMTP, port: 465 }) as unknown as { options: Record<string, unknown> }).options;
    expect(options).toMatchObject({ connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
  });

  it('sends nothing in an update trial run', async () => {
    // Der Probelauf arbeitet an einer Kopie der Datenbank – Mails von dort gingen an echte Personen
    t = await createTestApp({ mail: 'capture', config: { trial: true } });
    t.ctx.settings.set('mail', SETTINGS);
    const err = await t.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MailError);
    expect((err as MailError).message).toBe('Beim Probelauf eines Updates werden keine Mails gesendet.');
    expect(t.mails).toHaveLength(0);
  });

  it('subject stays on one line', async () => {
    t = await createTestApp({ mail: 'capture' });
    t.ctx.settings.set('mail', SETTINGS);
    await t.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo\r\nBcc: y@example.com\n', text: 'Text', html: '' });
    expect(t.mails[0]?.subject).toBe('Hallo Bcc: y@example.com');
  });

  it('send uses the configured sender', async () => {
    t = await createTestApp({ mail: 'capture' });
    t.ctx.settings.set('mail', SETTINGS);
    await t.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '<p>Text</p>' });
    expect(t.mails).toHaveLength(1);
    expect(t.mails[0]).toMatchObject({ from: '"Elysium" <cms@example.com>', to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '<p>Text</p>' });
    // Ohne Namen nur die Adresse
    t.ctx.settings.set('mail', { ...SETTINGS, fromName: null });
    await t.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '<p>Text</p>' });
    expect(t.mails[1]?.from).toBe('cms@example.com');
  });

  it('send refuses when switched off', async () => {
    t = await createTestApp({ mail: 'capture' });
    t.ctx.settings.set('mail', { ...SETTINGS, baseUrl: 'https://cms.example.com', enabled: false });
    expect(t.ctx.mail.configured()).toBe(true);
    expect(t.ctx.mail.enabled()).toBe(false);
    expect(t.ctx.mail.available()).toBe(false);
    const mail = { to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '' };
    const err = await t.ctx.mail.send(mail).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MailError);
    expect((err as MailError).message).toBe('Der Mail-Versand ist ausgeschaltet.');
    expect(t.mails).toHaveLength(0);
    // Die Test-Mail geht trotzdem
    await t.ctx.mail.send(mail, { evenIfOff: true });
    expect(t.mails).toHaveLength(1);
    // Fehlt der Wert, ist der Versand an
    t.ctx.settings.set('mail', { ...SETTINGS, baseUrl: 'https://cms.example.com' });
    expect(t.ctx.mail.enabled()).toBe(true);
    expect(t.ctx.mail.available()).toBe(true);
  });

  it('replyTo is passed on without line breaks', async () => {
    t = await createTestApp({ mail: 'capture' });
    t.ctx.settings.set('mail', SETTINGS);
    await t.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '', replyTo: 'eva@example.com\r\nBcc: y@example.com' });
    expect(t.mails[0]?.replyTo).toBe('eva@example.com Bcc: y@example.com');
    // Ohne Antwortadresse keine Kopfzeile
    await t.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '' });
    expect(t.mails[1]).not.toHaveProperty('replyTo');
  });

  it('refuses to send without setup', async () => {
    t = await createTestApp({ mail: 'capture' });
    await expect(t.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '' })).rejects.toBeInstanceOf(MailError);
    expect(t.mails).toHaveLength(0);
  });

  it('says so when the password for the user name is missing', async () => {
    // Der Mail-Server wird gar nicht erst angesprochen – die Anmeldung könnte nur scheitern
    t = await createTestApp();
    t.ctx.settings.set('mail', { ...SETTINGS, password: null });
    const err = (await t.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '' }, { evenIfOff: true }).catch((e: unknown) => e)) as MailError;
    expect(err).toBeInstanceOf(MailError);
    expect(err.message).toBe('Anmeldung am Mail-Server nicht möglich – Passwort oder Schlüssel fehlt.');
    expect(err.refused).toBe(true);
    expect(t.mails).toHaveLength(0);
    expect(t.ctx.mail.configured()).toBe(false);
  });

  it('translates transport errors', async () => {
    const failing = (err: unknown) => () => ({ sendMail: () => Promise.reject(err) });
    const cases: [unknown, string][] = [
      [{ code: 'EAUTH' }, 'Anmeldung am Mail-Server fehlgeschlagen – Zugangsdaten prüfen.'],
      [{ code: 'ECONNECTION' }, 'Mail-Server nicht erreichbar – Server und Port prüfen.'],
      [{ code: 'ETIMEDOUT' }, 'Mail-Server nicht erreichbar – Server und Port prüfen.'],
      [{ code: 'ESOCKET', reason: 'self-signed certificate', message: 'self-signed certificate in certificate chain' }, 'Zertifikat des Mail-Servers ist ungültig.'],
      [{ code: 'EENVELOPE' }, 'Die Mail konnte nicht gesendet werden.'],
      // STARTTLS verlangt, der Server bietet es nicht an
      [
        { code: 'ETLS', message: 'Can\'t upgrade connection: STARTTLS not supported' },
        'Der Mail-Server bietet keine Verschlüsselung per STARTTLS an – Verschlüsselung und Port prüfen (TLS meist Port 465, STARTTLS meist 587).',
      ],
    ];
    for (const [err, message] of cases) {
      const app = await createTestApp({ mailTransport: failing(err) });
      try {
        app.ctx.settings.set('mail', SETTINGS);
        const result = await app.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '' }).catch((e: unknown) => e);
        expect(result).toBeInstanceOf(MailError);
        expect((result as MailError).message).toBe(message);
        expect((result as MailError).detail).toBeUndefined();
      } finally {
        await app.close();
      }
    }
  });

  it('names an unconfirmed sender instead of a general failure', async () => {
    // Versanddienste nehmen nur Absender an, deren Domain (oder Adresse) dort bestätigt ist – die häufigste Hürde beim Einrichten
    const SENDER = 'Der Anbieter lehnt die Absender-Adresse ab – sie oder ihre Domain ist dort noch nicht bestätigt.';
    const FAILED = 'Die Mail konnte nicht gesendet werden.';
    const cases: [Record<string, string>, string][] = [
      [{ code: 'EENVELOPE', response: '550 The gmail.com domain is not verified. Please, add and verify your domain on https://resend.com/domains' }, SENDER],
      [{ code: 'EMESSAGE', response: '550 The example.com domain is not verified.' }, SENDER],
      [{ code: 'EENVELOPE', response: '550 5.7.1 Sender address is not validated' }, SENDER],
      [{ code: 'EENVELOPE', response: '553 Unverified sender: cms@example.com' }, SENDER],
      // Die Adresse zum Ausprobieren erreicht nur das eigene Konto beim Anbieter
      [
        { code: 'EENVELOPE', response: '550 You can only send testing emails to your own email address (ada@example.com). To send emails to other recipients, please verify a domain at resend.com/domains' },
        'Mit der Adresse zum Ausprobieren gehen Mails nur an dich selbst – für andere Empfänger muss die eigene Domain beim Anbieter bestätigt sein.',
      ],
      // Anderes bleibt allgemein – etwa ein Empfänger, den es nicht gibt
      [{ code: 'EENVELOPE', response: '550 5.1.1 Recipient address rejected: user unknown' }, FAILED],
      [{ code: 'EMESSAGE', response: '552 Message size exceeds limit' }, FAILED],
      [{ code: 'EENVELOPE' }, FAILED],
    ];
    for (const [failure, message] of cases) {
      const app = await createTestApp({ mailTransport: () => ({ sendMail: () => Promise.reject(failure) }) });
      try {
        app.ctx.settings.set('mail', SETTINGS);
        const err = (await app.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '' }).catch((e: unknown) => e)) as MailError;
        expect(err.message, failure.response).toBe(message);
        // Die Antwort des Anbieters bleibt daneben stehen (auf 200 Zeichen gekürzt)
        expect(err.detail, failure.response).toBe(failure.response?.slice(0, 200));
      } finally {
        await app.close();
      }
    }
  });

  it('keeps the original error for the log', async () => {
    // Ohne Antwort des Servers (Verbindung abgelehnt) bleibt der ursprüngliche Fehler erhalten – fürs Log
    t = await createTestApp({ mailTransport: () => ({ sendMail: () => Promise.reject(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:587'), { code: 'ECONNECTION' })) }) });
    t.ctx.settings.set('mail', SETTINGS);
    const err = (await t.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '' }).catch((e: unknown) => e)) as MailError;
    expect(err.detail).toBeUndefined();
    expect(mailCause(err)).toEqual({ code: 'ECONNECTION', message: 'connect ECONNREFUSED 10.0.0.1:587' });
    expect(mailCause(new MailError('Der Mail-Versand ist nicht eingerichtet.'))).toBeUndefined();
  });

  it('keeps the server reply apart from the message', async () => {
    // Die Meldung bleibt ein fester Satz (übersetzbar), die Antwort des Servers steht daneben
    const response = '550 5.7.1   Sender\r\n address rejected';
    t = await createTestApp({ mailTransport: () => ({ sendMail: () => Promise.reject({ code: 'EENVELOPE', response }) }) });
    t.ctx.settings.set('mail', SETTINGS);
    const err = (await t.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '' }).catch((e: unknown) => e)) as MailError;
    expect(err).toBeInstanceOf(MailError);
    expect(err.message).toBe('Die Mail konnte nicht gesendet werden.');
    expect(err.detail).toBe('550 5.7.1 Sender address rejected');
  });

  it('keeps the server reply for known errors too', async () => {
    const cases: [Record<string, string>, string, string][] = [
      [{ code: 'EAUTH', response: '535 5.7.8 Authentication credentials invalid' }, 'Anmeldung am Mail-Server fehlgeschlagen – Zugangsdaten prüfen.', '535 5.7.8 Authentication credentials invalid'],
      [{ code: 'ECONNECTION', response: '421 Service not available' }, 'Mail-Server nicht erreichbar – Server und Port prüfen.', '421 Service not available'],
      [{ code: 'ETLS', reason: 'certificate has expired', response: '454 TLS not available' }, 'Zertifikat des Mail-Servers ist ungültig.', '454 TLS not available'],
    ];
    for (const [failure, message, detail] of cases) {
      const app = await createTestApp({ mailTransport: () => ({ sendMail: () => Promise.reject(failure) }) });
      try {
        app.ctx.settings.set('mail', SETTINGS);
        const err = (await app.ctx.mail.send({ to: 'x@example.com', subject: 'Hallo', text: 'Text', html: '' }).catch((e: unknown) => e)) as MailError;
        expect(err.message).toBe(message);
        expect(err.detail).toBe(detail);
      } finally {
        await app.close();
      }
    }
  });
});
