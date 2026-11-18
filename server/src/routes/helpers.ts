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

export const emailSchema = z.email('Ungültige E-Mail-Adresse').max(200).transform((v) => v.toLowerCase());

export function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: req.protocol === 'https',
    maxAge: 7 * 24 * 60 * 60,
  });
}

export function clearSessionCookie(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}
