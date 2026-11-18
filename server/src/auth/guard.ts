import type { FastifyRequest } from 'fastify';
import { forbidden, unauthorized } from '../lib/errors';
import type { AuthContext } from './session';

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

/** preHandler: verlangt Anmeldung und – optional – alle genannten Berechtigungen. */
export function guard(...permissions: string[]) {
  return async (req: FastifyRequest) => {
    if (!req.auth) throw unauthorized();
    for (const p of permissions) if (!req.auth.can(p)) throw forbidden();
  };
}

/** Für Handler: liefert den angemeldeten Benutzer (guard muss vorher gelaufen sein). */
export function authOf(req: FastifyRequest): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}
