import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { getDummyHash, hashPassword, verifyPassword } from '../lib/crypto';
import { HttpError, badRequest, conflict } from '../lib/errors';
import { MAX_SEEN_TOURS, TOUR_ID, UI_LANGUAGES, createSession, destroySession, destroyUserSessions, parseTours, revokeUserTokens } from '../auth/session';
import { LoginGuard, MAX_PER_ACCOUNT, MIN_NETWORKS_FOR_LOCK } from '../auth/login-guard';
import { authOf, guard } from '../auth/guard';
import { useSecondFactor } from '../auth/totp';
import { INVITED_PASSWORD, voidLinks } from '../auth/links';
import { clearSessionCookie, emailSchema, passwordSchema, sessionToken, setSessionCookie } from './helpers';

const LOCK_MINUTES = 15;

const loginSchema = z.object({
  email: z.string().trim().max(200),
  password: z.string().max(200),
  /** Zweiter Faktor (nur wenn eingeschaltet): Code aus der Authenticator-App oder ein Wiederherstellungscode */
  code: z.string().trim().max(40).optional(),
});

const invalid = () =>
  new HttpError(401, 'INVALID_CREDENTIALS', 'E-Mail oder Passwort ist falsch – oder das Konto ist nach zu vielen Versuchen kurz gesperrt.');

/** Sitzung beginnen: die bisherige dieses Browsers endet, das Cookie wird neu gesetzt */
export function startSession(ctx: AppContext, req: FastifyRequest, reply: FastifyReply, userId: number, opts: { clearLock: boolean; via: string }) {
  if (opts.clearLock) ctx.db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').run(now(), userId);
  else ctx.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), userId);
  const previous = sessionToken(req);
  if (previous) destroySession(ctx.db, previous);
  const token = createSession(ctx.db, userId, req.ip, req.headers['user-agent'] ?? null);
  setSessionCookie(req, reply, token);
  ctx.audit({ ip: req.ip, userId }, 'auth.login', 'user', userId, `Angemeldet ${opts.via}`);
}

/** Aktuelles Passwort prüfen – nach fünf falschen Eingaben ist für eine Viertelstunde Schluss (auch mit dem richtigen) */
export function currentPasswordCheck(ctx: AppContext) {
  return async function assertCurrentPassword(userId: number, given: string) {
    const row = ctx.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string };
    const assertNotBlocked = () => {
      if (ctx.loginGuard.blocked(userId, LoginGuard.CURRENT_PASSWORD, row.password_hash)) {
        throw new HttpError(429, 'RATE_LIMITED', 'Zu viele Fehlversuche. Bitte in 15 Minuten noch einmal versuchen.');
      }
    };
    assertNotBlocked();
    const ok = await verifyPassword(given, row.password_hash);
    // Noch einmal: Von vielen gleichzeitigen Versuchen zählen nur die ersten – auch ein richtiger verrät danach nichts
    assertNotBlocked();
    if (!ok) {
      ctx.loginGuard.fail(userId, LoginGuard.CURRENT_PASSWORD, row.password_hash, false);
      throw badRequest('Das aktuelle Passwort ist falsch.');
    }
    // Während der Prüfung geändert (z. B. weil jemand ein gekapertes Konto zurückholt)? Dann gilt das alte nicht mehr –
    // sonst käme eine Anfrage von vorher noch zu einem neuen Token oder Passwort
    const now = ctx.db.prepare('SELECT password_hash FROM users WHERE id = ? AND is_active = 1').get(userId) as { password_hash: string } | undefined;
    if (now?.password_hash !== row.password_hash) throw badRequest('Das aktuelle Passwort ist falsch.');
    ctx.loginGuard.success(userId, LoginGuard.CURRENT_PASSWORD);
    return row.password_hash;
  };
}

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const assertCurrentPassword = currentPasswordCheck(ctx);
  app.post('/api/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { email, password, code } = loginSchema.parse(req.body);
    const user = ctx.db
      .prepare('SELECT id, password_hash, is_active, failed_logins, locked_until, totp_enabled_at FROM users WHERE email = ?')
      .get(email.toLowerCase()) as
      | { id: number; password_hash: string; is_active: number; failed_logins: number; locked_until: string | null; totp_enabled_at: string | null }
      | undefined;

    // Eingeladen und noch ohne Passwort: rechnen wie bei einer unbekannten Adresse – der Platzhalter passt nie,
    // und die Antwortzeit verrät nicht, dass es das Konto gibt
    if (!user || user.password_hash === INVITED_PASSWORD) {
      await verifyPassword(password, await getDummyHash());
      throw invalid();
    }
    // Gesperrt: gleich lange rechnen und dieselbe Antwort geben wie bei falschem Passwort,
    // damit sich nicht erkennen lässt, ob ein Konto existiert.
    // Fehlversuche bremsen zuerst nur den Absender (siehe LoginGuard) – sonst könnte jeder, der eine E-Mail-Adresse
    // kennt, deren Konto mit fünf falschen Passwörtern aussperren.
    const source = LoginGuard.source(req.ip);
    const paused = () => ctx.loginGuard.blocked(user.id, source, user.password_hash);
    if ((user.locked_until && Date.parse(user.locked_until) > Date.now()) || paused()) {
      await verifyPassword(password, await getDummyHash());
      throw invalid();
    }
    const ok = await verifyPassword(password, user.password_hash);
    /** Fehlversuch zählen – für ein falsches Passwort genauso wie für einen falschen Code */
    const countFailure = () => {
      // Gezählt wird im Speicher und ohne Unterbrechung – parallele Fehlversuche können sich nicht überschreiben.
      const { blocked, lockAccount } = ctx.loginGuard.fail(user.id, source, user.password_hash);
      if (blocked) ctx.audit(null, 'auth.paused', 'user', user.id, `Anmeldung nach zu vielen Fehlversuchen von einem Anschluss für ${LOCK_MINUTES} Minuten pausiert`);
      if (lockAccount) {
        ctx.db.prepare('UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ?').run(new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString(), user.id);
        ctx.audit(null, 'auth.locked', 'user', user.id, `Konto nach ${MAX_PER_ACCOUNT} Fehlversuchen aus mindestens ${MIN_NETWORKS_FOR_LOCK} Netzen gesperrt`);
      }
    };
    if (!ok) {
      countFailure();
      throw invalid();
    }
    if (!user.is_active) throw invalid();
    // Parallele Versuche: Wurde das Konto gesperrt, während hier gerechnet wurde, zählt auch ein Treffer nicht mehr –
    // sonst ließe sich die Begrenzung der Versuche mit einem Schwung gleichzeitiger Anfragen umgehen.
    // Ebenso können Passwort, Konto und zweiter Faktor inzwischen geändert sein: Es gilt der Stand von jetzt
    const fresh = ctx.db.prepare('SELECT password_hash, is_active, locked_until, totp_enabled_at FROM users WHERE id = ?').get(user.id) as
      | { password_hash: string; is_active: number; locked_until: string | null; totp_enabled_at: string | null }
      | undefined;
    if (!fresh || fresh.password_hash !== user.password_hash || fresh.is_active !== user.is_active) throw invalid();
    if ((fresh.locked_until && Date.parse(fresh.locked_until) > Date.now()) || paused()) throw invalid();

    // Zweiter Faktor (freiwillig, je Konto): Erst mit dem Code gibt es eine Sitzung. Falsche Codes zählen wie falsche
    // Passwörter – sechs Ziffern lassen sich sonst durchprobieren.
    let recoveryCodesLeft: number | undefined;
    if (fresh.totp_enabled_at) {
      if (!code) return { ok: false, twoFactor: true };
      const used = useSecondFactor(ctx.db, user.id, code);
      if (!used) {
        countFailure();
        throw new HttpError(401, 'INVALID_CODE', 'Der Code stimmt nicht oder ist abgelaufen.');
      }
      if (used.kind === 'recovery') {
        recoveryCodesLeft = used.recoveryLeft;
        ctx.audit(null, 'auth.2fa.recovery', 'user', user.id, `Mit Wiederherstellungscode angemeldet (noch ${used.recoveryLeft} übrig)`);
      }
    }
    ctx.loginGuard.success(user.id, source);
    startSession(ctx, req, reply, user.id, { clearLock: true, via: fresh.totp_enabled_at ? 'mit Passwort und zweitem Faktor' : 'mit Passwort' });
    return { ok: true, recoveryCodesLeft };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = sessionToken(req);
    if (token) destroySession(ctx.db, token);
    clearSessionCookie(req, reply);
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: guard() }, async (req) => {
    const { user } = authOf(req);
    return { user };
  });

  app.patch('/api/auth/me', { preHandler: guard() }, async (req) => {
    const auth = authOf(req);
    const body = z
      .object({ name: z.string().trim().min(1).max(120), email: emailSchema, currentPassword: z.string().max(200).optional(), uiLanguage: z.enum(UI_LANGUAGES).optional() })
      .parse(req.body);
    // Die E-Mail-Adresse ist der Anmeldename: Sie zu ändern braucht – wie ein neues Passwort – das aktuelle Passwort.
    // Sonst ließe sich ein Konto mit einer gekaperten Sitzung dauerhaft übernehmen.
    if (body.email.toLowerCase() !== auth.user.email.toLowerCase()) {
      if (!body.currentPassword) throw badRequest('Zum Ändern der E-Mail-Adresse bitte das aktuelle Passwort eingeben.');
      await assertCurrentPassword(auth.user.id, body.currentPassword);
    }
    const taken = ctx.db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(body.email, auth.user.id);
    if (taken) throw conflict('Diese E-Mail-Adresse wird bereits verwendet.');
    ctx.db
      .prepare('UPDATE users SET name = ?, email = ?, ui_language = ?, updated_at = ? WHERE id = ?')
      .run(body.name, body.email, body.uiLanguage ?? auth.user.uiLanguage, now(), auth.user.id);
    // Neue Adresse: Ein Link, der noch an die alte ging, setzt nichts mehr
    if (body.email !== auth.user.email.toLowerCase()) {
      voidLinks(ctx.db, auth.user.id);
      ctx.audit(req, 'auth.email', 'user', auth.user.id, `Eigene E-Mail-Adresse geändert: ${auth.user.email} → ${body.email}`);
    }
    return { ok: true };
  });

  /**
   * Führungen durch die Oberfläche, je Benutzer: `seen` merkt eine Führung als gesehen (angeboten wird sie dann nicht
   * mehr), `offers` schaltet die Angebote aus oder ein.
   */
  app.put('/api/auth/tours', { preHandler: guard() }, async (req) => {
    const auth = authOf(req);
    const body = z
      .object({ seen: z.string().regex(TOUR_ID).optional(), offers: z.boolean().optional() })
      .parse(req.body ?? {});
    // Frisch aus der Datenbank: Der Stand der Sitzung kann älter sein als ein zweiter Tab
    const row = ctx.db.prepare('SELECT tours FROM users WHERE id = ?').get(auth.user.id) as { tours: string | null };
    const tours = parseTours(row.tours);
    if (body.offers !== undefined) tours.offers = body.offers;
    if (body.seen && !tours.seen.includes(body.seen)) tours.seen = [...tours.seen, body.seen].slice(-MAX_SEEN_TOURS);
    ctx.db.prepare('UPDATE users SET tours = ? WHERE id = ?').run(JSON.stringify(tours), auth.user.id);
    return { tours };
  });

  app.post('/api/auth/password', { preHandler: guard(), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const auth = authOf(req);
    const body = z.object({ currentPassword: z.string().max(200), newPassword: passwordSchema }).parse(req.body);
    const checked = await assertCurrentPassword(auth.user.id, body.currentPassword);
    const hash = await hashPassword(body.newPassword);
    // Nur, wenn es noch das geprüfte ist – auch das Berechnen dauert einen Moment
    const { changes } = ctx.db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ? AND password_hash = ?').run(hash, now(), auth.user.id, checked);
    if (!changes) throw badRequest('Das aktuelle Passwort ist falsch.');
    // Ein Link aus „Passwort vergessen“ setzt danach nichts mehr
    voidLinks(ctx.db, auth.user.id, 'reset');
    destroyUserSessions(ctx.db, auth.user.id, auth.sessionId);
    const revokedTokens = revokeUserTokens(ctx.db, auth.user.id);
    ctx.audit(req, 'auth.password', 'user', auth.user.id, `Eigenes Passwort geändert${revokedTokens ? ` (${revokedTokens} Agent-/Preview-Tokens widerrufen)` : ''}`);
    return { ok: true, revokedTokens };
  });
}
