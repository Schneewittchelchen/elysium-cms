import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { guard } from '../auth/guard';

/** Sicherungen */
export async function backupRoutes(app: FastifyInstance, ctx: AppContext) {
  const backupView = () => ({ settings: ctx.backups.settings(), backups: ctx.backups.list(), dir: ctx.backups.dir });

  app.get('/api/admin/backups', { preHandler: guard('settings.manage') }, async () => backupView());

  app.post('/api/admin/backups', { preHandler: guard('settings.manage') }, async (req) => {
    const backup = await ctx.backups.create('manual');
    ctx.audit(req, 'backup.create', 'system', null, `Sicherung ${backup.name} angelegt`);
    return backupView();
  });

  app.put('/api/admin/backups/settings', { preHandler: guard('settings.manage') }, async (req) => {
    ctx.backups.setSettings(z.object({ auto: z.boolean(), keep: z.number().int().min(1).max(60) }).parse(req.body));
    ctx.audit(req, 'backup.settings', 'system', null, 'Einstellungen der Sicherungen geändert');
    return backupView();
  });

  app.delete('/api/admin/backups/:name', { preHandler: guard('settings.manage') }, async (req) => {
    const { name } = z.object({ name: z.string().max(40) }).parse(req.params);
    ctx.backups.delete(name);
    ctx.audit(req, 'backup.delete', 'system', null, `Sicherung ${name} gelöscht`);
    return backupView();
  });
}
