import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now, parseJson } from '../db/connection';
import { HttpError, badRequest, conflict, notFound } from '../lib/errors';
import { authOf, guard } from '../auth/guard';
import { destroyUserSessions, revokeUserTokens } from '../auth/session';
import { hashRecoveryCode, newRecoveryCodes, newTotpSecret, otpauthUri, verifyTotp } from '../auth/totp';
import { ChallengeStore, SUPPORTED_ALGORITHMS, WebAuthnError, verifyAssertion, verifyRegistration } from '../auth/webauthn';
import { currentPasswordCheck, startSession } from './auth';
import { parseId } from './helpers';

const MAX_PASSKEYS = 10;
const SETUP_MINUTES = 10;

const b64u = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/);
const passwordField = z.string().min(1, 'Bitte das aktuelle Passwort eingeben').max(200);

/** Kennung, die der Passkey für das Konto speichert – keine E-Mail, nichts Persönliches */
export const userHandle = (userId: number) => Buffer.from(`elysium-user-${userId}`).toString('base64url');

/**
 * Adresse, an die Passkeys gebunden werden. Ist ELYSIUM_PUBLIC_URL gesetzt, gilt nur sie; sonst die Adresse, unter der
 * das Backend gerade aufgerufen wird (der Browser nennt sie im Origin-Header, sie muss zum Host der Anfrage passen).
 */
export function relyingParty(ctx: AppContext, req: FastifyRequest) {
  const header = req.headers.origin;
  let url: URL | null = null;
  try {
    url = typeof header === 'string' ? new URL(header) : null;
  } catch {
    url = null;
  }
  if (!url || !/^https?:$/.test(url.protocol)) throw badRequest('Passkeys brauchen einen Browser, der seine Adresse nennt.');
  const own = ctx.config.publicUrl ? new URL(ctx.config.publicUrl).origin === url.origin : url.host === req.host;
  // In der Entwicklung läuft das Backend oft hinter dem Dev-Server des Admins (anderer Port)
  const local = !ctx.config.production && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!own && !local) throw badRequest('Passkeys funktionieren nur unter der eigenen Adresse des Backends.');
  return { origin: url.origin, rpId: url.hostname };
}

/** Antwort des Browsers beim Anmelden mit Passkey: die ausgegebene Aufgabe (`id`) und die Signatur des Geräts */
export const assertionSchema = z.object({
  id: b64u(40),
  credential: z.object({
    id: b64u(1400),
    response: z.object({
      clientDataJSON: b64u(8000),
      authenticatorData: b64u(4000),
      signature: b64u(4000),
      userHandle: b64u(200).nullish(),
    }),
  }),
});

/**
 * Anmeldeschutz, den jede Person für sich einschalten kann – nichts davon ist Pflicht:
 *  - zweiter Faktor per Authenticator-App (mit Wiederherstellungscodes)
 *  - Passkeys (ersetzen Passwort und Code)
 */
export async function securityRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const assertCurrentPassword = currentPasswordCheck(ctx);
  const challenges = new ChallengeStore();
  /** Begonnene Einrichtung der App: erst nach dem ersten richtigen Code wird das Geheimnis gespeichert */
  const pendingTotp = new Map<number, { secret: string; expires: number }>();

  const securityOf = (userId: number) => {
    const row = db.prepare('SELECT totp_enabled_at, recovery_codes FROM users WHERE id = ?').get(userId) as { totp_enabled_at: string | null; recovery_codes: string };
    const passkeys = db
      .prepare('SELECT id, name, created_at, last_used_at, backed_up FROM passkeys WHERE user_id = ? ORDER BY created_at')
      .all(userId) as { id: number; name: string; created_at: string; last_used_at: string | null; backed_up: number }[];
    return {
      totp: { enabled: !!row.totp_enabled_at, enabledAt: row.totp_enabled_at, recoveryCodesLeft: row.totp_enabled_at ? parseJson<string[]>(row.recovery_codes, []).length : 0 },
      passkeys: passkeys.map((p) => ({ id: p.id, name: p.name, createdAt: p.created_at, lastUsedAt: p.last_used_at, synced: !!p.backed_up })),
    };
  };

  app.get('/api/auth/security', { preHandler: guard() }, async (req) => securityOf(authOf(req).user.id));

  // ---------------------------------------------------------------- Authenticator-App

  const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  app.post('/api/auth/totp/setup', { preHandler: guard(), ...limited }, async (req) => {
    const auth = authOf(req);
    const body = z.object({ currentPassword: passwordField }).parse(req.body);
    if (securityOf(auth.user.id).totp.enabled) throw conflict('Die Authenticator-App ist bereits eingerichtet.');
    await assertCurrentPassword(auth.user.id, body.currentPassword);
    const secret = newTotpSecret();
    for (const [id, p] of pendingTotp) if (p.expires < Date.now()) pendingTotp.delete(id);
    pendingTotp.set(auth.user.id, { secret, expires: Date.now() + SETUP_MINUTES * 60_000 });
    return { secret, uri: otpauthUri(secret, auth.user.email, ctx.settings.site().name || 'Elysium CMS') };
  });

  app.post('/api/auth/totp/enable', { preHandler: guard(), ...limited }, async (req) => {
    const auth = authOf(req);
    const body = z.object({ code: z.string().trim().max(20) }).parse(req.body);
    const pending = pendingTotp.get(auth.user.id);
    if (!pending || pending.expires < Date.now()) throw badRequest('Die Einrichtung ist abgelaufen – bitte noch einmal beginnen.');
    const step = verifyTotp(pending.secret, body.code, null);
    if (step === null) throw new HttpError(422, 'INVALID_FIELDS', 'Der Code stimmt nicht.', { fields: { code: 'Der Code stimmt nicht – ist die Uhrzeit des Geräts richtig?' } });
    pendingTotp.delete(auth.user.id);
    const codes = newRecoveryCodes();
    db.prepare('UPDATE users SET totp_secret = ?, totp_enabled_at = ?, totp_last_step = ?, recovery_codes = ?, updated_at = ? WHERE id = ?').run(
      pending.secret,
      now(),
      step,
      JSON.stringify(codes.map(hashRecoveryCode)),
      now(),
      auth.user.id,
    );
    // Wer noch woanders angemeldet ist, soll dort den neuen Schutz auch durchlaufen
    destroyUserSessions(db, auth.user.id, auth.sessionId);
    // Wer den Schutz einschaltet, sichert sein Konto – auch Tokens, die mit einer gekaperten Sitzung entstanden sein könnten, enden
    const revokedTokens = revokeUserTokens(db, auth.user.id);
    ctx.audit(req, 'auth.2fa.enable', 'user', auth.user.id, `Zweiten Faktor (Authenticator-App) eingeschaltet${revokedTokens ? ` (${revokedTokens} Agent-/Preview-Tokens widerrufen)` : ''}`);
    return { recoveryCodes: codes, revokedTokens };
  });

  app.post('/api/auth/totp/recovery-codes', { preHandler: guard(), ...limited }, async (req) => {
    const auth = authOf(req);
    const body = z.object({ currentPassword: passwordField }).parse(req.body);
    if (!securityOf(auth.user.id).totp.enabled) throw badRequest('Die Authenticator-App ist nicht eingerichtet.');
    await assertCurrentPassword(auth.user.id, body.currentPassword);
    const codes = newRecoveryCodes();
    db.prepare('UPDATE users SET recovery_codes = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(codes.map(hashRecoveryCode)), now(), auth.user.id);
    ctx.audit(req, 'auth.2fa.codes', 'user', auth.user.id, 'Neue Wiederherstellungscodes erzeugt');
    return { recoveryCodes: codes };
  });

  app.post('/api/auth/totp/disable', { preHandler: guard(), ...limited }, async (req) => {
    const auth = authOf(req);
    const body = z.object({ currentPassword: passwordField }).parse(req.body);
    await assertCurrentPassword(auth.user.id, body.currentPassword);
    db.prepare("UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL, recovery_codes = '[]', updated_at = ? WHERE id = ?").run(now(), auth.user.id);
    pendingTotp.delete(auth.user.id);
    ctx.audit(req, 'auth.2fa.disable', 'user', auth.user.id, 'Zweiten Faktor (Authenticator-App) ausgeschaltet');
    return { ok: true };
  });

  // ---------------------------------------------------------------- Passkeys verwalten

  app.post('/api/auth/passkeys/options', { preHandler: guard(), ...limited }, async (req) => {
    const auth = authOf(req);
    const body = z.object({ currentPassword: passwordField }).parse(req.body);
    const rp = relyingParty(ctx, req);
    const existing = db.prepare('SELECT credential_id FROM passkeys WHERE user_id = ?').all(auth.user.id) as { credential_id: string }[];
    if (existing.length >= MAX_PASSKEYS) throw conflict(`Mehr als ${MAX_PASSKEYS} Passkeys pro Konto sind nicht möglich.`);
    // Ein Passkey ist ein vollwertiger Zugang – mit einer gekaperten Sitzung allein soll sich keiner anlegen lassen
    await assertCurrentPassword(auth.user.id, body.currentPassword);
    const { id, challenge } = challenges.issue('register', auth.user.id);
    return {
      id,
      publicKey: {
        challenge,
        rp: { id: rp.rpId, name: ctx.settings.site().name || 'Elysium CMS' },
        user: { id: userHandle(auth.user.id), name: auth.user.email, displayName: auth.user.name },
        pubKeyCredParams: SUPPORTED_ALGORITHMS.map((alg) => ({ type: 'public-key', alg })),
        timeout: 300_000,
        attestation: 'none',
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        excludeCredentials: existing.map((e) => ({ type: 'public-key', id: e.credential_id })),
      },
    };
  });

  const registration = z.object({
    id: b64u(40),
    name: z.string().trim().min(1, 'Name fehlt').max(60),
    credential: z.object({
      response: z.object({
        clientDataJSON: b64u(8000),
        attestationObject: b64u(40_000),
        transports: z.array(z.string().max(20)).max(10).optional(),
      }),
    }),
  });

  app.post('/api/auth/passkeys', { preHandler: guard(), ...limited }, async (req) => {
    const auth = authOf(req);
    const body = registration.parse(req.body);
    const rp = relyingParty(ctx, req);
    const challenge = challenges.take(body.id, 'register', auth.user.id);
    if (!challenge) throw badRequest('Das hat zu lange gedauert – bitte noch einmal versuchen.');
    let key;
    try {
      key = verifyRegistration(body.credential.response, { challenge, ...rp });
    } catch (err) {
      if (err instanceof WebAuthnError) throw badRequest(`Der Passkey konnte nicht angelegt werden: ${err.message}.`);
      throw err;
    }
    if (db.prepare('SELECT 1 FROM passkeys WHERE credential_id = ?').get(key.credentialId)) throw conflict('Dieser Passkey ist bereits hinterlegt.');
    if ((db.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').get(auth.user.id) as { n: number }).n >= MAX_PASSKEYS) {
      throw conflict(`Mehr als ${MAX_PASSKEYS} Passkeys pro Konto sind nicht möglich.`);
    }
    db.prepare(
      'INSERT INTO passkeys (user_id, credential_id, public_key, alg, counter, rp_id, name, transports, backed_up, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(auth.user.id, key.credentialId, key.publicKey, key.alg, key.counter, rp.rpId, body.name, JSON.stringify(body.credential.response.transports ?? []), key.backedUp ? 1 : 0, now());
    ctx.audit(req, 'auth.passkey.add', 'user', auth.user.id, `Passkey „${body.name}“ angelegt`);
    return securityOf(auth.user.id);
  });

  app.delete('/api/auth/passkeys/:id', { preHandler: guard(), ...limited }, async (req) => {
    const auth = authOf(req);
    const body = z.object({ currentPassword: passwordField }).parse(req.body ?? {});
    const owned = db.prepare('SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?').get(parseId(req), auth.user.id);
    if (!owned) throw notFound('Passkey nicht gefunden.');
    // Ohne Passkey verlangt auch „Passwort vergessen“ keinen mehr – eine gekaperte Sitzung allein darf den Schutz nicht abbauen
    await assertCurrentPassword(auth.user.id, body.currentPassword);
    const row = db.prepare('SELECT name FROM passkeys WHERE id = ? AND user_id = ?').get(parseId(req), auth.user.id) as { name: string } | undefined;
    if (!row) throw notFound('Passkey nicht gefunden.');
    db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(parseId(req), auth.user.id);
    // Ein entfernter Passkey kann einer gewesen sein, den jemand Fremdes angelegt hat – seine Tokens sollen nicht weiterleben
    const revokedTokens = revokeUserTokens(db, auth.user.id);
    ctx.audit(req, 'auth.passkey.remove', 'user', auth.user.id, `Passkey „${row.name}“ entfernt${revokedTokens ? ` (${revokedTokens} Agent-/Preview-Tokens widerrufen)` : ''}`);
    return { ...securityOf(auth.user.id), revokedTokens };
  });

  // ---------------------------------------------------------------- Mit Passkey anmelden

  app.post('/api/auth/passkey-login/options', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const rp = relyingParty(ctx, req);
    const { id, challenge } = challenges.issue('login', null);
    // Ohne Liste erlaubter Passkeys: Der Browser zeigt die für diese Adresse gespeicherten an – niemand muss vorher
    // eine E-Mail-Adresse nennen, und das Backend verrät nicht, welche Konten es gibt.
    return { id, publicKey: { challenge, rpId: rp.rpId, timeout: 300_000, userVerification: 'required' } };
  });

  const refused = () => new HttpError(401, 'INVALID_PASSKEY', 'Mit diesem Passkey ist hier keine Anmeldung möglich.');

  app.post('/api/auth/passkey-login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = assertionSchema.parse(req.body);
    const rp = relyingParty(ctx, req);
    const challenge = challenges.take(body.id, 'login', null);
    if (!challenge) throw badRequest('Das hat zu lange gedauert – bitte noch einmal versuchen.');
    const row = db
      .prepare('SELECT p.id, p.user_id, p.public_key, p.alg, p.counter, p.name, u.is_active FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.credential_id = ?')
      .get(body.credential.id) as { id: number; user_id: number; public_key: string; alg: number; counter: number; name: string; is_active: number } | undefined;
    if (!row) throw refused();
    const handle = body.credential.response.userHandle;
    if (handle && handle !== userHandle(row.user_id)) throw refused();
    let result;
    try {
      result = verifyAssertion(body.credential.response, { challenge, ...rp }, { publicKey: row.public_key, alg: row.alg, counter: row.counter });
    } catch (err) {
      if (!(err instanceof WebAuthnError)) throw err;
      ctx.audit(null, 'auth.passkey.refused', 'user', row.user_id, `Anmeldung mit Passkey „${row.name}“ abgelehnt: ${err.message}`);
      throw refused();
    }
    if (!row.is_active) throw refused();
    db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(result.counter, now(), row.id);
    // Eine Sperre nach falschen Passwörtern gilt dem Passwort – der Passkey lässt sich nicht erraten und bleibt nutzbar
    startSession(ctx, req, reply, row.user_id, { clearLock: false, via: `mit Passkey „${row.name}“` });
    return { ok: true };
  });
}
