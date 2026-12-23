import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { WEBHOOK_EVENTS } from '../core/webhooks';
import { parseId } from './helpers';

/** Webhooks */
export async function webhookRoutes(app: FastifyInstance, ctx: AppContext) {
  const webhookInput = z.object({
    name: z.string().trim().min(1, 'Name fehlt').max(100),
    url: z.string().trim().min(1, 'Adresse fehlt').max(500),
    events: z.array(z.string().max(60)).max(20),
    active: z.boolean().optional(),
  });

  app.get('/api/admin/webhooks', { preHandler: guard('settings.manage') }, async () => ({ events: WEBHOOK_EVENTS, hooks: ctx.webhooks.list() }));

  app.post('/api/admin/webhooks', { preHandler: guard('settings.manage') }, async (req) => {
    const hook = ctx.webhooks.create(webhookInput.parse(req.body), authOf(req).user.id);
    ctx.audit(req, 'webhook.create', 'webhook', hook.id, `Webhook „${hook.name}“ angelegt`);
    return hook;
  });

  app.patch('/api/admin/webhooks/:id', { preHandler: guard('settings.manage') }, async (req) => {
    const hook = ctx.webhooks.update(parseId(req), webhookInput.parse(req.body));
    ctx.audit(req, 'webhook.update', 'webhook', hook.id, `Webhook „${hook.name}“ geändert`);
    return hook;
  });

  app.delete('/api/admin/webhooks/:id', { preHandler: guard('settings.manage') }, async (req) => {
    const hook = ctx.webhooks.delete(parseId(req));
    ctx.audit(req, 'webhook.delete', 'webhook', hook.id, `Webhook „${hook.name}“ gelöscht`);
    return { ok: true };
  });

  app.get('/api/admin/webhooks/:id/deliveries', { preHandler: guard('settings.manage') }, async (req) => ({ deliveries: ctx.webhooks.deliveries(parseId(req)) }));

  app.post('/api/admin/webhooks/:id/test', { preHandler: guard('settings.manage') }, async (req) => ctx.webhooks.test(parseId(req)));
}
