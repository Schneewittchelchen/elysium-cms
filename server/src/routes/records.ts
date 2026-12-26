import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { forbidden, notFound } from '../lib/errors';
import { emptyData, normalizeData, normalizeDataLoose } from '../content/fields';
import { parseId } from './helpers';

/** Admin-API für Datensätze (News, Produkte …) – Aufbau kommt aus Inhaltstypen mit `kind = 'record'`. */
export async function recordRoutes(app: FastifyInstance, ctx: AppContext) {
  const uid = (req: Parameters<typeof authOf>[0]) => authOf(req).user.id;

  const recordType = (key: string) => {
    const type = ctx.contentTypes.get(key);
    if (!type || type.kind !== 'record') throw notFound(`Datensatz-Typ „${key}“ gibt es nicht.`);
    return type;
  };

  /** Datensatz-Typen mit Anzahl – für die Seitenleiste (ohne die, die eine Extension in ihrem eigenen Bereich zeigt) */
  app.get('/api/admin/record-types', { preHandler: guard('pages.view') }, async () => {
    const counts = ctx.records.counts();
    return ctx.contentTypes
      .list()
      .filter((t) => t.kind === 'record' && t.menu !== false)
      .map((t) => ({ key: t.key, name: t.name, icon: t.icon, description: t.description, count: counts.get(t.key) ?? 0 }));
  });

  app.get('/api/admin/records', { preHandler: guard('pages.view') }, async (req) => {
    const q = z.object({ type: z.string().max(60), search: z.string().max(200).optional() }).parse(req.query);
    recordType(q.type);
    return ctx.records.list(q.type, { search: q.search }).map(({ data: _data, ...rest }) => rest);
  });

  app.get('/api/admin/records/:id', { preHandler: guard('pages.view') }, async (req) => ctx.records.require(parseId(req)));

  app.post('/api/admin/records', { preHandler: guard('records.edit') }, async (req) => {
    const input = z.object({ type: z.string().max(60), data: z.unknown().optional() }).parse(req.body);
    const type = recordType(input.type);
    // Neue Datensätze dürfen leer starten – Pflichtfelder greifen beim Speichern
    const checked = input.data === undefined ? emptyData(type.fields) : normalizeData(type.fields, input.data, ctx.values);
    // Extensions dürfen vor dem Speichern prüfen/ablehnen/verändern – Verändertes wird erneut geprüft
    const guarded = await ctx.extensions.runBefore('record:beforeSave', { type: type.key, data: checked, record: null, userId: uid(req) });
    const data = guarded.data === checked ? checked : input.data === undefined ? normalizeDataLoose(type.fields, guarded.data, ctx.values) : normalizeData(type.fields, guarded.data, ctx.values);
    const item = ctx.records.create(type.key, data, uid(req));
    ctx.audit(req, 'record.create', 'record', item.id, `${type.name} „${item.title}“ angelegt`);
    return item;
  });

  app.patch('/api/admin/records/:id', { preHandler: guard('records.edit') }, async (req) => {
    const id = parseId(req);
    const current = ctx.records.require(id);
    ctx.releases.assertChangeable('record', id, (p) => authOf(req).can(p));
    const type = recordType(current.type);
    const input = z.object({ data: z.unknown(), baseUpdatedAt: z.string().max(40).optional() }).parse(req.body);
    let data = normalizeData(type.fields, input.data, ctx.values);
    const guarded = await ctx.extensions.runBefore('record:beforeSave', { type: type.key, data, record: current, userId: uid(req) });
    if (guarded.data !== data) data = normalizeData(type.fields, guarded.data, ctx.values);
    const item = ctx.records.update(id, data, uid(req), input.baseUpdatedAt);
    ctx.audit(req, 'record.update', 'record', id, `${type.name} „${item.title}“ bearbeitet`);
    return item;
  });

  app.post('/api/admin/records/:id/publish', { preHandler: guard('records.publish') }, async (req) => {
    const id = parseId(req);
    const current = ctx.records.require(id);
    const type = recordType(current.type);
    // Nur vollständige Datensätze veröffentlichen (Pflichtfelder)
    const item = ctx.records.publish(id, uid(req), normalizeData(type.fields, current.data, ctx.values));
    ctx.audit(req, 'record.publish', 'record', id, `${type.name} „${item.title}“ veröffentlicht`);
    return item;
  });

  app.post('/api/admin/records/:id/unpublish', { preHandler: guard('records.publish') }, async (req) => {
    // Extensions können das Zurückziehen ablehnen (z. B. solange Seiten den Datensatz verwenden)
    await ctx.extensions.runBefore('record:beforeUnpublish', { record: ctx.records.require(parseId(req)), userId: uid(req) });
    const item = ctx.records.unpublish(parseId(req));
    ctx.audit(req, 'record.unpublish', 'record', item.id, `„${item.title}“ zurückgezogen`);
    return item;
  });

  app.post('/api/admin/records/:id/discard', { preHandler: guard('records.edit') }, async (req) => {
    ctx.releases.assertChangeable('record', parseId(req), (p) => authOf(req).can(p));
    const item = ctx.records.discard(parseId(req), uid(req));
    ctx.audit(req, 'record.discard', 'record', item.id, `Änderungen an „${item.title}“ verworfen`);
    return item;
  });

  // Versionen: jede Veröffentlichung, dazu Sicherungen des Arbeitsstands vor dem Verwerfen/Wiederherstellen
  const versionParams = z.object({ id: z.coerce.number().int().positive(), versionId: z.coerce.number().int().positive() });

  app.get('/api/admin/records/:id/versions', { preHandler: guard('pages.view') }, async (req) => ({ versions: ctx.records.versions(parseId(req)) }));

  app.get('/api/admin/records/:id/versions/:versionId', { preHandler: guard('pages.view') }, async (req) => {
    const { id, versionId } = versionParams.parse(req.params);
    return { data: ctx.records.versionData(id, versionId) };
  });

  app.post('/api/admin/records/:id/versions/:versionId/restore', { preHandler: guard('records.edit') }, async (req) => {
    const { id, versionId } = versionParams.parse(req.params);
    ctx.releases.assertChangeable('record', id, (p) => authOf(req).can(p));
    const type = recordType(ctx.records.require(id).type);
    // Der alte Stand wird an die heutigen Felder angepasst (Felder können seitdem dazugekommen oder weggefallen sein)
    const item = ctx.records.restoreVersion(id, normalizeDataLoose(type.fields, ctx.records.versionData(id, versionId), ctx.values), uid(req));
    ctx.audit(req, 'record.restore', 'record', id, `Frühere Version von „${item.title}“ wiederhergestellt`);
    return item;
  });

  app.delete('/api/admin/records/:id', { preHandler: guard('records.edit') }, async (req) => {
    const id = parseId(req);
    const current = ctx.records.require(id);
    // Löschen nimmt einen veröffentlichten Datensatz sofort offline – wie „Zurückziehen“ nur mit dem Recht zum Veröffentlichen
    if (current.status === 'published' && !authOf(req).can('records.publish')) throw forbidden('Einen veröffentlichten Datensatz löscht nur, wer Datensätze veröffentlichen darf. Du kannst ihn bearbeiten.');
    ctx.releases.assertChangeable('record', id, (p) => authOf(req).can(p));
    // Extensions können das Löschen ablehnen (z. B. solange Seiten den Datensatz verwenden)
    await ctx.extensions.runBefore('record:beforeDelete', { record: current, userId: uid(req) });
    const { item } = ctx.trash.deleteRecord(id, authOf(req).user.id, ctx.contentTypes.get(current.type)?.name);
    ctx.audit(req, 'record.delete', 'record', item.id, `„${item.title}“ in den Papierkorb gelegt`);
    return { ok: true };
  });
}
