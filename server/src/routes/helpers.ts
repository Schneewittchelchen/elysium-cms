import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SESSION_COOKIE } from '../auth/session';

export const idParams = z.object({ id: z.coerce.number().int().positive() });
export const parseId = (req: FastifyRequest) => idParams.parse(req.params).id;

export const passwordSchema = z
  .string()
  .min(10, 'Mindestens 10 Zeichen')
  .max(200, 'Höchstens 200 Zeichen')
  .refine((v) => new Set(v).size >= 5, 'Das Passwort ist zu einfach');

export const emailSchema = z.email('Ungültige E-Mail-Adresse').max(200, 'Höchstens 200 Zeichen').transform((v) => v.toLowerCase());

/** Hinter einem TLS-Proxy ohne ELYSIUM_TRUST_PROXY sieht der Server nur http – die öffentliche URL verrät https */
const isSecure = (req: FastifyRequest) => req.protocol === 'https' || (process.env.ELYSIUM_PUBLIC_URL ?? '').startsWith('https://');

/**
 * Über HTTPS heißt das Cookie „__Host-…“: Browser akzeptieren dieses Präfix nur mit Secure, Path=/ und ohne Domain.
 * Eine Nachbar-Subdomain (z. B. www. neben cms.) kann so kein eigenes Sitzungs-Cookie unterschieben.
 */
export const sessionCookieName = (req: FastifyRequest) => (isSecure(req) ? `__Host-${SESSION_COOKIE}` : SESSION_COOKIE);
export const sessionToken = (req: FastifyRequest) => req.cookies[sessionCookieName(req)];

export function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string) {
  reply.setCookie(sessionCookieName(req), token, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: isSecure(req),
    maxAge: 7 * 24 * 60 * 60,
  });
}

export function clearSessionCookie(req: FastifyRequest, reply: FastifyReply) {
  reply.clearCookie(sessionCookieName(req), { path: '/', secure: isSecure(req), httpOnly: true, sameSite: 'strict' });
}
