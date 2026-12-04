import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';

/**
 * Update-Assistent:
 *   GET  /api/admin/update        → Stand (installierte und neue Versionen, Gründe gegen ein Ein-Klick-Update)
 *   POST /api/admin/update/check  → jetzt bei GitHub nachsehen, dann der Stand
 *   GET  /api/admin/update/badge  → nur „gibt es etwas Neues?“ für Seitenleiste und Übersicht (für alle Angemeldeten,
 *                                   aber nur wer Einstellungen verwalten darf, bekommt `available: true`)
 */
export async function updateRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/admin/update', { preHandler: guard('settings.manage') }, async () => ctx.updates.status());

  // Jede Prüfung ist eine Anfrage an GitHub (ohne Token: 60 je Stunde und Adresse) – deshalb begrenzt
  app.post('/api/admin/update/check', { preHandler: guard('settings.manage'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async () => {
    await ctx.updates.check(true);
    return ctx.updates.status();
  });

  app.get('/api/admin/update/badge', { preHandler: guard() }, async (req) => {
    if (!authOf(req).can('settings.manage')) return { available: false, version: null };
    return ctx.updates.available();
  });
}
