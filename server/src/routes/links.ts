import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { hashPassword } from '../lib/crypto';
import { HttpError, notFound } from '../lib/errors';
import { createLink, dropLink, findLink, linkUrl, stillInvited, useLink, voidLinks, voidOlderLinks } from '../auth/links';
import { UI_LANGUAGES, destroyUserSessions, revokeUserTokens } from '../auth/session';
import { ChallengeStore, WebAuthnError, verifyAssertion } from '../auth/webauthn';
import { MailError, mailCause } from '../core/mail';
import { mailLangOf, resetMail } from '../mail/messages';
import { assertionSchema, relyingParty, userHandle } from './security';
import { passwordSchema } from './helpers';

/** Bremse je Konto: höchstens eine Mail alle 5 Minuten und 5 am Tag – weitere Anfragen werden still verworfen */
const MAIL_GAP_MS = 5 * 60_000;
const MAILS_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60_000;

const gone = () => new HttpError(410, 'LINK_GONE', 'Dieser Link ist abgelaufen oder wurde schon benutzt.');
const passkeyRequired = () => new HttpError(401, 'PASSKEY_REQUIRED', 'Bitte bestätige mit deinem Passkey.');
const passkeyRefused = () => new HttpError(401, 'INVALID_PASSKEY', 'Dieser Passkey gehört nicht zu diesem Konto oder konnte nicht bestätigt werden.');

/** Adresse nur angedeutet: erstes Zeichen, dann *** und die Domain (n***@example.com) */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  return at > 0 ? `${email[0]}***${email.slice(at)}` : '***';
}

const forgotSchema = z.object({ email: z.string().trim().max(200) });
const tokenSchema = z.object({ token: z.string().max(200).default('') });
const linkSchema = z.object({ token: z.string().max(200), password: passwordSchema, passkey: assertionSchema.optional() });

/**
 * „Passwort vergessen“ und Passwort setzen über einen Link aus einer Mail (Zurücksetzen oder Einladung).
 *
 *   POST /api/auth/forgot  – Link per Mail anfordern; antwortet immer gleich, ob es das Konto gibt oder nicht
 *   POST /api/auth/link/info – Wessen Link ist das (Adresse nur angedeutet), braucht es einen Passkey?
 *   POST /api/auth/link      – Neues Passwort setzen; meldet nicht an
 *
 * Das Token kommt immer im Inhalt der Anfrage, nie in der Adresse: So steht es weder im Log noch im Verlauf eines Proxys.
 */
export async function linkRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  /** Eigene Aufgaben für Passkeys: Eine Aufgabe der Anmeldeseite gilt hier nicht und umgekehrt */
  const challenges = new ChallengeStore();
  /** Zeitpunkte der Mails je Konto in den letzten 24 Stunden – im Speicher, wie die Anmelde-Bremse */
  const sent = new Map<number, number[]>();

  function mayMail(userId: number): boolean {
    const t = Date.now();
    for (const [id, times] of sent) {
      const recent = times.filter((x) => x > t - DAY_MS);
      if (recent.length) sent.set(id, recent);
      else sent.delete(id);
    }
    const times = sent.get(userId) ?? [];
    const last = times[times.length - 1];
    if (times.length >= MAILS_PER_DAY || (last !== undefined && t - last < MAIL_GAP_MS)) return false;
    sent.set(userId, [...times, t]);
    return true;
  }

  /** Läuft nach der Antwort: Konto suchen, Link anlegen, Mail senden. Fehler landen im Log und im Aktivitätsprotokoll. */
  async function sendResetMail(email: string, ip: string) {
    if (!db.open) return;
    const user = db.prepare('SELECT id, email, name, is_active, ui_language FROM users WHERE email = ?').get(email) as
      | { id: number; email: string; name: string; is_active: number; ui_language: string | null }
      | undefined;
    if (!user || !user.is_active || !mayMail(user.id)) return;
    const token = createLink(db, user.id, 'reset', null);
    const mail = resetMail({
      lang: mailLangOf(user.ui_language),
      to: user.email,
      name: user.name,
      siteName: ctx.settings.site().name,
      // Die Adresse kommt aus der Konfiguration bzw. den Einstellungen – nie aus dem Host-Header dieser Anfrage
      // (eingerichtet heißt: Es gibt eine Adresse – geprüft vor der Antwort)
      url: linkUrl(ctx.mail.baseUrl()!, 'reset', token),
    });
    try {
      await ctx.mail.send(mail);
    } catch (err) {
      // Nicht hinaus: Der neue Link verschwindet, ein früher geschickter gilt weiter
      if (db.open) dropLink(db, token);
      const reason = err instanceof MailError ? `${err.message}${err.detail ? ` (${err.detail})` : ''}` : 'Unerwarteter Fehler';
      const cause = err instanceof MailError ? mailCause(err) : undefined;
      ctx.log.warn({ userId: user.id, reason, cause }, 'Mail zum Zurücksetzen des Passworts nicht gesendet');
      if (db.open) ctx.audit({ ip }, 'auth.reset.mail-failed', 'user', user.id, `Mail zum Zurücksetzen des Passworts an ${user.email} nicht gesendet: ${reason}`);
      return;
    }
    // Erst jetzt, da die neue Mail hinaus ist, gelten ältere Links zum Zurücksetzen nicht mehr
    if (db.open) voidOlderLinks(db, token);
  }

  app.post('/api/auth/forgot', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req) => {
    if (!ctx.mail.available()) throw notFound('Der Mail-Versand ist nicht eingerichtet.');
    const { email } = forgotSchema.parse(req.body);
    // Erst antworten, dann arbeiten: So verraten weder Antwort noch Antwortzeit, ob es das Konto gibt
    setImmediate(() => {
      sendResetMail(email.toLowerCase(), req.ip).catch((err: unknown) => {
        ctx.log.warn({ reason: err instanceof Error ? err.message : String(err) }, 'Anfrage „Passwort vergessen“ nicht bearbeitet');
      });
    });
    return { ok: true };
  });

  /** Passkeys der Person – bei „Zurücksetzen“ muss sie einen davon bestätigen */
  const passkeysOf = (userId: number) => db.prepare('SELECT credential_id FROM passkeys WHERE user_id = ?').all(userId) as { credential_id: string }[];

  app.post('/api/auth/link/info', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const { token } = tokenSchema.parse(req.body ?? {});
    const link = findLink(db, token);
    // Eine Einladung gilt nur, solange das Konto noch keine Anmeldung hat
    if (!link || (link.kind === 'invite' && !stillInvited(db, link.userId))) throw gone();
    // Sprache wie die der Mail: die der Person, bei einer Einladung ohne eigene Wahl die des einladenden Admins
    const user = db
      .prepare(
        `SELECT u.email, u.name, u.is_active,
                COALESCE(u.ui_language, CASE WHEN l.kind = 'invite' THEN (SELECT c.ui_language FROM users c WHERE c.id = l.created_by) END) AS lang
           FROM auth_links l JOIN users u ON u.id = l.user_id WHERE l.id = ?`,
      )
      .get(link.id) as { email: string; name: string; is_active: number; lang: string | null };
    // Einladungen betrifft das nicht: Ein eingeladenes Konto hat noch keine Passkeys
    const credentials = link.kind === 'reset' ? passkeysOf(link.userId) : [];
    const info = {
      kind: link.kind,
      email: maskEmail(user.email),
      name: user.name,
      passkey: credentials.length > 0,
      inactive: !user.is_active,
      // Die Seite erscheint in der Sprache der Mail (null: keine Wahl – dann Deutsch wie die Mail)
      uiLanguage: user.lang && (UI_LANGUAGES as readonly string[]).includes(user.lang) ? user.lang : null,
    };
    if (!credentials.length) return info;
    // Ohne Origin (etwa ein Aufruf ohne Browser) nimmt der Browser später seine eigene Adresse (geprüft wird beim Setzen)
    const rpId = req.headers.origin ? relyingParty(ctx, req).rpId : undefined;
    const { id, challenge } = challenges.issue('login', link.userId);
    return {
      ...info,
      publicKey: {
        id,
        publicKey: {
          challenge,
          ...(rpId ? { rpId } : {}),
          timeout: 300_000,
          userVerification: 'required',
          allowCredentials: credentials.map((c) => ({ type: 'public-key', id: c.credential_id })),
        },
      },
    };
  });

  /** Mit einem Passkey genau dieses Kontos bestätigen – sonst ändert sich nichts und der Link gilt weiter */
  function confirmPasskey(req: FastifyRequest, userId: number, given: z.infer<typeof assertionSchema> | undefined) {
    if (!given) throw passkeyRequired();
    const rp = relyingParty(ctx, req);
    const challenge = challenges.take(given.id, 'login', userId);
    if (!challenge) throw passkeyRequired();
    const row = db.prepare('SELECT id, public_key, alg, counter, name FROM passkeys WHERE credential_id = ? AND user_id = ?').get(given.credential.id, userId) as
      | { id: number; public_key: string; alg: number; counter: number; name: string }
      | undefined;
    if (!row) throw passkeyRefused();
    const handle = given.credential.response.userHandle;
    if (handle && handle !== userHandle(userId)) throw passkeyRefused();
    let result;
    try {
      result = verifyAssertion(given.credential.response, { challenge, ...rp }, { publicKey: row.public_key, alg: row.alg, counter: row.counter });
    } catch (err) {
      if (!(err instanceof WebAuthnError)) throw err;
      ctx.audit({ ip: req.ip }, 'auth.passkey.refused', 'user', userId, `Passkey „${row.name}“ beim Zurücksetzen des Passworts abgelehnt: ${err.message}`);
      throw passkeyRefused();
    }
    db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(result.counter, now(), row.id);
  }

  app.post('/api/auth/link', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const body = linkSchema.parse(req.body);
    const link = findLink(db, body.token);
    if (!link) throw gone();
    // Passkeys ersetzen Passwort und Code – wer sie nutzt, bestätigt das Zurücksetzen mit einem davon (sonst öffnete die Mail allein das Konto)
    if (link.kind === 'reset' && passkeysOf(link.userId).length) confirmPasskey(req, link.userId, body.passkey);
    const hash = await hashPassword(body.password);
    db.transaction(() => {
      // Nur der erste von zwei gleichzeitigen Aufrufen (doppelter Klick, zwei Tabs) setzt das Passwort
      if (!useLink(db, link.id)) throw gone();
      // Einladung: nur, solange das Konto weder Passwort noch Passkey hat – geprüft im selben Schritt wie das Setzen.
      // Sonst überschriebe ein alter Einladungs-Link ein Konto, ohne dass dessen Passkey bestätigt wurde.
      if (link.kind === 'invite' && !stillInvited(db, link.userId)) throw gone();
      db.prepare('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL, invited_at = NULL, updated_at = ? WHERE id = ?').run(hash, now(), link.userId);
      voidLinks(db, link.userId);
    })();
    // Wie beim Passwortwechsel: alle Sitzungen dieses Kontos enden, Agent- und Preview-Tokens werden widerrufen.
    // Eine Sitzung, die in diesem Browser für ein anderes Konto besteht, bleibt.
    ctx.loginGuard.clear(link.userId);
    destroyUserSessions(db, link.userId);
    const revoked = revokeUserTokens(db, link.userId);
    const invite = link.kind === 'invite';
    const tokens = revoked ? ` (${revoked} Agent-/Preview-Tokens widerrufen)` : '';
    // Nur die Adresse der Anfrage: Wer in diesem Browser angemeldet ist, hat das Passwort nicht gesetzt
    ctx.audit({ ip: req.ip }, invite ? 'auth.invite.accepted' : 'auth.reset.done', 'user', link.userId, `${invite ? 'Einladung angenommen und Passwort gesetzt' : 'Passwort über Link aus der Mail neu gesetzt'}${tokens}`);
    const { email } = db.prepare('SELECT email FROM users WHERE id = ?').get(link.userId) as { email: string };
    // Keine Sitzung: Angemeldet wird danach wie gewohnt (mit Code, falls die Authenticator-App eingeschaltet ist)
    return { ok: true, email };
  });
}
