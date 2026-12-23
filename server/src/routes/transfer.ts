import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { HttpError, badRequest, forbidden } from '../lib/errors';
import { assertExportSize, exportContent, importContent } from '../content/transfer';

/** Export und Import der ganzen Website */
export async function transferRoutes(app: FastifyInstance, ctx: AppContext) {
  /**
   * Export und Import betreffen ALLE Inhalte (Seiten, Entwürfe, Datensätze, Inhaltstypen, Weiterleitungen, Dateien).
   * Wer nur einen Seitenbereich bearbeiten darf, käme damit an alles heran bzw. könnte alles ersetzen – deshalb gesperrt.
   */
  const assertWholeSite = (req: FastifyRequest) => {
    if (authOf(req).user.pageMounts !== null) throw forbidden('Export und Import umfassen alle Inhalte – dein Zugriff ist auf einen Seitenbereich beschränkt.');
  };
  const IMPORT_PERMISSIONS = [
    'settings.manage', 'pages.create', 'pages.edit', 'pages.publish', 'pages.delete',
    'records.edit', 'records.publish', 'contentTypes.manage', 'redirects.manage', 'media.manage',
  ];

  app.get('/api/admin/export', { preHandler: guard('settings.manage', 'pages.view') }, async (req, reply) => {
    assertWholeSite(req);
    const { files, check } = z.object({ files: z.enum(['0', '1']).default('0'), check: z.enum(['0', '1']).default('0') }).parse(req.query);
    // Vorab fragen, ob es klappt – das Backend lädt den Export per Seitenwechsel herunter und könnte einen Fehler sonst nicht zeigen
    if (check === '1') {
      if (files === '1') assertExportSize(ctx);
      return { ok: true };
    }
    const bundle = exportContent(ctx, { withFiles: files === '1' });
    ctx.audit(req, 'system.export', 'system', null, `Inhalte exportiert${files === '1' ? ' (mit Dateien)' : ''}`);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    reply.header('Content-Disposition', `attachment; filename="elysium-export-${stamp}.json"`);
    return bundle;
  });

  // Der Import schreibt alles, was er mitbringt – also braucht er auch alle dazugehörigen Rechte.
  // Kein erhöhtes bodyLimit: Die Datei kommt als Multipart-Upload (eigene Grenze unten), nie als JSON-Body.
  app.post('/api/admin/import', { preHandler: guard(...IMPORT_PERMISSIONS) }, async (req) => {
    assertWholeSite(req);
    if (!req.isMultipart()) throw badRequest('Bitte die Exportdatei als Datei-Upload senden.');
    const file = await req.file({ limits: { fileSize: 512 * 1024 * 1024, files: 1 } });
    if (!file) throw badRequest('Keine Datei übermittelt.');
    const fields = Object.fromEntries(
      Object.entries(file.fields).flatMap(([k, v]) => (v && 'value' in v && typeof v.value === 'string' ? [[k, v.value]] : [])),
    );
    const opts = z
      .object({ mode: z.enum(['replace', 'merge']).default('merge'), parentId: z.coerce.number().int().positive().optional() })
      .parse(fields);
    let raw: unknown;
    try {
      raw = JSON.parse((await file.toBuffer()).toString('utf8'));
    } catch (err) {
      if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw new HttpError(413, 'TOO_LARGE', 'Die Datei ist zu groß (max. 512 MB).');
      throw badRequest('Die Datei ist kein gültiges JSON.');
    }
    // „Ersetzen“ löscht alle Seiten, Weiterleitungen und Datensätze – ohne Papierkorb. Deshalb vorher eine Sicherung.
    if (opts.mode === 'replace') {
      try {
        await ctx.backups.create('auto');
      } catch (err) {
        req.log.error({ err }, 'Sicherung vor dem Import fehlgeschlagen');
        throw new HttpError(409, 'CONFLICT', 'Vor dem Ersetzen legt Elysium CMS eine Sicherung an – das hat nicht geklappt. Es wurde nichts geändert.');
      }
    }
    // Extensions dürfen ältere Daten in die heutige Form bringen (z. B. Formulare aus Version 1.x der Extension)
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) raw = await ctx.extensions.applyTransform('import:bundle', raw as Record<string, unknown>, { mode: opts.mode });
    const result = importContent(ctx, raw, { mode: opts.mode, parentId: opts.parentId ?? null, userId: authOf(req).user.id });
    ctx.audit(req, 'system.import', 'system', null, `Import (${opts.mode}): ${result.pages} Seiten, ${result.elements} Elemente, ${result.media} Dateien`);
    return result;
  });
}
