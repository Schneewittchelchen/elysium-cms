import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { blockLocks } from './library';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { badRequest } from '../lib/errors';
import type { FastifyRequest } from 'fastify';
import { parseId } from './helpers';
import { pageAccess } from './page-access';

/** Veröffentlichen, verwerfen und Versionen */
export async function publishingRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pages } = ctx;
  const { uid, assertPage, assertEditable } = pageAccess(ctx);

  /** Inhalt veröffentlichen (bei Entwurfsseiten geht die Seite dabei online) */
  app.post('/api/admin/pages/:id/publish', { preHandler: guard('pages.publish') }, async (req) => {
    const auth = authOf(req);
    const id = parseId(req);
    const { note } = z.object({ note: z.string().trim().max(200).default('') }).parse(req.body ?? {});
    const before = assertPage(req, id);
    if (before.kind !== 'page') throw badRequest('Nur Seiten haben Inhalte zum Veröffentlichen.');
    await ctx.extensions.runBefore('page:beforePublish', { page: before, userId: auth.user.id });
    const page = ctx.db.transaction(() => {
      ctx.versions.publish(id, auth.user.id, note);
      return before.status === 'published' ? pages.get(id)! : pages.update(id, { status: 'published' }, auth.user.id);
    })();
    const path = pages.pathOf(id);
    ctx.audit(req, 'page.publish', 'page', id, `Inhalt von „${page.title}“ veröffentlicht${note ? ` – ${note}` : ''}`);
    void ctx.extensions.emit('page:afterPublish', { page, path, userId: auth.user.id });
    return { ...page, path };
  });

  // ---------------------------------------------------------------- Alle veröffentlichen (Seitenbaum → „…“)
  //   GET  /api/admin/pages/publish-all  → was veröffentlicht würde
  //   POST /api/admin/pages/publish-all  → veröffentlichen ({ translations?: boolean })
  // Nur Seiten im eigenen Bereich mit offenen Änderungen. Geplante Seiten (online ab einem späteren Zeitpunkt) bleiben,
  // wie sie sind – ihr Termin gilt weiter.

  const openPages = (req: FastifyRequest) => {
    const mounts = authOf(req).user.pageMounts;
    const now = Date.now();
    return pages
      .all()
      .filter((p) => p.kind === 'page' && pages.isWithin(p.id, mounts))
      .filter((p) => p.status !== 'published' || p.contentChanged)
      .filter((p) => !(p.publishAt && Date.parse(p.publishAt) > now))
      // Gehört zu einer geplanten Veröffentlichung: geht erst zu deren Termin online
      .filter((p) => !ctx.releases.scheduledFor('page', p.id));
  };
  const draftTranslations = (req: FastifyRequest) => {
    const mounts = authOf(req).user.pageMounts;
    return pages
      .all()
      .filter((p) => p.kind === 'page' && pages.isWithin(p.id, mounts))
      .flatMap((p) => ctx.translations.forPage(p.id).filter((t) => t.status === 'draft').map((t) => ({ page: p, t })));
  };

  app.get('/api/admin/pages/publish-all', { preHandler: guard('pages.publish') }, async (req) => ({
    pages: openPages(req).map((p) => ({ id: p.id, title: p.title, path: pages.pathOf(p.id), status: p.status })),
    translations: draftTranslations(req).length,
  }));

  app.post('/api/admin/pages/publish-all', { preHandler: guard('pages.publish') }, async (req) => {
    const auth = authOf(req);
    const { translations } = z.object({ translations: z.boolean().default(false) }).parse(req.body ?? {});
    const done: number[] = [];
    const failed: { title: string; message: string }[] = [];
    for (const before of openPages(req)) {
      try {
        // Dieselben Regeln wie beim einzelnen Veröffentlichen – eine Extension darf eine Seite ablehnen
        await ctx.extensions.runBefore('page:beforePublish', { page: before, userId: auth.user.id });
        const page = ctx.db.transaction(() => {
          ctx.versions.publish(before.id, auth.user.id, 'Alle veröffentlicht');
          return before.status === 'published' ? pages.get(before.id)! : pages.update(before.id, { status: 'published' }, auth.user.id);
        })();
        void ctx.extensions.emit('page:afterPublish', { page, path: pages.pathOf(page.id), userId: auth.user.id });
        done.push(page.id);
      } catch (err) {
        failed.push({ title: before.title, message: err instanceof Error ? err.message.slice(0, 200) : 'Unbekannter Fehler' });
      }
    }
    let translated = 0;
    if (translations) {
      for (const { page, t } of draftTranslations(req)) {
        // Wie bei den Seiten: Ein Konflikt (z. B. belegter Pfad) hält die übrigen nicht auf, sondern steht in der Antwort
        try {
          ctx.translations.upsertPage(page.id, t.lang, { title: t.title, slug: t.slug, meta: t.meta, status: 'published' }, auth.user.id);
          translated++;
        } catch (err) {
          failed.push({ title: t.title, message: err instanceof Error ? err.message.slice(0, 200) : 'Unbekannter Fehler' });
        }
      }
    }
    ctx.audit(req, 'page.publish', 'page', null, `Alle veröffentlicht: ${done.length} Seiten${translated ? `, ${translated} Übersetzungen` : ''}`);
    return { published: done.length, translations: translated, failed };
  });

  /** Unveröffentlichte Änderungen verwerfen → zurück auf den Live-Stand (vorher Sicherung) */
  app.post('/api/admin/pages/:id/discard', { preHandler: guard('pages.edit') }, async (req) => {
    const id = parseId(req);
    const page = assertEditable(req, id);
    ctx.versions.discard(id, uid(req));
    ctx.library.resync(id);
    ctx.audit(req, 'page.discard', 'page', id, `Änderungen an „${page.title}“ verworfen`);
    // Wie beim Wiederherstellen einer Version: Die Live-Fassung kann Daten in altem Stand zurückbringen
    const discarded = pages.get(id)!;
    await ctx.extensions.emit('page:afterUpdate', { page: discarded, userId: uid(req) });
    return { ...discarded, path: pages.pathOf(id) };
  });

  app.get('/api/admin/pages/:id/versions', { preHandler: guard('pages.view') }, async (req) => {
    const page = assertPage(req, parseId(req));
    return ctx.versions.list(page.id);
  });

  /** Inhalt einer Version (zum Ansehen/Vergleichen) */
  app.get('/api/admin/versions/:id', { preHandler: guard('pages.view') }, async (req) => {
    const { pageId, snapshot } = ctx.versions.snapshot(parseId(req));
    assertPage(req, pageId);
    return { pageId, elements: snapshot.elements };
  });

  /** Version in die Arbeitskopie laden – live geht sie erst mit „Veröffentlichen“ */
  app.post('/api/admin/versions/:id/restore', { preHandler: guard('pages.edit') }, async (req) => {
    const versionId = parseId(req);
    const { pageId, snapshot } = ctx.versions.snapshot(versionId);
    const page = assertEditable(req, pageId);
    // Vorher prüfen: Danach stünde der Block auf der eigenen Seite. Verborgene Blöcke kommen nicht über eine alte Version
    // herein – ihr Element bleibt mit dem Inhalt der Version stehen
    const locks = blockLocks(ctx, authOf(req).user.pageMounts);
    const hidden = [...new Set(snapshot.elements.map((e) => e.settings?.blockId).filter((b): b is number => !!b))].filter((b) => locks.blockLocked(b));
    ctx.db.transaction(() => {
      ctx.versions.restore(versionId, uid(req));
      for (const b of hidden) ctx.library.unlink(pageId, b);
      ctx.library.resync(pageId);
    })();
    ctx.audit(req, 'page.restore', 'page', pageId, `Version von „${page.title}“ wiederhergestellt`);
    // Extensions erfahren davon wie von jeder Änderung – eine ältere Fassung kann Daten in altem Stand zurückbringen
    const restored = pages.get(pageId)!;
    await ctx.extensions.emit('page:afterUpdate', { page: restored, userId: uid(req) });
    return { ...restored, path: pages.pathOf(pageId) };
  });
}
