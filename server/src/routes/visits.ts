import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { VISIT_RANGES, type VisitRange, type VisitScope } from '../content/visits';

const hostOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).hostname : '';
  } catch {
    return '';
  }
};

/**
 * Besucherstatistik.
 *
 *   POST /api/delivery/visit   – die Website meldet einen Seitenaufruf: { "p": "/produkte", "r": "suchmaschine.de", "w": 1280, "c": "Kampagne" }
 *                                oder ein Ereignis: { "e": "Formular abgeschickt" }
 *   GET  /api/admin/visits     – die Auswertung fürs Backend
 *
 * Die Meldung braucht keine Anmeldung und verrät nichts: Sie antwortet immer gleich, egal ob gezählt wurde.
 */
export async function visitRoutes(app: FastifyInstance, ctx: AppContext) {
  const hit = z.object({
    p: z.string().min(1).max(600).optional(),
    r: z.string().max(300).optional(),
    w: z.number().int().min(0).max(20_000).optional(),
    c: z.string().max(200).optional(),
    e: z.string().min(1).max(200).optional(),
  });

  app.post('/api/delivery/visit', { bodyLimit: 2048, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    // navigator.sendBeacon schickt Text – so braucht die Website keine CORS-Freigabe
    let raw: unknown = req.body;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = null;
      }
    }
    const parsed = hit.safeParse(raw);
    if (parsed.success) {
      // Ein Wechsel innerhalb der Website ist keine Herkunft – auch dann nicht, wenn die Website es anders meldet
      const site = hostOf(req.headers.origin) || hostOf(req.headers.referer);
      const source = hostOf(parsed.data.r?.includes('://') ? parsed.data.r : parsed.data.r ? `https://${parsed.data.r}` : undefined);
      const who = { ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') };
      try {
        if (parsed.data.e) ctx.visits.event({ name: parsed.data.e, ...who });
        else if (parsed.data.p)
          ctx.visits.record({
            path: parsed.data.p,
            source: source && source !== site ? source : '',
            campaign: parsed.data.c,
            width: parsed.data.w,
            language: String(req.headers['accept-language'] ?? ''),
            ...who,
          });
      } catch (err) {
        req.log.warn({ err }, 'Besuch nicht gezählt');
      }
    }
    return reply.code(204).send();
  });

  app.get('/api/admin/visits', { preHandler: guard('stats.view') }, async (req) => {
    const wanted = (req.query as { range?: string }).range;
    const range = VISIT_RANGES.includes(wanted as VisitRange) ? (wanted as VisitRange) : '30d';
    // Zahlen der öffentlichen Website darf jeder sehen, der Seiten sieht – der Weg in den Editor bleibt beim eigenen Bereich
    return ctx.visits.summary(range, new Date(), visitScope(ctx, authOf(req).user.pageMounts));
  });
}

/**
 * Sicht auf die Auswertung für einen Seitenbereich: Außerhalb davon gibt es Titel und heutige Adresse nur für Seiten,
 * die gerade öffentlich sind – eine zurückgezogene, umbenannte Seite verriete sonst ihren Arbeitstitel.
 */
export const visitScope =
  (ctx: AppContext, mounts: number[] | null): VisitScope =>
  (pageId) =>
    ctx.pages.isWithin(pageId, mounts) ? 'open' : ctx.delivery.findById(pageId, false) ? 'named' : 'path';
