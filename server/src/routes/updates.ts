import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';

/**
 * Update-Assistent:
 *   GET  /api/admin/update          → Stand (installierte und neue Versionen, Gründe gegen ein Ein-Klick-Update,
 *                                     Fortschritt eines laufenden Updates, Ergebnis des letzten) + `rollbackBackup`
 *   POST /api/admin/update/check    → jetzt bei GitHub nachsehen, dann der Stand
 *   GET  /api/admin/update/badge    → nur „gibt es etwas Neues?“ für Seitenleiste und Übersicht (für alle Angemeldeten,
 *                                     aber nur wer Einstellungen verwalten darf, bekommt `available: true`)
 *   POST /api/admin/update/start    → { version, acceptBreaking } Update anstoßen → 202; läuft im Hintergrund
 *                                     (409 `busy` / `not-allowed`, 422 `breaking` ohne Bestätigung)
 *   POST /api/admin/update/rollback → zurück zur aufbewahrten vorherigen Version → 202
 *   GET  /api/trial/health          → nur im Probelauf (ELYSIUM_TRIAL=1): { ok, navigationOk, extensionErrors }
 */
export async function updateRoutes(app: FastifyInstance, ctx: AppContext) {
  // Dazu für „Zurück zur vorherigen Version“: Muss dabei die Sicherung von vor dem Update zurück (Inhalte seitdem gehen
  // verloren)? null: Datenbank bleibt; false: müsste zurück, aber die Sicherung fehlt
  const status = async () => ({ ...(await ctx.updates.status()), rollbackBackup: ctx.updateRunner.rollbackPlan().backup });
  app.get('/api/admin/update', { preHandler: guard('settings.manage') }, status);

  // Jede Prüfung ist eine Anfrage an GitHub (ohne Token: 60 je Stunde und Adresse) – deshalb begrenzt
  app.post('/api/admin/update/check', { preHandler: guard('settings.manage'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async () => {
    await ctx.updates.check(true);
    return status();
  });

  app.get('/api/admin/update/badge', { preHandler: guard() }, async (req) => {
    if (!authOf(req).can('settings.manage')) return { available: false, version: null };
    return ctx.updates.available();
  });

  const startBody = z.object({ version: z.string().trim().min(1).max(64), acceptBreaking: z.boolean().optional().default(false) });
  app.post('/api/admin/update/start', { preHandler: guard('settings.manage') }, async (req, reply) => {
    const { version, acceptBreaking } = startBody.parse(req.body ?? {});
    ctx.updateRunner.start(version, { acceptBreaking, userId: authOf(req).user.id });
    return reply.code(202).send({ progress: ctx.updateRunner.progress });
  });

  app.post('/api/admin/update/rollback', { preHandler: guard('settings.manage') }, async (req, reply) => {
    ctx.updateRunner.rollback(authOf(req).user.id);
    return reply.code(202).send({ progress: ctx.updateRunner.progress });
  });

  // Gesundheit im Probelauf: Navigation aus der (kopierten) Datenbank lesbar, eingeschaltete Extensions geladen.
  // Den Server des Probelaufs erreicht nur der Update-Ablauf (lauscht nur lokal, auf einem zufälligen Port).
  if (ctx.config.trial) {
    app.get('/api/trial/health', async () => {
      // Getrennt gemeldet: Läuft die Version (Navigation lesbar)? Welche Extensions laden nicht? Der Update-Ablauf
      // entscheidet selbst, welche Extension-Fehler zählen (heute schon kaputte nicht).
      let navigationOk = true;
      try {
        await ctx.delivery.navigation({ preview: false, baseUrl: 'http://127.0.0.1', mounts: null });
      } catch (err) {
        ctx.log.error({ err }, 'Probelauf: Navigation lässt sich nicht lesen');
        navigationOk = false;
      }
      const extensionErrors = ctx.extensions.failures();
      return { ok: navigationOk && extensionErrors.length === 0, navigationOk, extensionErrors };
    });
  }
}
