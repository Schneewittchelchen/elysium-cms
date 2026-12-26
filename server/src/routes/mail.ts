import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { badRequest, forbidden, invalidFields } from '../lib/errors';
import { MailError, lacksPassword, mailCause, refusesPlainText, validateSmtp, type MailSettings, type SmtpConfig } from '../core/mail';
import { mailLangOf, testMail } from '../mail/messages';
import { emailSchema } from './helpers';

const SMTP_FROM_ENV = 'Die Werte für den Mail-Server kommen aus Umgebungsvariablen und lassen sich hier nicht ändern.';
const ADMIN_ONLY = 'Den Mail-Server und die Adresse für Links kann nur ein Administrator ändern.';
const BASE_URL_FROM_ENV = 'Die Adresse für Links kommt aus der Umgebungsvariable ELYSIUM_PUBLIC_URL und lässt sich hier nicht ändern.';
const SMTP_KEYS = ['host', 'port', 'security', 'user', 'password', 'fromAddress', 'fromName'] as const;
/** Längen wie anderswo im Backend: alles höchstens 200 Zeichen */
const MAX = 200;
const TOO_LONG = `Höchstens ${MAX} Zeichen`;

/** Ein Zeilenumbruch in einem dieser Werte würde im Mail-Kopf bzw. im SMTP-Gespräch zu einer neuen Zeile */
const NO_BREAKS = /^[^\r\n]*$/;
const LINE_BREAK = 'Bitte ohne Zeilenumbruch';
const line = () => z.string().regex(NO_BREAKS, LINE_BREAK).trim().max(MAX, TOO_LONG);
/** Leer heißt: nicht gesetzt */
const optionalLine = () =>
  line()
    .nullish()
    .transform((v) => v || null);

const BASE_URL_INVALID = 'Bitte eine Adresse wie https://cms.example.com angeben';
/** Adresse für Links in Mails: http(s), ohne Abfrage und Anker, ohne Schrägstrich am Ende */
const baseUrlSchema = z
  .string()
  .regex(NO_BREAKS, LINE_BREAK)
  .trim()
  .max(MAX, TOO_LONG)
  .pipe(z.url({ protocol: /^https?$/, error: BASE_URL_INVALID }))
  .refine((u) => !/[?#]/.test(u) && !new URL(u).username && !new URL(u).password, BASE_URL_INVALID)
  .transform((u) => u.replace(/(?<!\/)\/+$/, ''))
  .nullable();

const PORT_INVALID = 'Bitte einen Port zwischen 1 und 65535 angeben';
const smtpSchema = z.object({
  host: line().min(1, 'Bitte den Server angeben'),
  port: z.int({ error: PORT_INVALID }).min(1, PORT_INVALID).max(65535, PORT_INVALID),
  security: z.enum(['starttls', 'tls', 'none'], { error: 'Bitte eine Verschlüsselung wählen' }),
  user: optionalLine(),
  /** Fehlt es oder ist es leer, bleibt das gespeicherte; null löscht es */
  password: z.string().regex(NO_BREAKS, LINE_BREAK).max(MAX, TOO_LONG).nullable().optional(),
  fromAddress: z.string().trim().pipe(emailSchema),
  fromName: optionalLine(),
  /** Fehlt sie, bleibt die gespeicherte */
  baseUrl: baseUrlSchema.optional(),
});

/**
 * E-Mail-Versand einrichten (Reiter „E-Mail“ der Einstellungen).
 *
 *   GET  /api/admin/mail       – Woher die Werte kommen, ob alles eingerichtet ist – nie das Passwort
 *   PUT  /api/admin/mail       – Speichern; kommen die SMTP-Werte aus der Umgebung, nur die Adresse für Links
 *   PUT  /api/admin/mail/enabled – Schalter „Mails senden“ (auch bei Werten aus der Umgebung)
 *   POST /api/admin/mail/test  – Test-Mail an die eigene Adresse – geht auch bei ausgeschaltetem Versand
 */
export async function mailRoutes(app: FastifyInstance, ctx: AppContext) {
  const stored = () => ctx.settings.get<Partial<MailSettings>>('mail', {});

  const view = () => {
    const source = ctx.mail.source();
    // Wie gespeichert bzw. gesetzt – auch unvollständig, damit der Reiter zeigen kann, was fehlt
    const s: Partial<SmtpConfig> | null = source === 'env' ? ctx.config.smtp! : source === 'settings' ? stored() : null;
    return {
      source,
      configured: ctx.mail.configured(),
      enabled: ctx.mail.enabled(),
      available: ctx.mail.available(),
      smtp: s
        ? { host: s.host ?? '', port: s.port ?? null, security: s.security ?? 'starttls', user: s.user || null, fromAddress: s.fromAddress ?? '', fromName: s.fromName || null }
        : null,
      passwordSet: !!s?.password,
      baseUrl: ctx.mail.baseUrl(),
      baseUrlFromEnv: !!ctx.config.publicUrl,
      // Unverschlüsselt an einen fremden Server: Gesendet würde nichts (geht nur über Umgebungsvariablen – gespeichert wird so etwas nicht)
      plainTextRefused: !!s?.host && refusesPlainText({ host: s.host, security: s.security ?? 'starttls' }),
    };
  };

  app.get('/api/admin/mail', { preHandler: guard('settings.manage') }, async () => view());

  app.put('/api/admin/mail', { preHandler: guard('settings.manage') }, async (req) => {
    // Wohin Mails gehen und wohin ihre Links zeigen, entscheidet über „Passwort vergessen“ – auch für das Admin-Konto
    if (!authOf(req).can('*')) throw forbidden(ADMIN_ONLY);
    const body = z.record(z.string(), z.unknown()).parse(req.body ?? {});
    if (ctx.config.publicUrl && body.baseUrl !== undefined) throw badRequest(BASE_URL_FROM_ENV);
    const current = stored();
    let next: Partial<MailSettings>;
    if (ctx.mail.source() === 'env') {
      // Ganz oder gar nicht: Kommen die SMTP-Werte aus der Umgebung, lässt sich hier nur die Adresse für Links ändern
      if (SMTP_KEYS.some((k) => k in body)) throw badRequest(SMTP_FROM_ENV);
      const { baseUrl } = z.object({ baseUrl: baseUrlSchema.optional() }).parse(body);
      next = baseUrl === undefined ? current : { ...current, baseUrl };
    } else {
      const input = smtpSchema.parse(body);
      validateSmtp(input);
      // Das gespeicherte Passwort gilt nur für denselben Server – sonst ginge es an ein anderes Ziel
      const sameServer = (current.host ?? '').trim().toLowerCase() === input.host.toLowerCase();
      const kept = sameServer ? (current.password ?? null) : null;
      // Weggelassen oder leer: das gespeicherte behalten
      const password = input.password === undefined || input.password === '' ? kept : input.password;
      // Sonst scheiterte erst das Senden – mit einer Meldung, die auf ein falsches Passwort deutet
      if (lacksPassword({ user: input.user, password })) throw invalidFields({ password: 'Bitte das Passwort angeben' });
      next = {
        host: input.host,
        port: input.port,
        security: input.security,
        user: input.user,
        password,
        fromAddress: input.fromAddress,
        fromName: input.fromName,
        baseUrl: input.baseUrl !== undefined ? input.baseUrl : (current.baseUrl ?? null),
        // Der Schalter hat eine eigene Route – beim Speichern bleibt er, wie er ist
        ...(current.enabled !== undefined ? { enabled: current.enabled } : {}),
      };
    }
    // Nur tatsächliche Änderungen speichern und protokollieren – erneutes Speichern ohne Änderung bleibt still
    const keys = new Set([...Object.keys(current), ...Object.keys(next)] as (keyof MailSettings)[]);
    if ([...keys].some((k) => (current[k] ?? null) !== (next[k] ?? null))) {
      ctx.settings.set('mail', next);
      ctx.audit(req, 'mail.settings', 'settings', 'mail', 'Mail-Einstellungen geändert');
    }
    return view();
  });

  app.put('/api/admin/mail/enabled', { preHandler: guard('settings.manage') }, async (req) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body ?? {});
    // Nur eine echte Änderung speichern und protokollieren; die übrigen Werte bleiben, wie sie sind
    if (ctx.mail.enabled() !== enabled) {
      ctx.settings.set('mail', { ...stored(), enabled });
      ctx.audit(req, 'mail.enabled', 'settings', 'mail', enabled ? 'Mail-Versand eingeschaltet' : 'Mail-Versand ausgeschaltet');
    }
    return view();
  });

  app.post('/api/admin/mail/test', { preHandler: guard('settings.manage'), config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const { user } = authOf(req);
    const mail = testMail({ lang: mailLangOf(user.uiLanguage), to: user.email, siteName: ctx.settings.site().name, baseUrl: ctx.mail.baseUrl() });
    try {
      // Auch bei ausgeschaltetem Versand – so lässt sich vor dem Einschalten prüfen, ob alles ankommt
      await ctx.mail.send(mail, { evenIfOff: true });
    } catch (err) {
      if (!(err instanceof MailError)) throw err;
      // Der ursprüngliche Fehler nur ins Log – hat der Mail-Server nichts geantwortet, steht dort, woran es lag
      ctx.log.warn({ reason: err.message, detail: err.detail, cause: mailCause(err) }, 'Test-Mail nicht gesendet');
      ctx.audit(req, 'mail.test', 'settings', 'mail', `Test-Mail an ${user.email} fehlgeschlagen: ${err.message}${err.detail ? ` (${err.detail})` : ''}`);
      // Fester Satz als Meldung (übersetzbar), die Antwort des Mail-Servers daneben
      throw badRequest(err.message, err.detail ? { detail: err.detail } : undefined);
    }
    ctx.audit(req, 'mail.test', 'settings', 'mail', `Test-Mail an ${user.email} gesendet`);
    return { ok: true };
  });
}
