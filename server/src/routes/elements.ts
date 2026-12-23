import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { guard } from '../auth/guard';
import { badRequest, conflict } from '../lib/errors';
import { emptyData, placeholderData, normalizeData, normalizeDataLoose, type FieldDef } from '../content/fields';
import { parseId } from './helpers';
import { pageAccess } from './page-access';
import { elementSettingsSchema } from '../content/element-settings';

/** Elemente einer Seite */
export async function elementRoutes(app: FastifyInstance, ctx: AppContext) {
  const { elements, contentTypes } = ctx;
  const { uid, assertPage, assertEditable } = pageAccess(ctx);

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
}
