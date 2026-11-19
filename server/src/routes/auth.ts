import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { getDummyHash, hashPassword, verifyPassword } from '../lib/crypto';
import { HttpError, badRequest, conflict } from '../lib/errors';
import { createSession, destroySession, destroyUserSessions } from '../auth/session';
import { authOf, guard } from '../auth/guard';
import { clearSessionCookie, emailSchema, passwordSchema, sessionToken, setSessionCookie } from './helpers';

const MAX_FAILED = 5;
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
    if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
      await verifyPassword(password, await getDummyHash());
      throw invalid();
    }
    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) {
      // Atomar hochzählen – parallele Fehlversuche dürfen sich nicht gegenseitig überschreiben.
      const { failed_logins: failed } = ctx.db
        .prepare('UPDATE users SET failed_logins = failed_logins + 1 WHERE id = ? RETURNING failed_logins')
        .get(user.id) as { failed_logins: number };
      if (failed >= MAX_FAILED) {
        const res = ctx.db
          .prepare('UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ? AND failed_logins >= ?')
          .run(new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString(), user.id, MAX_FAILED);
        if (res.changes) ctx.audit(null, 'auth.locked', 'user', user.id, `Konto nach ${MAX_FAILED} Fehlversuchen gesperrt`);
      }
      throw invalid();
    }
    if (!user.is_active) throw invalid();
    // Parallele Versuche: Wurde das Konto gesperrt, während hier gerechnet wurde, zählt auch ein Treffer nicht mehr –
    // sonst ließe sich die Begrenzung auf 5 Versuche mit einem Schwung gleichzeitiger Anfragen umgehen.
    const fresh = ctx.db.prepare('SELECT locked_until FROM users WHERE id = ?').get(user.id) as { locked_until: string | null };
    if (fresh.locked_until && Date.parse(fresh.locked_until) > Date.now()) throw invalid();

    ctx.db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').run(now(), user.id);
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

  app.get('/api/auth/me', { preHandler: guard() }, async (req) => {
    const { user } = authOf(req);
    return { user };
  });

  app.patch('/api/auth/me', { preHandler: guard() }, async (req) => {
    const auth = authOf(req);
    const body = z.object({ name: z.string().trim().min(1).max(120), email: emailSchema }).parse(req.body);
    const taken = ctx.db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(body.email, auth.user.id);
    if (taken) throw conflict('Diese E-Mail-Adresse wird bereits verwendet.');
    ctx.db.prepare('UPDATE users SET name = ?, email = ?, updated_at = ? WHERE id = ?').run(body.name, body.email, now(), auth.user.id);
    return { ok: true };
  });

  app.post('/api/auth/password', { preHandler: guard(), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const auth = authOf(req);
    const body = z.object({ currentPassword: z.string().max(200), newPassword: passwordSchema }).parse(req.body);
    const row = ctx.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(auth.user.id) as { password_hash: string };
    if (!(await verifyPassword(body.currentPassword, row.password_hash))) {
      throw badRequest('Das aktuelle Passwort ist falsch.');
    }
    const hash = await hashPassword(body.newPassword);
    ctx.db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, now(), auth.user.id);
    destroyUserSessions(ctx.db, auth.user.id, auth.sessionId);
    ctx.audit(req, 'auth.password', 'user', auth.user.id, 'Eigenes Passwort geändert');
    return { ok: true };
  });
}
