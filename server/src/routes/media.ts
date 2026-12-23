import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { HttpError, badRequest, notFound } from '../lib/errors';
import { MAX_UPLOAD_BYTES, cleanMediaName } from '../content/media';
import { mediaUsage } from '../content/usage';
import { parseId } from './helpers';

/** Medien: Dateien und Ordner */
export async function mediaRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/admin/media', { preHandler: guard('media.view') }, async (req) => {
    const q = z
      .object({
        q: z.string().trim().max(100).optional(),
        kind: z.enum(['image', 'document', 'video']).optional(),
        // Ordner-ID oder „root“ für die oberste Ebene; ohne Angabe: alle Dateien
        folder: z.union([z.literal('root'), z.coerce.number().int().positive()]).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(60),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    return ctx.media.list({ ...q, folder: q.folder === 'root' ? null : q.folder });
  });

  // Ordner
  const folderName = z.string().trim().min(1, 'Bitte gib dem Ordner einen Namen.').max(60);
  const folderRef = z.number().int().positive().nullable();

  app.get('/api/admin/media/folders', { preHandler: guard('media.view') }, async () => ({ folders: ctx.media.folders() }));

  app.post('/api/admin/media/folders', { preHandler: guard('media.manage') }, async (req) => {
    const input = z.object({ name: folderName, parentId: folderRef.default(null) }).parse(req.body);
    const folder = ctx.media.createFolder(input.name, input.parentId);
    ctx.audit(req, 'media.folder.create', 'media', null, `Medienordner „${folder.path.join(' / ')}“ angelegt`);
    return folder;
  });

  app.patch('/api/admin/media/folders/:id', { preHandler: guard('media.manage') }, async (req) => {
    const input = z.object({ name: folderName.optional(), parentId: folderRef.optional() }).parse(req.body);
    const before = ctx.media.requireFolder(parseId(req));
    const folder = ctx.media.updateFolder(before.id, input);
    ctx.audit(req, 'media.folder.update', 'media', null, `Medienordner „${before.path.join(' / ')}“ ist jetzt „${folder.path.join(' / ')}“`);
    return folder;
  });

  app.delete('/api/admin/media/folders/:id', { preHandler: guard('media.manage') }, async (req) => {
    const { folder, moved } = ctx.media.deleteFolder(parseId(req));
    ctx.audit(req, 'media.folder.delete', 'media', null, `Medienordner „${folder.path.join(' / ')}“ aufgelöst`);
    return { ok: true, moved };
  });

  app.post('/api/admin/media/move', { preHandler: guard('media.manage') }, async (req) => {
    const input = z.object({ ids: z.array(z.number().int().positive()).min(1).max(500), folderId: folderRef }).parse(req.body);
    return { moved: ctx.media.move(input.ids, input.folderId) };
  });

  app.get('/api/admin/media/:id', { preHandler: guard('media.view') }, async (req) => {
    const media = ctx.media.get(parseId(req));
    if (!media) throw notFound('Datei nicht gefunden.');
    return media;
  });

  /** Wo ist die Datei eingesetzt? Seiten außerhalb des eigenen Bereichs werden nur gezählt, nicht genannt. */
  app.get('/api/admin/media/:id/usage', { preHandler: guard('media.view') }, async (req) => {
    const media = ctx.media.get(parseId(req));
    if (!media) throw notFound('Datei nicht gefunden.');
    const auth = authOf(req);
    const all = mediaUsage(ctx, media.id);
    const uses = all.filter((u) => {
      if (u.kind === 'page') return auth.can('pages.view') && ctx.pages.isWithin(u.id!, auth.user.pageMounts);
      if (u.kind === 'record') return auth.can('pages.view');
      return auth.can('settings.manage');
    });
    return { uses, hidden: all.length - uses.length };
  });

  app.post('/api/admin/media', { preHandler: guard('media.manage') }, async (req) => {
    if (!req.isMultipart()) throw badRequest('Bitte die Datei als Datei-Upload senden.');
    const file = await req.file({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
    if (!file) throw badRequest('Keine Datei übermittelt.');
    let buf: Buffer;
    try {
      buf = await file.toBuffer();
    } catch (err) {
      // Über der Grenze bricht das Einlesen ab (statt nur abzuschneiden) – mit der Grenze in der Meldung
      if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw new HttpError(413, 'TOO_LARGE', 'Die Datei ist zu groß (max. 25 MB).');
      throw err;
    }
    if (file.file.truncated) throw new HttpError(413, 'TOO_LARGE', 'Die Datei ist zu groß (max. 25 MB).');
    const { folder } = z.object({ folder: z.coerce.number().int().positive().optional() }).parse(req.query);
    const media = ctx.media.store(buf, file.filename, authOf(req).user.id, folder ?? null);
    ctx.audit(req, 'media.upload', 'media', media.id, `Datei „${media.originalName}“ hochgeladen`);
    void ctx.extensions.emit('media:afterUpload', { media, userId: authOf(req).user.id });
    return media;
  });

  app.patch('/api/admin/media/:id', { preHandler: guard('media.manage') }, async (req) => {
    const input = z
      .object({
        alt: z.string().trim().max(500).optional(),
        focusX: z.number().min(0).max(1).nullable().optional(),
        focusY: z.number().min(0).max(1).nullable().optional(),
        folderId: folderRef.optional(),
        originalName: z
          .string()
          .trim()
          .min(1)
          .max(200)
          // Zeichen für die Schreibrichtung entfernen (wie beim Hochladen), Steuerzeichen und Schrägstriche ersetzen
          .transform((v) => cleanMediaName(v.replace(/[\u0000-\u001f\\/]/g, '_')).trim())
          .refine((v) => v.length > 0, 'Name fehlt')
          .optional(),
      })
      .parse(req.body);
    return ctx.media.update(parseId(req), input);
  });

  app.delete('/api/admin/media/:id', { preHandler: guard('media.manage') }, async (req) => {
    const media = ctx.media.delete(parseId(req));
    ctx.audit(req, 'media.delete', 'media', media.id, `Datei „${media.originalName}“ gelöscht`);
    return { ok: true };
  });
}
