import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { getDummyHash, hashPassword, verifyPassword } from '../lib/crypto';
import { HttpError, badRequest, conflict } from '../lib/errors';
import { createSession, destroySession, destroyUserSessions } from '../auth/session';
import { LoginGuard, MAX_PER_ACCOUNT, MAX_PER_SOURCE } from '../auth/login-guard';
import { authOf, guard } from '../auth/guard';
import { clearSessionCookie, emailSchema, passwordSchema, sessionToken, setSessionCookie } from './helpers';

const LOCK_MINUTES = 15;

const loginSchema = z.object({
  email: z.string().trim().max(200),
  password: z.string().max(200),
});

const invalid = () =>
  new HttpError(401, 'INVALID_CREDENTIALS', 'E-Mail oder Passwort ist falsch – oder das Konto ist nach zu vielen Versuchen kurz gesperrt.');

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  app.post('/api/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { email, password } = loginSchema.parse(req.body);
    const user = ctx.db
      .prepare('SELECT id, password_hash, is_active, failed_logins, locked_until FROM users WHERE email = ?')
      .get(email.toLowerCase()) as
      | { id: number; password_hash: string; is_active: number; failed_logins: number; locked_until: string | null }
      | undefined;

    if (!user) {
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
    if (!ok) {
      // Gezählt wird im Speicher und ohne Unterbrechung – parallele Fehlversuche können sich nicht überschreiben.
      const { blocked, lockAccount } = ctx.loginGuard.fail(user.id, source, user.password_hash);
      if (blocked) ctx.audit(null, 'auth.paused', 'user', user.id, `Anmeldung nach ${MAX_PER_SOURCE} Fehlversuchen von einem Anschluss für ${LOCK_MINUTES} Minuten pausiert`);
      if (lockAccount) {
        ctx.db.prepare('UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ?').run(new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString(), user.id);
        ctx.audit(null, 'auth.locked', 'user', user.id, `Konto nach ${MAX_PER_ACCOUNT} Fehlversuchen von vielen Anschlüssen gesperrt`);
      }
      throw invalid();
    }
    if (!user.is_active) throw invalid();
    // Parallele Versuche: Wurde das Konto gesperrt, während hier gerechnet wurde, zählt auch ein Treffer nicht mehr –
    // sonst ließe sich die Begrenzung der Versuche mit einem Schwung gleichzeitiger Anfragen umgehen.
    const fresh = ctx.db.prepare('SELECT locked_until FROM users WHERE id = ?').get(user.id) as { locked_until: string | null };
    if ((fresh.locked_until && Date.parse(fresh.locked_until) > Date.now()) || paused()) throw invalid();
    ctx.loginGuard.success(user.id, source);

    ctx.db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').run(now(), user.id);
    const previous = sessionToken(req);
    if (previous) destroySession(ctx.db, previous);
    const token = createSession(ctx.db, user.id, req.ip, req.headers['user-agent'] ?? null);
    setSessionCookie(req, reply, token);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = sessionToken(req);
    if (token) destroySession(ctx.db, token);
    clearSessionCookie(req, reply);
    return { ok: true };
  });

  /** Aktuelles Passwort prüfen – nach fünf falschen Eingaben ist für eine Viertelstunde Schluss (auch mit dem richtigen) */
  async function assertCurrentPassword(userId: number, given: string) {
    const row = ctx.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string };
    if (ctx.loginGuard.blocked(userId, LoginGuard.CURRENT_PASSWORD, row.password_hash)) {
      throw new HttpError(429, 'RATE_LIMITED', 'Zu viele Fehlversuche. Bitte in 15 Minuten noch einmal versuchen.');
    }
    if (!(await verifyPassword(given, row.password_hash))) {
      ctx.loginGuard.fail(userId, LoginGuard.CURRENT_PASSWORD, row.password_hash, false);
      throw badRequest('Das aktuelle Passwort ist falsch.');
    }
    ctx.loginGuard.success(userId, LoginGuard.CURRENT_PASSWORD);
  }

  app.get('/api/auth/me', { preHandler: guard() }, async (req) => {
    const { user } = authOf(req);
    return { user };
  });

  app.patch('/api/auth/me', { preHandler: guard() }, async (req) => {
    const auth = authOf(req);
    const body = z.object({ name: z.string().trim().min(1).max(120), email: emailSchema, currentPassword: z.string().max(200).optional() }).parse(req.body);
    // Die E-Mail-Adresse ist der Anmeldename: Sie zu ändern braucht – wie ein neues Passwort – das aktuelle Passwort.
    // Sonst ließe sich ein Konto mit einer gekaperten Sitzung dauerhaft übernehmen.
    if (body.email.toLowerCase() !== auth.user.email.toLowerCase()) {
      if (!body.currentPassword) throw badRequest('Zum Ändern der E-Mail-Adresse bitte das aktuelle Passwort eingeben.');
      await assertCurrentPassword(auth.user.id, body.currentPassword);
    }
    const taken = ctx.db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(body.email, auth.user.id);
    if (taken) throw conflict('Diese E-Mail-Adresse wird bereits verwendet.');
    ctx.db.prepare('UPDATE users SET name = ?, email = ?, updated_at = ? WHERE id = ?').run(body.name, body.email, now(), auth.user.id);
    return { ok: true };
  });

  app.post('/api/auth/password', { preHandler: guard(), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const auth = authOf(req);
    const body = z.object({ currentPassword: z.string().max(200), newPassword: passwordSchema }).parse(req.body);
    await assertCurrentPassword(auth.user.id, body.currentPassword);
    const hash = await hashPassword(body.newPassword);
    ctx.db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, now(), auth.user.id);
    destroyUserSessions(ctx.db, auth.user.id, auth.sessionId);
    ctx.audit(req, 'auth.password', 'user', auth.user.id, 'Eigenes Passwort geändert');
    return { ok: true };
  });
}
