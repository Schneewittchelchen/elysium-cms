import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { forbidden } from '../lib/errors';
import { TRASH_KEEP_DAYS, type TrashEntry } from '../content/trash';
import { parseId } from './helpers';

/**
 * Papierkorb: gelöschte Seiten und Datensätze ansehen, wiederherstellen oder endgültig löschen.
 * Es gelten dieselben Rechte wie beim Anlegen bzw. Löschen – und die Seitenbereiche der Rolle.
 */
export async function trashRoutes(app: FastifyInstance, ctx: AppContext) {
  /** Darf der Benutzer diesen Eintrag sehen? Seiten nur, wenn ihr früherer Platz in seinem Bereich liegt. */
  const visible = (req: FastifyRequest, entry: TrashEntry): boolean => {
    const auth = authOf(req);
    if (entry.kind === 'record') return true;
    const mounts = auth.user.pageMounts;
    if (mounts === null) return true;
    return entry.parentId !== null && ctx.pages.exists(entry.parentId) && ctx.pages.isWithin(entry.parentId, mounts);
  };
  const find = (req: FastifyRequest): TrashEntry => {
    const entry = ctx.trash.get(parseId(req));
    if (!visible(req, entry)) throw forbidden('Dieser Eintrag liegt außerhalb deines Bereichs.');
    return entry;
  };
  const canRestore = (req: FastifyRequest, entry: TrashEntry) => authOf(req).can(entry.kind === 'page' ? 'pages.create' : 'records.edit');
  // Ein veröffentlichter Datensatz endgültig weg: wie beim Löschen nur mit dem Recht, Datensätze zu veröffentlichen
  const canPurge = (req: FastifyRequest, entry: TrashEntry) =>
    entry.kind === 'page' ? authOf(req).can('pages.delete') : authOf(req).can('records.edit') && (!entry.published || authOf(req).can('records.publish'));

  app.get('/api/admin/trash', { preHandler: guard('pages.view') }, async (req) => ({
    keepDays: TRASH_KEEP_DAYS,
    entries: ctx.trash
      .list()
      .filter((e) => visible(req, e))
      .map((e) => ({ ...e, canRestore: canRestore(req, e), canPurge: canPurge(req, e) })),
  }));

  app.post('/api/admin/trash/:id/restore', { preHandler: guard('pages.view') }, async (req) => {
    const auth = authOf(req);
    const entry = find(req);
    if (!canRestore(req, entry)) throw forbidden('Du darfst das nicht wiederherstellen.');
    // Veröffentlichtes wird nur wieder öffentlich, wenn der Benutzer selbst veröffentlichen darf – sonst kommt es als Entwurf zurück
    const publish = auth.can(entry.kind === 'page' ? 'pages.publish' : 'records.publish');
    const result = ctx.trash.restore(entry.id, { publish, mounts: auth.user.pageMounts });
    const asDraft = entry.published && (!publish || result.moved);
    ctx.audit(req, `${entry.kind}.restore`, entry.kind, result.id, `„${entry.title}“ aus dem Papierkorb wiederhergestellt${asDraft ? ' (als Entwurf)' : ''}`);
    if (entry.kind === 'page') {
      const page = ctx.pages.get(result.id);
      if (page) void ctx.extensions.emit('page:afterCreate', { page, userId: auth.user.id });
    }
    return { ...result, asDraft, path: entry.kind === 'page' ? ctx.pages.pathOf(result.id) : null };
  });

  app.delete('/api/admin/trash/:id', { preHandler: guard('pages.view') }, async (req) => {
    const entry = find(req);
    if (!canPurge(req, entry)) throw forbidden('Du darfst das nicht endgültig löschen.');
    ctx.trash.purge(entry.id);
    ctx.audit(req, 'trash.purge', entry.kind, null, `„${entry.title}“ endgültig gelöscht`);
    return { ok: true };
  });

  /** Papierkorb leeren – entfernt, was der Benutzer endgültig löschen darf */
  app.delete('/api/admin/trash', { preHandler: guard('pages.view') }, async (req) => {
    const entries = ctx.trash.list().filter((e) => visible(req, e) && canPurge(req, e));
    for (const e of entries) ctx.trash.purge(e.id);
    if (entries.length) ctx.audit(req, 'trash.empty', 'trash', null, `Papierkorb geleert (${entries.length} Einträge)`);
    return { deleted: entries.length };
  });
}
