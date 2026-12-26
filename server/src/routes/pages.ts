import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { badRequest, conflict, forbidden } from '../lib/errors';
import type { PageMeta } from '../core/types';
import { SLUG_PATTERN, isSafeUrl } from '../lib/text';
import { normalizeData, normalizeDataLoose } from '../content/fields';
import { parseId } from './helpers';
import { pageAccess } from './page-access';
import { elementSettingsSchema } from '../content/element-settings';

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

/**
 * Gesendete Angaben über die gespeicherten legen: Was fehlt, bleibt – sonst nähme, wer nur die Beschreibung ändert, den
 * Titel einer anderen Person (oder das Social-Media-Bild) wieder weg. Leer geschickt heißt entfernen.
 */
const mergeMeta = (before: PageMeta, patch: PageMeta): PageMeta => ({ ...before, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) });
/** In einer Übersetzung heißt leer: Es gilt die Angabe der Standardsprache – ein leerer Wert würde sie verdecken */
const withoutBlanks = (meta: PageMeta): PageMeta => Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== '' && v !== null));

/** Gleiche Seiten-Angaben? Leere Werte (nicht gesetzt, null, '', false) zählen als gleich. */
function sameMeta(a: object, b: object): boolean {
  const norm = (v: unknown) => (v === undefined || v === null || v === '' || v === false ? '' : JSON.stringify(v));
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => norm(x[k]) === norm(y[k]));
}

/** Seiten: Liste, Übersetzungen, Vorschau, anlegen, ändern, verschieben, löschen */
export async function pageRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pages, elements, contentTypes } = ctx;
  const { uid, assertPage, assertEditable, assertParent, withRedirects, langParam } = pageAccess(ctx);
  const fieldsOf = (type: string) => ctx.contentTypes.require(type).fields;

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
        title: z.string().trim().min(1, 'Titel fehlt').max(200).optional(),
        slug: slugSchema.optional(),
        meta: metaSchema.optional(),
        status: z.enum(['draft', 'published']).optional(),
      })
      .parse(req.body);
    const existing = ctx.translations.page(page.id, lang);
    // Was fehlt, bleibt beim bisherigen Stand – sonst ginge eine veröffentlichte Übersetzung beim Korrigieren eines Titels
    // still offline (z. B. über MCP), und zwei Personen überschrieben sich gegenseitig.
    const input = {
      title: parsed.title ?? existing?.title ?? page.title,
      slug: parsed.slug ?? existing?.slug ?? page.slug,
      meta: withoutBlanks(mergeMeta(existing?.meta ?? {}, parsed.meta ?? {})),
      status: parsed.status ?? existing?.status ?? 'draft',
    };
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
    // Die übersetzte Adresse fällt weg – wer sie kennt, landet weiter auf der Seite
    withRedirects(() => ctx.translations.deletePage(page.id, lang));
    for (const el of elements.forPage(page.id)) ctx.translations.deleteElement(el.id, lang);
    ctx.audit(req, 'page.translate', 'page', page.id, `Übersetzung „${lang}“ von „${page.title}“ entfernt`);
    return { ok: true };
  });

  app.put('/api/admin/elements/:id/translations/:lang', { preHandler: guard('pages.edit') }, async (req) => {
    const el = elements.require(parseId(req));
    assertEditable(req, el.pageId);
    const lang = langParam(req);
    if (el.settings.blockId && ctx.library.block(el.settings.blockId)) throw badRequest('Dieses Element ist ein globaler Block – übersetzt wird er am Block (Vorlagen → Globale Blöcke).');
    // `base`: Fassung, auf der die Bearbeitung beruht (null = es gab noch keine) – weicht sie ab, hat inzwischen jemand gespeichert
    const { data, base } = z.object({ data: z.unknown(), base: z.record(z.string(), z.unknown()).nullable().optional() }).parse(req.body);
    const stored = ctx.translations.elementsFor(lang, [el.id]).get(el.id) ?? null;
    if (base !== undefined && stored && !isDeepStrictEqual(base, stored)) {
      const who = ctx.translations.elementEditor(el.id, lang);
      const self = who.id === uid(req);
      throw conflict(
        self
          ? 'Du hast diese Übersetzung inzwischen an anderer Stelle gespeichert (z. B. in einem anderen Tab). Lade die neue Fassung oder überschreibe sie bewusst.'
          : `Diese Übersetzung wurde inzwischen${who.name ? ` von ${who.name}` : ''} geändert. Lade die neue Fassung oder überschreibe sie bewusst.`,
        { translation: stored, editor: self ? null : who.name, self },
      );
    }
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
    if (input.meta) input.meta = mergeMeta(before.meta, input.meta);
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
    // Auch eine Unterseite kann zu einer geplanten Veröffentlichung gehören
    for (const pid of pages.subtreeIds(target.id)) ctx.releases.assertChangeable('page', pid, (p) => authOf(req).can(p));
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
}
