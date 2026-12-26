import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { badRequest, conflict, forbidden } from '../lib/errors';
import { emptyData, normalizeData, normalizeDataLoose } from '../content/fields';
import type { BlockRecord, TemplateInfo } from '../content/library';
import { loadAuthUser } from '../auth/session';
import { parseId } from './helpers';

const nameSchema = z.string().trim().min(1, 'Name fehlt').max(120);

/**
 * Welche globalen Blöcke sind für einen Benutzer mit diesem Seitenbereich verborgen? Für eine Anfrage gedacht: Die
 * Live-Versionen und den Papierkorb zu durchsuchen kostet auf großen Websites Zeit – beides geschieht höchstens einmal.
 */
export function blockLocks(ctx: AppContext, mounts: number[] | null) {
  const { pages, library } = ctx;
  let resolve: ReturnType<typeof ctx.delivery.pathResolver> | null = null;
  let trashed: ReturnType<typeof library.trashedUsage> | null = null;
  const isPublic = (pageId: number) => pages.get(pageId)?.status === 'published' && (resolve ??= ctx.delivery.pathResolver())(pageId) !== null;

  /**
   * Inhalt verborgen? Wenn der Block nur auf Seiten außerhalb des Bereichs steht (auch im Papierkorb) und dort noch nicht
   * öffentlich ist – sonst lägen Entwürfe aus fremden Bereichen offen. Nie benutzte Blöcke sieht jeder.
   */
  const lockedFor = (blockId: number, pageIds: number[], livePageIds: number[]) => {
    if (mounts === null) return false;
    if (pageIds.some((id) => pages.isWithin(id, mounts))) return false;
    // Steht er live auf einer öffentlichen Seite, ist sein Inhalt ohnehin für jeden zu sehen
    if (livePageIds.some(isPublic)) return false;
    if (pageIds.length > 0) return true;
    const gone = (trashed ??= library.trashedUsage()).get(blockId) ?? [];
    const own = gone.some((p) => p.ids.some((id) => mounts.includes(id)) || (p.parentId !== null && pages.isWithin(p.parentId, mounts)));
    return gone.length > 0 && !own;
  };
  const blockLocked = (blockId: number) => {
    if (mounts === null) return false;
    const live = library.liveUsage(blockId).get(blockId) ?? [];
    return lockedFor(blockId, [...new Set([...library.usage(blockId).map((u) => u.pageId), ...live])], live);
  };
  return { lockedFor, blockLocked };
}

/** Vorlagen (gespeicherte Elemente oder Seiten) und globale Blöcke (einmal gepflegt, auf vielen Seiten) */
export async function libraryRoutes(app: FastifyInstance, ctx: AppContext) {
  const { pages, elements, contentTypes, library } = ctx;
  const uid = (req: FastifyRequest) => authOf(req).user.id;

  const assertPage = (req: FastifyRequest, pageId: number) => {
    const page = pages.require(pageId);
    if (!pages.isWithin(page.id, authOf(req).user.pageMounts)) throw forbidden('Diese Seite liegt außerhalb deines Bereichs.');
    return page;
  };
  const contentPage = (req: FastifyRequest, pageId: number) => {
    const page = assertPage(req, pageId);
    // Gehört die Seite zu einer geplanten Veröffentlichung, fügt bis zum Termin nur ein, wer veröffentlichen darf
    ctx.releases.assertChangeable('page', page.id, (p) => authOf(req).can(p));
    if (page.kind !== 'page') throw badRequest('Nur Seiten können Inhalte haben (keine Ordner oder Links).');
    return page;
  };
  const otherLanguages = () => {
    const def = ctx.settings.defaultLanguage();
    return ctx.settings.site().languages.map((l) => l.code).filter((c) => c !== def);
  };
  const withLanguages = (list: ReturnType<typeof elements.forPage>) => {
    const langs = ctx.translations.elementLanguages(list.map((e) => e.id));
    return list.map((e) => ({ ...e, translatedLanguages: langs.get(e.id) ?? [] }));
  };

  // ---------------------------------------------------------------- Vorlagen

  /**
   * Vorlagen von Personen ohne Seitenbereich gelten als geteilt: Jeder sieht und verwendet sie (wie vor 0.6.1). Eine
   * Vorlage von jemandem mit Seitenbereich kann Entwürfe aus diesem Bereich enthalten – wer selbst auf Seitenbereiche
   * beschränkt ist, sieht sie nur, wenn ihre Seite in seinem Bereich liegt (oder er sie gespeichert hat).
   * Ob geteilt, wird beim Speichern festgehalten – eine spätere Rollenänderung macht eine Bereichsvorlage nie öffentlich.
   */
  const unrestrictedEditor = (user: { pageMounts: number[] | null; permissions: string[] } | null) =>
    !!user && user.pageMounts === null && user.permissions.some((p) => p === '*' || p.startsWith('pages.'));
  /** Nur für Vorlagen von vor 0.6.1 (ohne Vermerk): Hat die Person, die sie gespeichert hat, *heute* keinen Seitenbereich? */
  const legacyShared = (cache: Map<number, boolean>, creatorId: number | null) => {
    if (creatorId === null) return false;
    let shared = cache.get(creatorId);
    if (shared === undefined) cache.set(creatorId, (shared = unrestrictedEditor(loadAuthUser(ctx.db, creatorId))));
    return shared;
  };
  const templateVisible = (req: FastifyRequest, t: TemplateInfo, cache = new Map<number, boolean>()) => {
    const { user } = authOf(req);
    if (user.pageMounts === null || t.createdById === user.id) return true;
    if (t.shared ?? legacyShared(cache, t.createdById)) return true;
    return t.sourcePageId !== null && pages.exists(t.sourcePageId) && pages.isWithin(t.sourcePageId, user.pageMounts);
  };
  /** Umbenennen und löschen: wer die Vorlage gespeichert hat oder auf alle Seiten zugreift */
  const manageableTemplate = (req: FastifyRequest, id: number) => {
    const t = library.template(id);
    const { user } = authOf(req);
    if (user.pageMounts !== null && t.createdById !== user.id) {
      throw forbidden('Diese Vorlage hat jemand anderes gespeichert – umbenennen oder löschen kann sie nur diese Person oder wer auf alle Seiten zugreift.');
    }
    return t;
  };

  app.get('/api/admin/templates', { preHandler: guard('pages.view') }, async (req) => {
    const cache = new Map<number, boolean>();
    return library.templates().filter((t) => templateVisible(req, t, cache));
  });

  /** Elemente einer Seite als Vorlage ablegen – einzelne (`elementIds`) oder die ganze Seite */
  app.post('/api/admin/templates', { preHandler: guard('pages.edit') }, async (req) => {
    const input = z
      .object({ name: nameSchema, pageId: z.number().int().positive(), elementIds: z.array(z.number().int().positive()).min(1).max(100).optional() })
      .parse(req.body);
    const page = assertPage(req, input.pageId);
    const captured = library.capture(page.id, input.elementIds);
    if (captured.length === 0) throw badRequest(input.elementIds ? 'Diese Elemente gibt es auf der Seite nicht (mehr).' : 'Diese Seite hat noch keine Inhalte, die sich als Vorlage speichern ließen.');
    const template = library.createTemplate(input.name, input.elementIds ? 'element' : 'page', captured, uid(req), page.id, unrestrictedEditor(authOf(req).user));
    ctx.audit(req, 'template.create', 'template', template.id, `Vorlage „${template.name}“ gespeichert (${captured.length} Element(e) von „${page.title}“)`);
    return template;
  });

  app.patch('/api/admin/templates/:id', { preHandler: guard('pages.edit') }, async (req) => {
    const { name } = z.object({ name: nameSchema }).parse(req.body);
    return library.renameTemplate(manageableTemplate(req, parseId(req)).id, name);
  });

  app.delete('/api/admin/templates/:id', { preHandler: guard('pages.edit') }, async (req) => {
    const t = library.deleteTemplate(manageableTemplate(req, parseId(req)).id);
    ctx.audit(req, 'template.delete', 'template', t.id, `Vorlage „${t.name}“ gelöscht`);
    return { ok: true };
  });

  /** Vorlage einfügen: Aus jedem Eintrag wird ein eigenständiges Element (Typen, die es nicht mehr gibt, werden übersprungen) */
  app.post('/api/admin/pages/:id/elements/from-template', { preHandler: guard('pages.edit') }, async (req) => {
    const page = contentPage(req, parseId(req));
    const input = z.object({ templateId: z.number().int().positive(), index: z.number().int().min(0).optional() }).parse(req.body);
    const template = library.template(input.templateId);
    if (!templateVisible(req, template)) throw forbidden('Diese Vorlage stammt von einer Seite außerhalb deines Bereichs.');
    const langs = otherLanguages();
    const usable = template.elements.flatMap((e) => {
      const type = contentTypes.get(e.type);
      if (!type || type.kind !== 'element') return [];
      // Der Block einer Vorlage kann inzwischen gelöscht sein – dann bleibt ein gewöhnliches Element
      const settings = { ...e.settings };
      // Ebenso ein Block, dessen Inhalt dieser Benutzer nicht sehen darf (er käme sonst über die Verknüpfung herein)
      if (settings.blockId && (!library.block(settings.blockId) || blockLocked(req, settings.blockId))) delete settings.blockId;
      return [{ type, entry: e, settings }];
    });
    if (usable.length === 0) throw badRequest('Die Inhaltstypen dieser Vorlage gibt es nicht mehr.');
    const created = ctx.db.transaction(() => {
      const list = elements.insertMany(
        page.id,
        usable.map(({ type, entry, settings }) => ({ type: type.key, data: normalizeDataLoose(type.fields, entry.data, ctx.values), hidden: entry.hidden, settings })),
        input.index,
        uid(req),
      );
      list.forEach((el, i) => {
        const { type, entry } = usable[i]!;
        for (const lang of langs) {
          const tr = entry.translations?.[lang];
          if (tr) ctx.translations.upsertElement(el.id, lang, normalizeDataLoose(type.fields, tr, ctx.values), uid(req));
        }
      });
      library.resync(page.id);
      return list.map((el) => elements.get(el.id)!);
    })();
    for (const element of created) void ctx.extensions.emit('element:afterSave', { element, userId: uid(req) });
    ctx.audit(req, 'element.copy', 'page', page.id, `Vorlage „${template.name}“ auf „${page.title}“ eingefügt (${created.length} Element(e))`);
    return { elements: withLanguages(created), skipped: template.elements.length - usable.length };
  });

  // ---------------------------------------------------------------- Globale Blöcke

  const locksOf = (req: FastifyRequest) => blockLocks(ctx, authOf(req).user.pageMounts);
  const blockLocked = (req: FastifyRequest, blockId: number) => locksOf(req).blockLocked(blockId);
  const livePagesOf = (blockId: number) => library.liveUsage(blockId).get(blockId) ?? [];
  const blockPages = (blockId: number, live: number[]) => [...new Set([...library.usage(blockId).map((u) => u.pageId), ...live])];

  /** Seiten, auf denen ein Block steht – nur die, die man selbst sehen darf, aber die Anzahl aller */
  const describe = (req: FastifyRequest, block: BlockRecord, pageIds: number[], livePageIds: number[] = [], locks = locksOf(req)) => {
    const mounts = authOf(req).user.pageMounts;
    const all = [...new Set([...pageIds, ...livePageIds])];
    const visible = all.filter((id) => pages.isWithin(id, mounts));
    const locked = locks.lockedFor(block.id, all, livePageIds);
    return {
      ...block,
      ...(locked ? { data: {}, translations: {}, locked: true } : {}),
      usage: all.length,
      pages: visible.map((id) => ({ id, title: pages.get(id)?.title ?? '' })),
    };
  };

  /**
   * Ein Block wirkt sofort auf jeder Seite, die ihn zeigt – auch auf veröffentlichten. Ändern darf ihn deshalb nur,
   * wer veröffentlichen darf, und wer auf Seitenbereiche beschränkt ist, nur solange er nirgends außerhalb davon steht.
   */
  const assertBlockScope = (req: FastifyRequest, blockId: number, live?: number[]) => {
    const mounts = authOf(req).user.pageMounts;
    if (mounts === null) return;
    if (blockPages(blockId, live ?? livePagesOf(blockId)).some((id) => !pages.isWithin(id, mounts))) {
      throw forbidden('Dieser Block steht auch auf Seiten außerhalb deines Bereichs – ändern kann ihn nur, wer auf alle Seiten zugreifen darf.');
    }
    if (blockLocked(req, blockId)) throw forbidden('Dieser Block stand zuletzt nur auf Seiten außerhalb deines Bereichs – ändern kann ihn nur, wer auf alle Seiten zugreifen darf.');
  };

  /** Besuchern melden, dass sich Seiten geändert haben (Live-Updates, Webhooks) */
  const announce = (req: FastifyRequest, pageIds: number[]) => {
    for (const id of new Set(pageIds)) {
      const page = pages.get(id);
      if (page?.status === 'published') void ctx.extensions.emit('page:afterUpdate', { page, userId: uid(req) });
    }
  };

  app.get('/api/admin/blocks', { preHandler: guard('pages.view') }, async (req) => {
    const counts = library.usageCounts();
    // Ein Durchgang durch alle Live-Versionen je Anfrage: Rechte (Seitenbereich) und Verwendung (z. B. vor dem Löschen)
    const live = library.liveUsage();
    const locks = locksOf(req);
    return library.blocks().map((b) => describe(req, b, counts.get(b.id) ?? [], live.get(b.id) ?? [], locks));
  });

  /** Neuer Block – leer (`type`) oder aus einem Element, das danach auf den Block zeigt (`elementId`) */
  app.post('/api/admin/blocks', { preHandler: guard('pages.publish') }, async (req) => {
    const input = z
      .object({ name: nameSchema, type: z.string().max(60).optional(), elementId: z.number().int().positive().optional() })
      .refine((v) => (v.type === undefined) !== (v.elementId === undefined), { message: 'Entweder ein Inhaltstyp oder ein Element.', path: ['type'] })
      .parse(req.body);
    if (input.elementId !== undefined) {
      const el = elements.require(input.elementId);
      assertPage(req, el.pageId);
      if (el.settings.blockId && library.block(el.settings.blockId)) throw badRequest('Dieses Element ist bereits ein globaler Block.');
      if (!contentTypes.get(el.type)) throw badRequest(`Inhaltstyp „${el.type}“ ist nicht verfügbar.`);
      const block = ctx.db.transaction(() => {
        const [captured] = library.capture(el.pageId, [el.id]);
        const created = library.createBlock(input.name, el.type, el.data, captured?.translations ?? {}, uid(req));
        elements.update(el.id, { settings: { ...el.settings, blockId: created.id } }, uid(req));
        return created;
      })();
      ctx.audit(req, 'block.create', 'block', block.id, `Globalen Block „${block.name}“ aus einem Element angelegt`);
      return describe(req, block, [el.pageId]);
    }
    const type = contentTypes.require(input.type!);
    if (type.kind !== 'element') throw badRequest(`„${type.key}“ ist ein Datensatz-Typ und kein Seitenelement.`);
    const block = library.createBlock(input.name, type.key, emptyData(type.fields), {}, uid(req));
    ctx.audit(req, 'block.create', 'block', block.id, `Globalen Block „${block.name}“ angelegt`);
    return describe(req, block, []);
  });

  app.patch('/api/admin/blocks/:id', { preHandler: guard('pages.publish') }, async (req) => {
    const id = parseId(req);
    const block = library.requireBlock(id);
    const live = livePagesOf(id); // einmal: für die Bereichsprüfung und für die Meldung an die Frontends
    assertBlockScope(req, id, live);
    const input = z
      .object({
        name: nameSchema.optional(),
        data: z.unknown().optional(),
        /** Übersetzungen je Sprache; `null` entfernt eine */
        translations: z.record(z.string().max(10), z.unknown()).optional(),
        /** Stand, auf dem die Bearbeitung beruht – weicht er ab, hat inzwischen jemand anderes gespeichert */
        baseUpdatedAt: z.string().max(40).optional(),
      })
      .parse(req.body);
    if (input.baseUpdatedAt && input.baseUpdatedAt !== block.updatedAt) throw conflict('Dieser Block wurde inzwischen an anderer Stelle geändert. Kopiere dir, was du brauchst, und öffne ihn neu.');
    const fields = contentTypes.require(block.type).fields;
    const data = input.data === undefined ? undefined : normalizeData(fields, ctx.extensions.elementInput(block.type, input.data), ctx.values);
    let translations: Record<string, Record<string, unknown>> | undefined;
    if (input.translations) {
      const known = otherLanguages();
      translations = { ...block.translations };
      for (const [lang, value] of Object.entries(input.translations)) {
        if (!known.includes(lang)) throw badRequest(`Sprache „${lang}“ ist nicht eingerichtet.`);
        if (value === null) delete translations[lang];
        else translations[lang] = normalizeData(fields, ctx.extensions.elementInput(block.type, value), ctx.values);
      }
    }
    const updated = library.updateBlock(id, { name: input.name, data, translations }, uid(req));
    const pageIds = blockPages(id, live);
    ctx.audit(req, 'block.update', 'block', id, `Globalen Block „${updated.name}“ geändert (auf ${new Set(pageIds).size} Seite(n))`);
    if (data !== undefined || translations !== undefined) announce(req, pageIds);
    return describe(req, updated, pageIds, live);
  });

  app.delete('/api/admin/blocks/:id', { preHandler: guard('pages.publish') }, async (req) => {
    const id = parseId(req);
    assertBlockScope(req, id);
    const block = library.deleteBlock(id, uid(req));
    ctx.audit(req, 'block.delete', 'block', id, `Globalen Block „${block.name}“ gelöscht – die Elemente auf den Seiten bleiben mit dem letzten Inhalt stehen`);
    return { ok: true };
  });

  /** Block auf einer Seite einfügen: ein Element, das auf den Block zeigt */
  app.post('/api/admin/pages/:id/elements/from-block', { preHandler: guard('pages.edit') }, async (req) => {
    const page = contentPage(req, parseId(req));
    const input = z.object({ blockId: z.number().int().positive(), index: z.number().int().min(0).optional() }).parse(req.body);
    const block = library.requireBlock(input.blockId);
    if (blockLocked(req, block.id)) throw forbidden('Dieser Block steht bisher nur auf unveröffentlichten Seiten außerhalb deines Bereichs – du kannst ihn deshalb noch nicht verwenden.');
    if (!contentTypes.get(block.type)) throw badRequest(`Inhaltstyp „${block.type}“ ist nicht verfügbar.`);
    const element = ctx.db.transaction(() => {
      const [el] = elements.insertMany(page.id, [{ type: block.type, data: block.data, hidden: false, settings: { blockId: block.id } }], input.index, uid(req));
      library.write(el!.id, block);
      return elements.get(el!.id)!;
    })();
    void ctx.extensions.emit('element:afterSave', { element, userId: uid(req) });
    return withLanguages([element])[0];
  });
}
