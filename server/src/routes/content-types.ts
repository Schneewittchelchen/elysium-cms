import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { guard } from '../auth/guard';
import { badRequest } from '../lib/errors';
import { contentTypeInputSchema, contentTypeKeySchema } from '../content/content-types';
import { generateComponent } from '../content/typegen';
import { FRONTEND_FRAMEWORKS } from '../core/settings';

/** Inhaltstypen */
export async function contentTypeRoutes(app: FastifyInstance, ctx: AppContext) {
  const { contentTypes } = ctx;

  app.get('/api/admin/content-types', { preHandler: guard('pages.view') }, async () => {
    const usage = new Map(
      (ctx.db.prepare('SELECT type_key, COUNT(*) AS c FROM content_elements GROUP BY type_key').all() as { type_key: string; c: number }[]).map(
        (r) => [r.type_key, r.c],
      ),
    );
    return contentTypes.list().map((t) => ({ ...t, usage: usage.get(t.key) ?? 0 }));
  });

  app.get('/api/admin/content-types/:key', { preHandler: guard('pages.view') }, async (req) => {
    const { key } = z.object({ key: z.string().max(60) }).parse(req.params);
    return { ...contentTypes.require(key), usage: contentTypes.usage(key) };
  });

  // Gerüst für die Frontend-Komponente eines Elementtyps – für das Framework aus den Einstellungen oder das gewünschte
  app.get('/api/admin/content-types/:key/component', { preHandler: guard('pages.view') }, async (req) => {
    const { key } = z.object({ key: z.string().max(60) }).parse(req.params);
    const { framework } = z.object({ framework: z.enum(FRONTEND_FRAMEWORKS).optional() }).parse(req.query);
    const type = contentTypes.require(key);
    if (type.kind !== 'element') throw badRequest('Ein Gerüst gibt es nur für Elementtypen – Datensätze stellt das Frontend in eigenen Listen und Detailseiten dar.');
    return generateComponent(type, framework ?? ctx.settings.site().framework);
  });

  app.post('/api/admin/content-types', { preHandler: guard('contentTypes.manage') }, async (req) => {
    const body = contentTypeInputSchema.extend({ key: contentTypeKeySchema }).parse(req.body);
    const type = contentTypes.create(body.key, body);
    ctx.audit(req, 'contentType.create', 'contentType', type.key, `Inhaltstyp „${type.name}“ angelegt`);
    return type;
  });

  app.put('/api/admin/content-types/:key', { preHandler: guard('contentTypes.manage') }, async (req) => {
    const { key } = z.object({ key: z.string().max(60) }).parse(req.params);
    const type = contentTypes.update(key, contentTypeInputSchema.parse(req.body));
    ctx.audit(req, 'contentType.update', 'contentType', key, `Inhaltstyp „${type.name}“ geändert`);
    return type;
  });

  app.delete('/api/admin/content-types/:key', { preHandler: guard('contentTypes.manage') }, async (req) => {
    const { key } = z.object({ key: z.string().max(60) }).parse(req.params);
    contentTypes.delete(key);
    ctx.audit(req, 'contentType.delete', 'contentType', key, `Inhaltstyp „${key}“ gelöscht`);
    return { ok: true };
  });
}
