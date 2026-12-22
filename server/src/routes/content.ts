import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { blockLocks } from './library';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { forbidden, badRequest, conflict } from '../lib/errors';
import { SLUG_PATTERN, isSafeUrl } from '../lib/text';
import { emptyData, placeholderData, normalizeData, normalizeDataLoose, type FieldDef } from '../content/fields';
import type { FastifyRequest } from 'fastify';
import { contentTypeInputSchema, contentTypeKeySchema } from '../content/content-types';
import { generateComponent } from '../content/typegen';
import { FRONTEND_FRAMEWORKS } from '../core/settings';
import { parseId } from './helpers';

const slugSchema = z.string().trim().max(80).regex(SLUG_PATTERN, 'Nur Kleinbuchstaben, Ziffern und Bindestriche');
const kindSchema = z.enum(['page', 'folder', 'link']);

const metaSchema = z.object({
  seoTitle: z.string().trim().max(200).optional(),
  seoDescription: z.string().trim().max(500).optional(),
  noIndex: z.boolean().optional(),
  ogImage: z.number().int().positive().nullable().optional(),
  navTitle: z.string().trim().max(200).optional(),
  linkUrl: z
    .string()
    .trim()
    .max(2000)
    .refine((v) => v === '' || isSafeUrl(v), 'URL muss mit http(s)://, mailto:, tel: oder / beginnen')
    .optional(),
  linkNewTab: z.boolean().optional(),
});

const isoOrNull = z
  .union([z.null(), z.iso.datetime({ offset: true, error: 'Ungültiger Zeitpunkt' })])
  .optional();

export const elementSettingsSchema = z
  .object({
    visibleFrom: isoOrNull,
    visibleUntil: isoOrNull,
    environments: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    languages: z.array(z.string().trim().min(1).max(10)).max(60).optional(),
    anchor: z
      .string()
      .trim()
      .max(60)
      .regex(/^([a-z][a-z0-9-]*)?$/, 'Nur Kleinbuchstaben, Ziffern und Bindestriche, Buchstabe am Anfang')
      .optional(),
    /** Globaler Block, auf den das Element zeigt. Beim Speichern: weglassen = behalten, `null` = vom Block lösen. */
    blockId: z.number().int().positive().nullable().optional(),
  })
  .refine((s) => !s.visibleFrom || !s.visibleUntil || Date.parse(s.visibleFrom) < Date.parse(s.visibleUntil), {
    message: '„Sichtbar bis“ muss nach „Sichtbar ab“ liegen',
    path: ['visibleUntil'],
  });

/** Gleiche Seiten-Angaben? Leere Werte (nicht gesetzt, null, '', false) zählen als gleich. */
function sameMeta(a: object, b: object): boolean {
  const norm = (v: unknown) => (v === undefined || v === null || v === '' || v === false ? '' : JSON.stringify(v));
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => norm(x[k]) === norm(y[k]));
}

export async function contentRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pages, elements, contentTypes } = ctx;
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
    ctx.redirects.recordChanges(before, ctx.delivery.pathIndex(), ctx.delivery.pathIndex({ onlyPublic: true }));
    return result;
  };

  const languages = () => ctx.settings.site().languages.map((l) => l.code);
  const langParam = (req: FastifyRequest) => {
    const { lang } = z.object({ lang: z.string() }).parse(req.params);
    if (!languages().includes(lang)) throw badRequest(`Sprache „${lang}“ ist nicht eingerichtet.`);
    if (lang === ctx.settings.defaultLanguage()) throw badRequest('Die Standardsprache wird direkt an der Seite gepflegt.');
    return lang;
  };

  // ---------------------------------------------------------------- Seiten

  app.get('/api/admin/pages', { preHandler: guard('pages.view') }, async (req) => {
    const mounts = authOf(req).user.pageMounts;
    const all = pages.all().filter((p) => pages.isWithin(p.id, mounts));
    const trLangs = new Map<number, string[]>();
    for (const r of ctx.db.prepare('SELECT page_id, lang, status FROM page_translations').all() as { page_id: number; lang: string; status: string }[]) {
      trLangs.set(r.page_id, [...(trLangs.get(r.page_id) ?? []), `${r.lang}:${r.status}`]);
    }
    const paths = pages.paths();
    const counts = new Map(
      (ctx.db.prepare('SELECT page_id, COUNT(*) AS c FROM content_elements GROUP BY page_id').all() as { page_id: number; c: number }[]).map(
        (r) => [r.page_id, r.c],
      ),
    );
    return all.map((p) => ({
      ...p,
      path: paths.get(p.id),
      elementCount: counts.get(p.id) ?? 0,
      translations: (trLangs.get(p.id) ?? []).map((x) => ({ lang: x.split(':')[0], status: x.split(':')[1] })),
    }));
  });

  app.get('/api/admin/pages/:id', { preHandler: guard('pages.view') }, async (req) => {
    const page = assertPage(req, parseId(req));
    const list = elements.forPage(page.id);
    const elLangs = ctx.translations.elementLanguages(list.map((e) => e.id));
    const outdated = ctx.translations.outdatedElements(page.id);
    return {
      ...page,
      path: pages.pathOf(page.id),
      // `outdated`: bei wie vielen Elementen das Original nach dem Übersetzen geändert wurde
      translations: ctx.translations.forPage(page.id).map((t) => ({ ...t, outdated: outdated.get(t.lang)?.length ?? 0 })),
      elements: list.map((e) => ({ ...e, translatedLanguages: elLangs.get(e.id) ?? [] })),
    };
  });

  // Übersetzung einer Seite inkl. übersetzter Element-Inhalte
  app.get('/api/admin/pages/:id/translations/:lang', { preHandler: guard('pages.view') }, async (req) => {
    const page = assertPage(req, parseId(req));
    const lang = langParam(req);
    const list = elements.forPage(page.id);
    const data = ctx.translations.elementsFor(lang, list.map((e) => e.id));
    return {
      translation: ctx.translations.page(page.id, lang),
      path: ctx.delivery.pathIndex().get(lang)?.get(page.id) ?? null,
      elements: Object.fromEntries(data),
      // Elemente, deren Original seit dem Übersetzen geändert wurde
      outdated: ctx.translations.outdatedElements(page.id).get(lang) ?? [],
    };
  });

  app.put('/api/admin/pages/:id/translations/:lang', { preHandler: guard('pages.edit') }, async (req) => {
    const auth = authOf(req);
    const page = assertEditable(req, parseId(req));
    const lang = langParam(req);
    const parsed = z
      .object({
        title: z.string().trim().min(1, 'Titel fehlt').max(200),
        slug: slugSchema,
        meta: metaSchema.optional(),
        status: z.enum(['draft', 'published']).optional(),
      })
      .parse(req.body);
    const existing = ctx.translations.page(page.id, lang);
    // Fehlen Status oder SEO-Angaben, bleibt es beim bisherigen Stand – sonst ginge eine veröffentlichte Übersetzung
    // beim Korrigieren eines Titels still offline (z. B. über MCP, wo beides freiwillig ist).
    const input = { ...parsed, meta: parsed.meta ?? existing?.meta ?? {}, status: parsed.status ?? existing?.status ?? 'draft' };
    if (input.status !== (existing?.status ?? 'draft') && !auth.can('pages.publish')) {
      throw forbidden('Du darfst Übersetzungen nicht veröffentlichen.');
    }
    // Wie bei der Seite selbst: Eine veröffentlichte Übersetzung (Titel, Adresse, SEO, Linkziel) ändert nur, wer veröffentlichen darf
    if (existing?.status === 'published' && !auth.can('pages.publish')) {
      if (input.title !== existing.title || input.slug !== existing.slug || !sameMeta(input.meta, existing.meta)) {
        throw forbidden('Eine veröffentlichte Übersetzung ändert nur, wer veröffentlichen darf.');
      }
    }
    const t = withRedirects(() => ctx.translations.upsertPage(page.id, lang, input, auth.user.id));
    ctx.audit(req, 'page.translate', 'page', page.id, `Übersetzung „${lang}“ von „${page.title}“ gespeichert`);
    return t;
  });

  app.delete('/api/admin/pages/:id/translations/:lang', { preHandler: guard('pages.edit', 'pages.publish') }, async (req) => {
    const page = assertPage(req, parseId(req));
    const lang = langParam(req);
    ctx.translations.deletePage(page.id, lang);
    for (const el of elements.forPage(page.id)) ctx.translations.deleteElement(el.id, lang);
    ctx.audit(req, 'page.translate', 'page', page.id, `Übersetzung „${lang}“ von „${page.title}“ entfernt`);
    return { ok: true };
  });

  app.put('/api/admin/elements/:id/translations/:lang', { preHandler: guard('pages.edit') }, async (req) => {
    const el = elements.require(parseId(req));
    assertEditable(req, el.pageId);
    const lang = langParam(req);
    if (el.settings.blockId && ctx.library.block(el.settings.blockId)) throw badRequest('Dieses Element ist ein globaler Block – übersetzt wird er am Block (Vorlagen → Globale Blöcke).');
    const { data } = z.object({ data: z.unknown() }).parse(req.body);
    const normalized = normalizeData(fieldsOf(el.type), ctx.extensions.elementInput(el.type, data), ctx.values);
    ctx.translations.upsertElement(el.id, lang, normalized, uid(req));
    return { data: normalized };
  });

  app.delete('/api/admin/elements/:id/translations/:lang', { preHandler: guard('pages.edit') }, async (req) => {
    const el = elements.require(parseId(req));
    assertEditable(req, el.pageId);
    ctx.translations.deleteElement(el.id, langParam(req));
    return { ok: true };
  });

  // Live-Vorschau: rendert die Seite wie die Delivery-API – inklusive ungespeicherter Änderungen
  app.post('/api/admin/pages/:id/preview', { preHandler: guard('pages.view'), bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const page = assertPage(req, parseId(req));
    const input = z
      .object({
        lang: z.string().max(10).optional(),
        env: z.string().max(40).optional(),
        drafts: z
          .array(z.object({ id: z.number().int(), data: z.unknown().optional(), settings: z.record(z.string(), z.unknown()).optional(), hidden: z.boolean().optional() }))
          .max(500)
          .default([]),
      })
      .parse(req.body);
    const drafts = new Map(
      input.drafts.flatMap((d) => {
        const el = elements.get(d.id);
        if (!el || el.pageId !== page.id) return [];
        const type = contentTypes.get(el.type);
        // Einstellungen wie beim Speichern prüfen – Ungültiges ignorieren, statt die Vorschau abstürzen zu lassen
        const settings = d.settings === undefined ? undefined : elementSettingsSchema.safeParse(d.settings);
        return [[d.id, { data: d.data !== undefined && type ? normalizeDataLoose(type.fields, d.data, ctx.values) : undefined, hidden: d.hidden, settings: settings?.success ? (settings.data as never) : undefined }]] as const;
      }),
    );
    return ctx.delivery.render(page, {
      preview: true,
      lang: input.lang,
      env: input.env,
      mounts: authOf(req).user.pageMounts,
      drafts,
      baseUrl: ctx.config.publicUrl ?? `${req.protocol}://${req.host}`,
    });
  });

  app.post('/api/admin/pages', { preHandler: guard('pages.create') }, async (req) => {
    const input = z
      .object({
        parentId: z.number().int().positive().nullable().default(null),
        title: z.string().trim().min(1, 'Titel fehlt').max(200),
        slug: slugSchema.optional(),
        kind: kindSchema.default('page'),
        index: z.number().int().min(0).optional(),
      })
      .parse(req.body);
    assertParent(req, input.parentId);
    const page = pages.create(input, uid(req));
    ctx.audit(req, 'page.create', 'page', page.id, `Seite „${page.title}“ angelegt`);
    void ctx.extensions.emit('page:afterCreate', { page, userId: uid(req) });
    return { ...page, path: pages.pathOf(page.id) };
  });

  app.patch('/api/admin/pages/:id', { preHandler: guard('pages.edit') }, async (req) => {
    const auth = authOf(req);
    const id = parseId(req);
    const input = z
      .object({
        title: z.string().trim().min(1, 'Titel fehlt').max(200).optional(),
        slug: slugSchema.optional(),
        kind: kindSchema.optional(),
        status: z.enum(['draft', 'published']).optional(),
        hiddenInNav: z.boolean().optional(),
        isHome: z.boolean().optional(),
        meta: metaSchema.optional(),
        publishAt: z.union([z.null(), z.iso.datetime({ offset: true })]).optional(),
        unpublishAt: z.union([z.null(), z.iso.datetime({ offset: true })]).optional(),
        environments: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
      })
      .refine((v) => !v.publishAt || !v.unpublishAt || Date.parse(v.publishAt) < Date.parse(v.unpublishAt), {
        message: '„Offline ab“ muss nach „Online ab“ liegen',
        path: ['unpublishAt'],
      })
      .parse(req.body);

    const before = assertEditable(req, id);
    const scheduleChange =
      (input.publishAt !== undefined && input.publishAt !== before.publishAt) ||
      (input.unpublishAt !== undefined && input.unpublishAt !== before.unpublishAt);
    if (scheduleChange && !auth.can('pages.publish')) throw forbidden('Den Zeitplan ändern darf nur, wer veröffentlichen darf.');
    const statusChange = input.status !== undefined && input.status !== before.status;
    if (statusChange && !auth.can('pages.publish')) throw forbidden('Du darfst Seiten nicht veröffentlichen.');
    // Ordner sind immer „sichtbar“ – eine Umwandlung kann versteckte Unterseiten live schalten.
    const kindChangesVisibility = input.kind !== undefined && input.kind !== before.kind && (input.kind === 'folder' || before.kind === 'folder');
    if (kindChangesVisibility && !auth.can('pages.publish')) {
      throw forbidden('Seiten in Ordner umwandeln (oder zurück) darf nur, wer veröffentlichen darf.');
    }
    // Eine veröffentlichte Seite in einen Link (oder zurück) umzuwandeln ändert sofort, was Besucher bekommen –
    // ebenso das Ziel eines veröffentlichten Links. Beides ist eine Veröffentlichung.
    const kindChange = input.kind !== undefined && input.kind !== before.kind;
    if (kindChange && before.status === 'published' && !auth.can('pages.publish')) {
      throw forbidden('Eine veröffentlichte Seite umwandeln (Seite ↔ Link) darf nur, wer veröffentlichen darf.');
    }
    const linkTargetChange =
      input.meta !== undefined &&
      ((input.meta.linkUrl ?? '') !== (before.meta.linkUrl ?? '') || (input.meta.linkNewTab ?? false) !== (before.meta.linkNewTab ?? false));
    if (linkTargetChange && before.status === 'published' && (input.kind ?? before.kind) === 'link' && !auth.can('pages.publish')) {
      throw forbidden('Das Ziel eines veröffentlichten Links ändert nur, wer veröffentlichen darf.');
    }
    // Titel, Adresse, SEO-Angaben und „in der Navigation zeigen“ gelten sofort (sie haben keinen Entwurf) – bei einer
    // veröffentlichten Seite ist jede Änderung daran also eine Veröffentlichung.
    if (before.status === 'published' && !auth.can('pages.publish')) {
      const changed =
        (input.title !== undefined && input.title !== before.title) ||
        (input.slug !== undefined && input.slug !== before.slug) ||
        (input.hiddenInNav !== undefined && input.hiddenInNav !== before.hiddenInNav) ||
        (input.meta !== undefined && !sameMeta(input.meta, before.meta));
      if (changed) throw forbidden('Titel, Adresse und SEO-Angaben einer veröffentlichten Seite ändert nur, wer veröffentlichen darf.');
    }
    // Ordner sind nie „veröffentlicht“, ihre Adresse steckt aber in den Adressen aller Seiten darunter – ebenso die eines
    // Entwurfs mit veröffentlichten Unterseiten. Sie zu ändern verschiebt öffentliche Adressen (wie beim Verschieben).
    if (input.slug !== undefined && input.slug !== before.slug && before.status !== 'published' && !auth.can('pages.publish')) {
      const subtree = pages.subtreeIds(id).map((x) => pages.get(x)!);
      if (subtree.some((p) => p.status === 'published' || p.kind === 'folder')) {
        throw forbidden('Die Adresse eines Ordners oder einer Seite mit veröffentlichten Unterseiten ändert nur, wer veröffentlichen darf.');
      }
    }
    if (input.isHome !== undefined && input.isHome !== before.isHome && !auth.can('pages.publish')) {
      throw forbidden('Nur Personen mit Veröffentlichungsrecht können die Startseite festlegen.');
    }
    // Die Startseite zu wechseln nimmt sie einer anderen Seite weg und verschiebt Adressen der ganzen Website –
    // das darf nur, wer nicht auf Seitenbereiche beschränkt ist.
    if (input.isHome !== undefined && input.isHome !== before.isHome && auth.user.pageMounts !== null) {
      throw forbidden('Die Startseite legt nur fest, wer auf alle Seiten zugreifen darf.');
    }
    if (input.meta?.ogImage && !ctx.media.exists(input.meta.ogImage)) throw badRequest('Das Social-Media-Bild existiert nicht.');
    // Umgebungen (z. B. „nur Staging“) bestimmen, wo die Seite öffentlich ist → wie der Zeitplan nur mit Veröffentlichungsrecht
    if (input.environments !== undefined) {
      const frontends = ctx.settings.site().frontends;
      const unknown = input.environments.filter((e) => !frontends.some((f) => f.name.toLowerCase() === e.toLowerCase()));
      if (unknown.length) throw badRequest(`Unbekannte Umgebung: ${unknown.join(', ')}. Lege sie unter Einstellungen → Frontends an.`);
      // Schreibweise der Einstellungen übernehmen, Dopplungen entfernen
      input.environments = [...new Set(input.environments.map((e) => frontends.find((f) => f.name.toLowerCase() === e.toLowerCase())!.name))];
      const changed = [...input.environments].sort().join('|') !== [...before.environments].sort().join('|');
      if (changed && !auth.can('pages.publish')) throw forbidden('In welchen Umgebungen eine Seite erscheint, ändert nur, wer veröffentlichen darf.');
    }

    const pathChange = (input.slug !== undefined && input.slug !== before.slug) || input.isHome !== undefined || input.kind !== undefined;
    if (statusChange && input.status === 'published') await ctx.extensions.runBefore('page:beforePublish', { page: before, userId: auth.user.id });
    // Änderung und Einfrieren gehören zusammen: Eine veröffentlichte Seite darf nie ohne Live-Version dastehen –
    // sonst wäre ihre Arbeitskopie (und jede weitere Bearbeitung) sofort öffentlich.
    const page = ctx.db.transaction(() => {
      const updated = pathChange ? withRedirects(() => pages.update(id, input, auth.user.id)) : pages.update(id, input, auth.user.id);
      const needsVersion = updated.status === 'published' && updated.kind === 'page' && (statusChange || updated.liveVersionId == null);
      if (needsVersion) ctx.versions.publish(id, auth.user.id);
      return needsVersion ? pages.get(id)! : updated;
    })();
    const path = pages.pathOf(id);
    ctx.audit(req, statusChange ? `page.${page.status === 'published' ? 'publish' : 'unpublish'}` : 'page.update', 'page', id, `Seite „${page.title}“ ${statusChange ? (page.status === 'published' ? 'veröffentlicht' : 'zurückgezogen') : 'bearbeitet'}`);
    void ctx.extensions.emit('page:afterUpdate', { page, userId: auth.user.id });
    if (statusChange) {
      void ctx.extensions.emit(page.status === 'published' ? 'page:afterPublish' : 'page:afterUnpublish', {
        page,
        path,
        userId: auth.user.id,
      });
    }
    return { ...pages.get(id)!, path };
  });

  // ---------------------------------------------------------------- Veröffentlichen & Versionen

  /** Inhalt veröffentlichen (bei Entwurfsseiten geht die Seite dabei online) */
  app.post('/api/admin/pages/:id/publish', { preHandler: guard('pages.publish') }, async (req) => {
    const auth = authOf(req);
    const id = parseId(req);
    const { note } = z.object({ note: z.string().trim().max(200).default('') }).parse(req.body ?? {});
    const before = assertPage(req, id);
    if (before.kind !== 'page') throw badRequest('Nur Seiten haben Inhalte zum Veröffentlichen.');
    await ctx.extensions.runBefore('page:beforePublish', { page: before, userId: auth.user.id });
    ctx.versions.publish(id, auth.user.id, note);
    const page = before.status === 'published' ? pages.get(id)! : pages.update(id, { status: 'published' }, auth.user.id);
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
      .filter((p) => !(p.publishAt && Date.parse(p.publishAt) > now));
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
        ctx.versions.publish(before.id, auth.user.id, 'Alle veröffentlicht');
        const page = before.status === 'published' ? pages.get(before.id)! : pages.update(before.id, { status: 'published' }, auth.user.id);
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

  app.post('/api/admin/pages/:id/move', { preHandler: guard('pages.edit') }, async (req) => {
    const id = parseId(req);
    const input = z
      .object({ parentId: z.number().int().positive().nullable(), index: z.number().int().min(0) })
      .parse(req.body);
    const current = assertEditable(req, id);
    // Auch beim reinen Umsortieren: Das Ziel muss im eigenen Bereich liegen (sonst ließe sich der Einstiegspunkt
    // zwischen fremden Seiten verschieben und deren Reihenfolge ändern). Ohne Seitenbereich ist das immer erlaubt.
    assertParent(req, input.parentId);
    if (!authOf(req).can('pages.publish')) {
      // Verschieben in einen anderen Zweig ändert Adressen, Umsortieren das Menü – beides ist sofort öffentlich.
      const subtree = pages.subtreeIds(id).map((x) => pages.get(x)!);
      if (subtree.some((p) => p.status === 'published' || p.kind === 'folder')) {
        throw forbidden(
          current.parentId === input.parentId
            ? 'Die Reihenfolge veröffentlichter Seiten ändert nur, wer veröffentlichen darf.'
            : 'Veröffentlichte Seiten in einen anderen Bereich verschieben darf nur, wer veröffentlichen darf.',
        );
      }
    }
    if (input.parentId !== null && pages.get(input.parentId)?.kind === 'link') {
      throw badRequest('Unter einen Link können keine Seiten gehängt werden.');
    }
    const page = withRedirects(() => pages.move(id, input.parentId, input.index, uid(req)));
    ctx.audit(req, 'page.move', 'page', id, `Seite „${page.title}“ verschoben`);
    void ctx.extensions.emit('page:afterMove', { page, userId: uid(req) });
    return { ...page, path: pages.pathOf(id) };
  });

  app.post('/api/admin/pages/:id/duplicate', { preHandler: guard('pages.create') }, async (req) => {
    const src = assertPage(req, parseId(req));
    assertParent(req, src.parentId);
    const page = pages.duplicate(src.id, uid(req));
    ctx.audit(req, 'page.duplicate', 'page', page.id, `Seite „${page.title}“ angelegt (Kopie)`);
    void ctx.extensions.emit('page:afterCreate', { page, userId: uid(req) });
    return { ...page, path: pages.pathOf(page.id) };
  });

  app.delete('/api/admin/pages/:id', { preHandler: guard('pages.delete') }, async (req) => {
    const target = assertPage(req, parseId(req));
    if (authOf(req).user.pageMounts?.includes(target.id)) throw forbidden('Den Einstiegspunkt deines Bereichs kannst du nicht löschen.');
    // Extensions können das Löschen ablehnen – für die Seite selbst und jede Unterseite, die mit gelöscht würde
    if (ctx.extensions.hasGuards('page:beforeDelete')) {
      for (const pid of pages.subtreeIds(target.id)) {
        const page = pages.get(pid);
        if (page) await ctx.extensions.runBefore('page:beforeDelete', { page, userId: uid(req) });
      }
    }
    const { removed } = ctx.trash.deletePage(target.id, uid(req));
    const [root] = removed;
    ctx.audit(req, 'page.delete', 'page', root.id, `Seite „${root.title}“ in den Papierkorb gelegt (${removed.length} Seite(n) insgesamt)`);
    for (const page of removed) void ctx.extensions.emit('page:afterDelete', { page, userId: uid(req) });
    return { deleted: removed.length };
  });

  // ---------------------------------------------------------------- Elemente

  const fieldsOf = (type: string): FieldDef[] => contentTypes.require(type).fields;

  app.post('/api/admin/pages/:id/elements', { preHandler: guard('pages.edit') }, async (req) => {
    const pageId = parseId(req);
    const page = assertEditable(req, pageId);
    if (page.kind !== 'page') throw badRequest('Nur Seiten können Inhalte haben (keine Ordner oder Links).');
    const input = z
      .object({
        type: z.string().max(60),
        data: z.unknown().optional(),
        index: z.number().int().min(0).optional(),
        /** Texte vorbelegen (visueller Editor): Das Element ist sofort zu sehen und lässt sich dort überschreiben */
        placeholders: z.boolean().optional(),
      })
      .parse(req.body);
    if (contentTypes.require(input.type).kind === 'record') throw badRequest(`„${input.type}“ ist ein Datensatz-Typ und kein Seitenelement.`);
    const fields = fieldsOf(input.type);
    // Neue Elemente dürfen leer starten – Pflichtfelder werden erst beim Speichern erzwungen.
    const checked =
      input.data !== undefined ? normalizeData(fields, ctx.extensions.elementInput(input.type, input.data), ctx.values) : input.placeholders ? normalizeDataLoose(fields, placeholderData(fields), ctx.values) : emptyData(fields);
    // Extensions dürfen vor dem Speichern prüfen/ablehnen/verändern – Verändertes wird erneut geprüft
    const guarded = await ctx.extensions.runBefore('element:beforeSave', { pageId, type: input.type, data: checked, element: null, userId: uid(req) });
    const data = guarded.data === checked ? checked : input.data === undefined ? normalizeDataLoose(fields, guarded.data, ctx.values) : normalizeData(fields, guarded.data, ctx.values);
    const element = elements.create(pageId, input.type, data, input.index, uid(req));
    void ctx.extensions.emit('element:afterSave', { element, userId: uid(req) });
    return element;
  });

  /** Elemente kopieren/einfügen bzw. duplizieren – Quelle darf eine andere Seite sein */
  app.post('/api/admin/pages/:id/elements/copy', { preHandler: guard('pages.edit') }, async (req) => {
    const pageId = parseId(req);
    const page = assertEditable(req, pageId);
    if (page.kind !== 'page') throw badRequest('Nur Seiten können Inhalte haben.');
    const input = z
      .object({ elementIds: z.array(z.number().int().positive()).min(1).max(100), index: z.number().int().min(0).optional() })
      .parse(req.body);
    for (const id of input.elementIds) {
      const src = elements.get(id);
      if (!src) throw badRequest('Ein kopiertes Element gibt es nicht mehr – vielleicht wurde es inzwischen gelöscht.');
      assertPage(req, src.pageId); // Quelle muss im eigenen Bereich liegen
      const type = contentTypes.get(src.type);
      if (!type || type.kind === 'record') throw badRequest(`Inhaltstyp „${src.type}“ ist nicht verfügbar.`);
    }
    const created = elements.copy([...new Set(input.elementIds)], pageId, input.index, uid(req));
    for (const element of created) void ctx.extensions.emit('element:afterSave', { element, userId: uid(req) });
    ctx.audit(req, 'element.copy', 'page', pageId, `${created.length} Element(e) auf „${page.title}“ eingefügt`);
    const langs = ctx.translations.elementLanguages(created.map((e) => e.id));
    return created.map((e) => ({ ...e, translatedLanguages: langs.get(e.id) ?? [] }));
  });

  app.patch('/api/admin/elements/:id', { preHandler: guard('pages.edit') }, async (req) => {
    const id = parseId(req);
    const current = elements.require(id);
    assertEditable(req, current.pageId);
    const input = z
      .object({
        data: z.unknown().optional(),
        hidden: z.boolean().optional(),
        settings: elementSettingsSchema.optional(),
        /** Stand, auf dem die Bearbeitung beruht – weicht er ab, hat inzwischen jemand anderes gespeichert */
        baseUpdatedAt: z.string().max(40).optional(),
      })
      .parse(req.body);
    if (input.baseUpdatedAt && input.baseUpdatedAt !== current.updatedAt) {
      const who = elements.lastEditor(id);
      const self = who.id === uid(req);
      throw conflict(
        self
          ? 'Du hast dieses Element inzwischen an anderer Stelle gespeichert (z. B. in einem anderen Tab). Lade die neue Fassung oder überschreibe sie bewusst.'
          : `Dieses Element wurde inzwischen${who.name ? ` von ${who.name}` : ''} geändert. Lade die neue Fassung oder überschreibe sie bewusst.`,
        { element: current, editor: self ? null : who.name, self },
      );
    }
    // Globaler Block: Die Verknüpfung entsteht nur beim Einfügen des Blocks; hier lässt sie sich behalten oder lösen
    const linkedTo = current.settings.blockId && ctx.library.block(current.settings.blockId) ? current.settings.blockId : null;
    if (input.settings) {
      const wanted = input.settings.blockId;
      if (wanted === undefined || wanted === linkedTo) {
        if (linkedTo) input.settings.blockId = linkedTo;
        else delete input.settings.blockId;
      } else if (wanted === null) delete input.settings.blockId;
      else throw badRequest('Ein vorhandenes Element lässt sich nicht nachträglich mit einem globalen Block verknüpfen – füge den Block stattdessen ein.');
    }
    // Solange es auf einen Block zeigt, wird sein Inhalt dort gepflegt – nicht hier
    const stillLinked = !!linkedTo && (input.settings ? !!input.settings.blockId : true);
    let data = input.data === undefined || stillLinked ? undefined : normalizeData(fieldsOf(current.type), ctx.extensions.elementInput(current.type, input.data), ctx.values);
    if (data !== undefined) {
      const guarded = await ctx.extensions.runBefore('element:beforeSave', { pageId: current.pageId, type: current.type, data, element: current, userId: uid(req) });
      if (guarded.data !== data) data = normalizeData(fieldsOf(current.type), guarded.data, ctx.values);
    }
    if (input.settings?.environments?.length) {
      const known = new Set(ctx.settings.site().frontends.map((f) => f.name.toLowerCase()));
      const unknown = input.settings.environments.filter((e) => !known.has(e.toLowerCase()));
      if (unknown.length) throw badRequest(`Unbekannte Umgebung: ${unknown.join(', ')}. Lege sie unter Einstellungen → Frontends an.`);
    }
    if (input.settings?.languages?.length) {
      const known = new Set(ctx.settings.site().languages.map((l) => l.code));
      const unknown = input.settings.languages.filter((code) => !known.has(code));
      if (unknown.length) throw badRequest(`Unbekannte Sprache: ${unknown.join(', ')}. Sprachen legst du unter Einstellungen an.`);
    }
    const element = elements.update(id, { data, hidden: input.hidden, settings: input.settings }, uid(req));
    void ctx.extensions.emit('element:afterSave', { element, userId: uid(req) });
    return element;
  });

  app.post('/api/admin/elements/:id/move', { preHandler: guard('pages.edit') }, async (req) => {
    const id = parseId(req);
    const current = elements.require(id);
    assertEditable(req, current.pageId);
    const input = z
      .object({ pageId: z.number().int().positive().optional(), index: z.number().int().min(0) })
      .parse(req.body);
    const targetPage = assertEditable(req, input.pageId ?? current.pageId);
    if (targetPage.kind !== 'page') throw badRequest('Nur Seiten können Inhalte haben (keine Ordner oder Links).');
    return elements.move(id, targetPage.id, input.index, uid(req));
  });

  app.delete('/api/admin/elements/:id', { preHandler: guard('pages.edit') }, async (req) => {
    assertEditable(req, elements.require(parseId(req)).pageId);
    const element = elements.delete(parseId(req), uid(req));
    void ctx.extensions.emit('element:afterDelete', { element, userId: uid(req) });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Inhaltstypen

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
