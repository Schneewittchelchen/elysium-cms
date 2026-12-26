import { ELEMENT_TYPE, FORM_TYPE, isLegacy } from './convert';
import { convertIntroData, introPlain, nestedForms } from './intro';
import type { ExtensionContext } from '@elysium/server/extension';
import { type Form, str, isObject, parse, cleanFields } from './common';

/** Formulare auf der Website: was ausgeliefert wird – und welches Formular zu einem Element gehört */
export function registerDelivery(ctx: ExtensionContext, ensureConverted: () => void) {
  const defaultLang = () => ctx.content.translations.languages()[0]?.code ?? 'de';
  /**
   * Gespeicherte Daten eines Elements, wie die Auslieferung sie nimmt: veröffentlichte Fassung (Vorschau: Arbeitsstand),
   * in der Sprache `lang` (ohne Übersetzung das Original) und bei globalen Blöcken die des Blocks. `hidden` und
   * `settings` gehören zum Element selbst.
   */
  function storedElement(pageId: number, elementId: number, opts: { preview: boolean; lang?: string }) {
    const lang = opts.lang && opts.lang !== defaultLang() ? opts.lang : null;
    let data: Record<string, unknown>;
    let settings: Record<string, unknown>;
    let hidden: boolean;
    let type = '';
    let translated: unknown = null;
    if (opts.preview) {
      const row = ctx.db.prepare('SELECT type_key, data, settings, hidden FROM content_elements WHERE id = ? AND page_id = ?').get(elementId, pageId) as { type_key: string; data: string; settings: string; hidden: number } | undefined;
      if (!row) return null;
      type = row.type_key;
      data = parse(row.data);
      settings = parse(row.settings);
      hidden = !!row.hidden;
      const tr = lang ? (ctx.db.prepare('SELECT data FROM element_translations WHERE element_id = ? AND lang = ?').get(elementId, lang) as { data: string } | undefined) : undefined;
      if (tr) translated = parse(tr.data);
    } else {
      const v = ctx.db.prepare('SELECT v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE p.id = ?').get(pageId) as { snapshot: string } | undefined;
      const elements = parse(v?.snapshot).elements;
      const live = (Array.isArray(elements) ? elements : []).find((e): e is Record<string, unknown> => isObject(e) && e.id === elementId);
      if (!live) return null;
      type = str(live.type);
      data = isObject(live.data) ? live.data : {};
      settings = isObject(live.settings) ? live.settings : {};
      hidden = live.hidden === true;
      // Wie in der Auslieferung: Übersetzte Texte gibt es erst mit veröffentlichter Übersetzung der Seite
      if (lang && isObject(live.translations) && ctx.content.translations.page(pageId, lang)?.status === 'published') translated = live.translations[lang];
    }
    // Globaler Block: Inhalt (und Übersetzungen) kommen vom Block – wie in der Auslieferung
    const blockId = Number(settings.blockId);
    const block = blockId > 0 ? (ctx.db.prepare('SELECT data, translations FROM blocks WHERE id = ?').get(blockId) as { data: string; translations: string } | undefined) : undefined;
    if (block) {
      data = parse(block.data);
      translated = lang ? parse(block.translations)[lang] : null;
    }
    return { type, data: isObject(translated) ? translated : data, settings, hidden };
  }

  // Auslieferung wie bis 1.x: Felder, Knopf und Meldung des gewählten Formulars oben im Element
  ctx.transform('delivery:page', (page, { preview }) => {
    ensureConverted();
    for (const el of page.elements) {
      // Formulare in den Feldern anderer Elemente (z. B. in Spalten): nur die Einleitung, wie unten
      const nested = nestedForms(el.data);
      if (nested.length) {
        const isOpen = (f: Record<string, unknown>) => isObject(f.data) && (f.data.text === null || f.data.text === undefined);
        const raw = nested.some(isOpen) ? nestedForms(storedElement(page.id, el.id, { preview, lang: page.lang })?.data) : [];
        for (const f of nested) {
          const data = f.data as Record<string, unknown>;
          const old = isOpen(f) && typeof f.id === 'string' ? convertIntroData(raw.find((r) => r._uid === f.id)?.data) : null;
          if (old) data.text = old.text;
          data.intro = introPlain(data.text);
        }
      }
      if (el.type !== ELEMENT_TYPE) continue;
      const form = isObject(el.data.form) && isObject(el.data.form.data) ? el.data.form.data : null;
      // Ohne gewähltes Formular: Steht das Element noch in der Form von 1.x da (Umstellung gescheitert oder noch nicht
      // gelaufen), gelten seine eigenen Felder – so wie beim Absenden
      const stored = form ? null : storedElement(page.id, el.id, { preview, lang: page.lang });
      const legacy = stored && isLegacy(stored.data) ? stored.data : null;
      const source = form ?? legacy;
      el.data.fields = legacy ? cleanFields(legacy.fields, true) : Array.isArray(source?.fields) ? source.fields : [];
      el.data.submitLabel = typeof source?.submitLabel === 'string' ? source.submitLabel : null;
      el.data.success = typeof source?.success === 'string' ? source.success : null;
      // Einleitung: Veröffentlicht vor 0.9.1 steht sie noch als einfacher Text da – und Websites aus 0.9 lesen „intro“
      if (el.data.text === null || el.data.text === undefined) {
        const raw = (stored ?? storedElement(page.id, el.id, { preview, lang: page.lang }))?.data;
        const old = convertIntroData(raw);
        if (old) el.data.text = old.text;
      }
      el.data.intro = introPlain(el.data.text);
    }
    return page;
  });

  /**
   * Auf welcher Seite steht das Element in der veröffentlichten Fassung? Meist dort, wo es auch im Entwurf steht. Wurde
   * es im Entwurf gelöscht oder verschoben, zeigt die Website es weiter – dann nennt die Live-Fassung selbst die Seite.
   */
  function livePageOf(elementId: number): number | null {
    const row = ctx.db.prepare('SELECT page_id FROM content_elements WHERE id = ?').get(elementId) as { page_id: number } | undefined;
    if (row && storedElement(row.page_id, elementId, { preview: false })) return row.page_id;
    const pages = ctx.db
      .prepare('SELECT p.id FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE INSTR(v.snapshot, ?) > 0 AND INSTR(v.snapshot, ?) > 0')
      .all(`"id":${elementId},`, `"type":"${ELEMENT_TYPE}"`) as { id: number }[];
    return pages.find((p) => storedElement(p.id, elementId, { preview: false }))?.id ?? null;
  }

  /**
   * Das Formular eines Elements – nur wenn es das Element gibt, es sichtbar ist, seine Seite veröffentlicht und das
   * gewählte Formular veröffentlicht. Maßgeblich ist immer der veröffentlichte Stand (von Seite und Formular).
   * Ohne `lang` gilt das Formular der Standardsprache (wie bis 1.x); mit `lang` das der veröffentlichten Übersetzung
   * – dort kann ein anderes Formular gewählt sein. Unbekannte Sprache oder keine Übersetzung: Standardsprache.
   * Bei globalen Blöcken zählt das Formular des Blocks – wie in der Auslieferung.
   */
  function formOf(elementId: number, lang?: string): { pageId: number; pageTitle: string; form: Form } | null {
    ensureConverted();
    const found = livePageOf(elementId);
    const page = found === null ? null : ctx.content.pages.get(found);
    // öffentlich heißt: veröffentlicht, im Zeitfenster – und alle übergeordneten Seiten auch
    if (!page || page.status !== 'published' || !ctx.content.elements.isPublic(page.id)) return null;
    // Maßgeblich ist die veröffentlichte Fassung: Ein Formular, das erst im Entwurf steht, nimmt noch nichts an.
    // Mit Sprache: die veröffentlichte Übersetzung (dort kann ein anderes Formular gewählt sein), sonst das Original.
    const known = !!lang && ctx.content.translations.languages().some((l) => l.code === lang);
    const live = storedElement(page.id, elementId, { preview: false, lang: known ? lang : undefined });
    if (!live || live.hidden || live.type !== ELEMENT_TYPE) return null;
    // Zeitfenster des Elements
    const { visibleFrom, visibleUntil } = live.settings as { visibleFrom?: string; visibleUntil?: string };
    if ((visibleFrom && Date.parse(visibleFrom) > Date.now()) || (visibleUntil && Date.parse(visibleUntil) < Date.now())) return null;
    const data = live.data;
    let form: Form;
    if (data.form !== undefined) {
      // Das gewählte Formular – nur veröffentlicht, nie der Arbeitsstand
      const rec = typeof data.form === 'number' ? ctx.content.records.published(data.form) : null;
      if (!rec || rec.type !== FORM_TYPE) return null;
      form = { id: rec.id, name: str(rec.data.name).trim() || 'Formular', fields: cleanFields(rec.data.fields), success: str(rec.data.success) };
    } else {
      // Element aus Version 1.x, das die Umstellung nicht erfasst hat: Es nimmt weiter mit seinen eigenen Feldern an
      form = { id: null, name: str(data.headline).trim() || 'Formular', fields: cleanFields(data.fields), success: str(data.success) };
    }
    return form.fields.length ? { pageId: page.id, pageTitle: page.title, form } : null;
  }

  return { defaultLang, formOf };
}
