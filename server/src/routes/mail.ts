import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { badRequest } from '../lib/errors';
import { MailError, validateSmtp, type MailSettings, type SmtpConfig } from '../core/mail';
import { mailLangOf, testMail } from '../mail/messages';

const SMTP_FROM_ENV = 'Die Werte für den Mail-Server kommen aus Umgebungsvariablen und lassen sich hier nicht ändern.';
const BASE_URL_FROM_ENV = 'Die Adresse für Links kommt aus der Umgebungsvariable ELYSIUM_PUBLIC_URL und lässt sich hier nicht ändern.';
const SMTP_KEYS = ['host', 'port', 'security', 'user', 'password', 'fromAddress', 'fromName'] as const;

/** Ein Zeilenumbruch in einem dieser Werte würde im Mail-Kopf bzw. im SMTP-Gespräch zu einer neuen Zeile */
const NO_BREAKS = /^[^\r\n]*$/;
const LINE_BREAK = 'Bitte ohne Zeilenumbruch';
const line = (max: number) => z.string().regex(NO_BREAKS, LINE_BREAK).trim().max(max);
/** Leer heißt: nicht gesetzt */
const optionalLine = (max: number) =>
  line(max)
    .nullish()
    .transform((v) => v || null);

const BASE_URL_INVALID = 'Bitte eine Adresse wie https://cms.example.com angeben';
/** Adresse für Links in Mails: http(s), ohne Abfrage und Anker, ohne Schrägstrich am Ende */
const baseUrlSchema = z
  .string()
  .regex(NO_BREAKS, LINE_BREAK)
  .trim()
  .max(300)
  .pipe(z.url({ protocol: /^https?$/, error: BASE_URL_INVALID }))
  .refine((u) => !/[?#]/.test(u) && !new URL(u).username && !new URL(u).password, BASE_URL_INVALID)
  .transform((u) => u.replace(/\/+$/, ''))
  .nullable();

const PORT_INVALID = 'Bitte einen Port zwischen 1 und 65535 angeben';
const smtpSchema = z.object({
  host: line(253).min(1, 'Bitte den Server angeben'),
  port: z.int({ error: PORT_INVALID }).min(1, PORT_INVALID).max(65535, PORT_INVALID),
  security: z.enum(['starttls', 'tls', 'none'], { error: 'Bitte eine Verschlüsselung wählen' }),
  user: optionalLine(200),
  /** Fehlt es, bleibt das gespeicherte; null löscht es */
  password: z.string().regex(NO_BREAKS, LINE_BREAK).min(1).max(500).nullable().optional(),
  fromAddress: z.string().trim().pipe(z.email('Ungültige E-Mail-Adresse').max(200)),
  fromName: optionalLine(120),
  /** Fehlt sie, bleibt die gespeicherte */
  baseUrl: baseUrlSchema.optional(),
});

/**
 * E-Mail-Versand einrichten (Reiter „E-Mail“ der Einstellungen).
 *
 *   GET  /api/admin/mail       – Woher die Werte kommen, ob alles eingerichtet ist – nie das Passwort
 *   PUT  /api/admin/mail       – Speichern; kommen die SMTP-Werte aus der Umgebung, nur die Adresse für Links
 *   POST /api/admin/mail/test  – Test-Mail an die eigene Adresse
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
      smtp: s
        ? { host: s.host ?? '', port: s.port ?? null, security: s.security ?? 'starttls', user: s.user || null, fromAddress: s.fromAddress ?? '', fromName: s.fromName || null }
        : null,
      passwordSet: !!s?.password,
      baseUrl: ctx.mail.baseUrl(),
      baseUrlFromEnv: !!ctx.config.publicUrl,
    };
  };

  app.get('/api/admin/mail', { preHandler: guard('settings.manage') }, async () => view());

  app.put('/api/admin/mail', { preHandler: guard('settings.manage') }, async (req) => {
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
      next = {
        host: input.host,
        port: input.port,
        security: input.security,
        user: input.user,
        password: input.password !== undefined ? input.password : sameServer ? (current.password ?? null) : null,
        fromAddress: input.fromAddress,
        fromName: input.fromName,
        baseUrl: input.baseUrl !== undefined ? input.baseUrl : (current.baseUrl ?? null),
      };
    }
    ctx.settings.set('mail', next);
    ctx.audit(req, 'mail.settings', 'settings', 'mail', 'Mail-Einstellungen geändert');
    return view();
  });

  app.post('/api/admin/mail/test', { preHandler: guard('settings.manage'), config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const { user } = authOf(req);
    const mail = testMail({ lang: mailLangOf(user.uiLanguage), to: user.email, siteName: ctx.settings.site().name });
    try {
      await ctx.mail.send(mail);
    } catch (err) {
      if (!(err instanceof MailError)) throw err;
      ctx.audit(req, 'mail.test', 'settings', 'mail', `Test-Mail an ${user.email} fehlgeschlagen: ${err.message}${err.detail ? ` (${err.detail})` : ''}`);
      // Fester Satz als Meldung (übersetzbar), die Antwort des Mail-Servers daneben
      throw badRequest(err.message, err.detail ? { detail: err.detail } : undefined);
    }
    ctx.audit(req, 'mail.test', 'settings', 'mail', `Test-Mail an ${user.email} gesendet`);
    return { ok: true };
  });
}
