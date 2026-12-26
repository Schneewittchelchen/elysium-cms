import { ELEMENT_TYPE, FORM_TYPE } from './convert';
import type { ExtensionContext } from '@elysium/server/extension';
import { shorten, str, isObject, parse } from './common';

/** Wo steht welches Formular? Und: Keines verschwindet unter einer Seite weg. */

export const formName = (r: { title: string; data: Record<string, unknown> }) => str(r.data.name).trim() || r.title;

export function registerUsage(ctx: ExtensionContext) {
  /**
   * Wo steht welches Formular? Formular-ID → Seiten. Zählt der Arbeitsstand und die veröffentlichte Fassung jeder
   * Seite, jeweils auch in Übersetzungen (dort kann ein anderes gewählt sein) und über globale Blöcke.
   */
  function formUsage(): Map<number, Set<number>> {
    const used = new Map<number, Set<number>>();
    const add = (form: unknown, pageId: number) => {
      if (typeof form === 'number') used.set(form, (used.get(form) ?? new Set()).add(pageId));
    };
    // Globale Blöcke: Das Formular steht im Block, nicht im Element
    const globalBlocks = new Map(
      (ctx.db.prepare('SELECT id, data, translations FROM blocks WHERE type_key = ?').all(ELEMENT_TYPE) as { id: number; data: string; translations: string }[]).map((b) => [
        b.id,
        [parse(b.data).form, ...Object.values(parse(b.translations)).map((t) => (isObject(t) ? t.form : undefined))],
      ]),
    );
    /** Ein Element (Daten, Einstellungen, Übersetzungen) auf einer Seite */
    const visit = (pageId: number, data: unknown, settings: unknown, translations: unknown[]) => {
      const linked = isObject(settings) ? globalBlocks.get(Number(settings.blockId)) : undefined;
      if (linked) {
        for (const form of linked) add(form, pageId);
        return;
      }
      if (isObject(data)) add(data.form, pageId);
      for (const t of translations) if (isObject(t)) add(t.form, pageId);
    };
    const elements = ctx.db.prepare('SELECT id, page_id, data, settings FROM content_elements WHERE type_key = ?').all(ELEMENT_TYPE) as { id: number; page_id: number; data: string; settings: string }[];
    const translated = new Map<number, unknown[]>();
    if (elements.length) {
      const rows = ctx.db.prepare(`SELECT element_id, data FROM element_translations WHERE element_id IN (${elements.map(() => '?').join(',')})`).all(...elements.map((e) => e.id)) as { element_id: number; data: string }[];
      for (const r of rows) translated.set(r.element_id, [...(translated.get(r.element_id) ?? []), parse(r.data)]);
    }
    for (const e of elements) visit(e.page_id, parse(e.data), parse(e.settings), translated.get(e.id) ?? []);
    // Veröffentlichte Fassungen: Dort kann ein Formular noch stehen, das im Arbeitsstand schon entfernt ist
    const live = ctx.db
      .prepare(`SELECT p.id AS page_id, v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE v.snapshot LIKE '%"type":"formular"%'`)
      .all() as { page_id: number; snapshot: string }[];
    for (const { page_id, snapshot } of live) {
      const list = parse(snapshot).elements;
      for (const e of Array.isArray(list) ? list.filter(isObject) : []) {
        if (e.type === ELEMENT_TYPE) visit(page_id, e.data, e.settings, isObject(e.translations) ? Object.values(e.translations) : []);
      }
    }
    return used;
  }
  /** Seiten, auf denen das Formular steht (für Meldungen). Entwürfe nur als Zahl: Sie können in einem fremden Bereich liegen */
  const usedOn = (formId: number) => {
    const ids = [...(formUsage().get(formId) ?? [])].filter((id) => ctx.content.pages.get(id));
    const open = ids.filter((id) => ctx.content.elements.isPublic(id));
    const names = open.map((id) => ctx.content.pages.get(id)!.title).sort((a, b) => a.localeCompare(b, 'de'));
    const drafts = ids.length - open.length;
    return drafts ? [...names, drafts === 1 ? 'eine unveröffentlichte Seite' : `${drafts} unveröffentlichte Seiten`] : names;
  };

  // Kein Formular verschwindet unter einer Seite weg: Löschen und Zurückziehen erst, wenn es nirgends mehr steht
  const assertUnused = (record: { id: number; type: string }) => {
    if (record.type !== FORM_TYPE) return;
    const pages = usedOn(record.id);
    if (pages.length) throw ctx.reject(`Dieses Formular steht noch auf: ${shorten(pages.join(', '), 300)}. Nimm es dort zuerst heraus.`);
  };
  ctx.before('record:beforeDelete', ({ record }) => assertUnused(record));
  ctx.before('record:beforeUnpublish', ({ record }) => assertUnused(record));

  // Eine Seite mit einem Formular, das noch nicht veröffentlicht ist, zeigte ein leeres Formular: vorher Bescheid geben
  ctx.before('page:beforePublish', ({ page }) => {
    const checked = new Set<number>();
    const check = (form: unknown) => {
      if (typeof form !== 'number' || checked.has(form)) return;
      checked.add(form);
      const rec = ctx.content.records.get(form);
      if (!rec || rec.type !== FORM_TYPE) throw ctx.reject('Ein Formular auf dieser Seite gibt es nicht mehr. Wähle im Element „Formular“ ein anderes aus.');
      if (rec.status !== 'published') throw ctx.reject(`Das Formular „${formName(rec)}“ ist noch nicht veröffentlicht. Veröffentliche es zuerst unter „Formulare“.`);
    };
    // Übersetzungen zählen nur, wenn die Übersetzung der Seite veröffentlicht ist
    const liveLangs = ctx.content.translations
      .languages()
      .slice(1)
      .map((l) => l.code)
      .filter((lang) => ctx.content.translations.page(page.id, lang)?.status === 'published');
    const translated = liveLangs.map((lang) => ctx.content.translations.elements(page.id, lang));
    for (const el of ctx.content.elements.forPage(page.id)) {
      if (el.type !== ELEMENT_TYPE || el.hidden) continue;
      const blockId = Number((el.settings as { blockId?: unknown }).blockId);
      const block = blockId > 0 ? (ctx.db.prepare('SELECT data, translations FROM blocks WHERE id = ?').get(blockId) as { data: string; translations: string } | undefined) : undefined;
      if (block) {
        check(parse(block.data).form);
        const tr = parse(block.translations);
        for (const lang of liveLangs) if (isObject(tr[lang])) check(tr[lang].form);
        continue;
      }
      check(el.data.form);
      for (const byElement of translated) {
        const data = byElement[el.id];
        if (isObject(data)) check(data.form);
      }
    }
  });

  return { formUsage };
}
