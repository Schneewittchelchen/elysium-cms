import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf } from '../auth/guard';
import { forbidden, badRequest } from '../lib/errors';
import type { FastifyRequest } from 'fastify';

/** Wer darf welche Seite ändern? Gemeinsam für alle Routen rund um Seiten und ihre Inhalte. */
export function pageAccess(ctx: AppContext) {
  const { pages } = ctx;
  const uid = (req: Parameters<typeof authOf>[0]) => authOf(req).user.id;

  /** Seitenrechte: Benutzer mit Mounts dürfen nur in ihren Teilbäumen arbeiten. */
  const assertPage = (req: FastifyRequest, pageId: number) => {
    const page = pages.require(pageId);
    if (!pages.isWithin(page.id, authOf(req).user.pageMounts)) throw forbidden('Diese Seite liegt außerhalb deines Bereichs.');
    return page;
  };
  /** Zum Ändern: dazu noch keine geplante Veröffentlichung, die das Recht zum Veröffentlichen verlangt */
  const assertEditable = (req: FastifyRequest, pageId: number) => {
    const page = assertPage(req, pageId);
    ctx.releases.assertChangeable('page', page.id, (p) => authOf(req).can(p));
    return page;
  };
  const assertParent = (req: FastifyRequest, parentId: number | null) => {
    const mounts = authOf(req).user.pageMounts;
    if (mounts === null) return;
    if (parentId === null || !pages.isWithin(parentId, mounts)) throw forbidden('Hier darfst du keine Seiten anlegen.');
  };

  /** Führt eine Änderung aus und legt für geänderte Pfade automatisch 301-Weiterleitungen an. */
  const withRedirects = <T>(fn: () => T): T => {
    // Vorher: nur, was Besucher kannten – ein Entwurf hinterlässt keine Weiterleitung von seiner alten Adresse
    const before = ctx.delivery.pathIndex({ onlyPublic: true });
    const result = fn();
    ctx.redirects.recordChanges(before, ctx.delivery.pathIndex({ publishedTranslations: true }), ctx.delivery.pathIndex({ onlyPublic: true }));
    return result;
  };

  const languages = () => ctx.settings.site().languages.map((l) => l.code);
  const langParam = (req: FastifyRequest) => {
    const { lang } = z.object({ lang: z.string() }).parse(req.params);
    if (!languages().includes(lang)) throw badRequest(`Sprache „${lang}“ ist nicht eingerichtet.`);
    if (lang === ctx.settings.defaultLanguage()) throw badRequest('Die Standardsprache wird direkt an der Seite gepflegt.');
    return lang;
  };

  return { uid, assertPage, assertEditable, assertParent, withRedirects, languages, langParam };
}
