import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { parseId } from './helpers';

/** Weiterleitungen */
export async function redirectRoutes(app: FastifyInstance, ctx: AppContext) {
  // Wer auf Seitenbereiche beschränkt ist, arbeitet nur mit Weiterleitungen zu Seiten in seinem Bereich – die Liste
  // nennt sonst Titel und Adressen fremder (auch unveröffentlichter) Seiten. Eine freie Ziel-Adresse (auch neben einer
  // Seite) führt aus dem Bereich hinaus, womöglich auf eine fremde Website – das bleibt Personen ohne Bereich vorbehalten.
  const redirectAllowed = (req: FastifyRequest, r: { toPageId: number | null; toUrl?: string | null }) => {
    const mounts = authOf(req).user.pageMounts;
    return mounts === null || (!r.toUrl && r.toPageId !== null && ctx.pages.exists(r.toPageId) && ctx.pages.isWithin(r.toPageId, mounts));
  };

  app.get('/api/admin/redirects', { preHandler: guard('redirects.manage') }, async (req) => {
    const index = ctx.delivery.pathIndex(); // einmal für alle Zeilen
    const def = ctx.settings.defaultLanguage();
    return ctx.redirects.list().filter((r) => redirectAllowed(req, r)).map((r) => ({
      ...r,
      target: r.toUrl ?? (r.toPageId ? (index.get(r.toLang || def)?.get(r.toPageId) ?? null) : null),
      targetTitle: r.toPageId ? (ctx.pages.get(r.toPageId)?.title ?? null) : null,
    }));
  });

  app.post('/api/admin/redirects', { preHandler: guard('redirects.manage') }, async (req) => {
    const input = z
      .object({
        fromPath: z.string().trim().min(2).max(500).startsWith('/', 'Muss mit / beginnen'),
        toPageId: z.number().int().positive().nullable().optional(),
        toUrl: z.string().trim().max(2000).nullable().optional(),
        statusCode: z.union([z.literal(301), z.literal(302)]).default(301),
      })
      .parse(req.body);
    if (!redirectAllowed(req, { toPageId: input.toPageId ?? null, toUrl: input.toUrl })) throw forbidden('Du kannst nur auf Seiten in deinem Bereich weiterleiten.');
    if (input.toPageId && !ctx.pages.exists(input.toPageId)) throw badRequest('Zielseite existiert nicht.');
    const r = ctx.redirects.create({ ...input, toLang: '' });
    ctx.audit(req, 'redirect.create', 'redirect', r.id, `Weiterleitung ${r.fromPath} angelegt`);
    return r;
  });

  app.delete('/api/admin/redirects/:id', { preHandler: guard('redirects.manage') }, async (req) => {
    const id = parseId(req);
    const existing = ctx.redirects.list().find((r) => r.id === id);
    if (!existing || !redirectAllowed(req, existing)) throw notFound('Weiterleitung nicht gefunden.');
    ctx.redirects.delete(id);
    ctx.audit(req, 'redirect.delete', 'redirect', id, `Weiterleitung #${id} gelöscht`);
    return { ok: true };
  });
}
