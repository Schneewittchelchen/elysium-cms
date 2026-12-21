import { createHash } from 'node:crypto';
import type { ExtensionContext } from '@elysium/server/extension';
import { ELEMENT_TYPE } from './convert';

/**
 * Einleitung des Elements „Formular“: bis 0.9 einfacher Text unter `intro`, seitdem Richtext unter `text`.
 *
 * Alte Daten werden übernommen (Arbeitsstand, Übersetzungen, globale Blöcke, Vorlagen, Exportdateien). Die
 * veröffentlichte Fassung bleibt, wie sie ist – die Auslieferung liest `intro` dort weiter. Für Websites, die mit 0.9
 * gebaut sind, liefert das CMS `intro` zusätzlich als einfachen Text aus.
 */
type Data = Record<string, unknown>;
type Node = { type: string; text?: string; content?: Node[] };

const isObject = (v: unknown): v is Data => !!v && typeof v === 'object' && !Array.isArray(v);
const parse = (json: string | null | undefined): unknown => {
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
};
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');

/** Einfacher Text → Richtext: Leerzeilen trennen Absätze, einfache Zeilenumbrüche bleiben Zeilenumbrüche */
export function introDoc(text: string): Data | null {
  const paragraphs = text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!paragraphs.length) return null;
  return {
    type: 'doc',
    content: paragraphs.map((p) => ({
      type: 'paragraph',
      content: p.split('\n').flatMap((line, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line }] : [])]),
    })),
  };
}

/** Richtext → einfacher Text (für Websites aus 0.9): Absätze durch Leerzeilen getrennt */
export function introPlain(doc: unknown): string | null {
  if (!isObject(doc) || !Array.isArray(doc.content)) return null;
  const inline = (n: Node): string => (n.type === 'text' ? (n.text ?? '') : n.type === 'hardBreak' ? '\n' : (n.content ?? []).map(inline).join(''));
  const blocks = (n: Node): string[] =>
    ['bulletList', 'orderedList', 'listItem', 'blockquote'].includes(n.type) ? (n.content ?? []).flatMap(blocks) : [inline(n).trim()];
  const text = (doc.content as Node[]).flatMap(blocks).filter(Boolean).join('\n\n');
  return text || null;
}

/** Daten im Stand von 0.9 (`intro` als Text, noch kein `text`) umstellen – sonst `null` (nichts zu tun) */
export function convertIntroData(data: unknown): Data | null {
  if (!isObject(data) || !('intro' in data) || 'text' in data) return null;
  const { intro, ...rest } = data;
  return { ...rest, text: typeof intro === 'string' ? introDoc(intro) : null };
}

/**
 * Gespeicherte Einleitungen umstellen: Arbeitsstand und Übersetzungen der Elemente (`pageId`: nur dieser Seite),
 * ohne Seite zusätzlich globale Blöcke und Vorlagen. „Zuletzt bearbeitet“ und offene Änderungen bleiben, wie sie
 * sind: Inhaltlich hat sich nichts geändert.
 */
export function convertIntros(ctx: ExtensionContext, opts: { pageId?: number } = {}): number {
  const db = ctx.db;
  let count = 0;
  const filter = opts.pageId === undefined ? '' : ' AND page_id = ?';
  const args = opts.pageId === undefined ? [] : [opts.pageId];
  const rows = db.prepare(`SELECT id, data FROM content_elements WHERE type_key = ? AND data LIKE '%"intro"%'${filter}`).all(ELEMENT_TYPE, ...args) as { id: number; data: string }[];
  const trRows = db
    .prepare(
      `SELECT t.element_id, t.lang, t.data, t.source_hash FROM element_translations t JOIN content_elements e ON e.id = t.element_id
        WHERE e.type_key = ? AND (t.data LIKE '%"intro"%' OR e.data LIKE '%"intro"%')${filter.replace('page_id', 'e.page_id')}`,
    )
    .all(ELEMENT_TYPE, ...args) as { element_id: number; lang: string; data: string; source_hash: string | null }[];
  const updateEl = db.prepare('UPDATE content_elements SET data = ? WHERE id = ?');
  const updateTr = db.prepare('UPDATE element_translations SET data = ?, source_hash = ? WHERE element_id = ? AND lang = ?');

  db.transaction(() => {
    const changed = new Map<number, { before: string; after: string }>();
    for (const row of rows) {
      const next = convertIntroData(parse(row.data));
      if (!next) continue;
      const after = JSON.stringify(next);
      updateEl.run(after, row.id);
      changed.set(row.id, { before: row.data, after });
      count++;
    }
    for (const tr of trRows) {
      const next = convertIntroData(parse(tr.data));
      const source = changed.get(tr.element_id);
      // Übersetzungen, die zum Original passten, passen auch zum umgestellten Original (sonst hießen sie „Original geändert“)
      const hash = source && tr.source_hash && tr.source_hash === sha1(source.before) ? sha1(source.after) : tr.source_hash;
      if (!next && hash === tr.source_hash) continue;
      updateTr.run(next ? JSON.stringify(next) : tr.data, hash, tr.element_id, tr.lang);
      if (next) count++;
    }

    if (opts.pageId !== undefined) return;
    const blocks = db.prepare(`SELECT id, data, translations FROM blocks WHERE type_key = ? AND (data LIKE '%"intro"%' OR translations LIKE '%"intro"%')`).all(ELEMENT_TYPE) as {
      id: number;
      data: string;
      translations: string;
    }[];
    for (const b of blocks) {
      const data = convertIntroData(parse(b.data));
      const translations = parse(b.translations);
      let trChanged = false;
      if (isObject(translations)) {
        for (const [lang, t] of Object.entries(translations)) {
          const next = convertIntroData(t);
          if (next) {
            translations[lang] = next;
            trChanged = true;
          }
        }
      }
      if (!data && !trChanged) continue;
      db.prepare('UPDATE blocks SET data = ?, translations = ? WHERE id = ?').run(data ? JSON.stringify(data) : b.data, trChanged ? JSON.stringify(translations) : b.translations, b.id);
      count++;
    }
    const templates = db.prepare(`SELECT id, elements FROM templates WHERE elements LIKE '%"intro"%'`).all() as { id: number; elements: string }[];
    for (const tpl of templates) {
      const elements = parse(tpl.elements);
      if (!Array.isArray(elements)) continue;
      if (!convertElementList(elements)) continue;
      db.prepare('UPDATE templates SET elements = ? WHERE id = ?').run(JSON.stringify(elements), tpl.id);
      count++;
    }
  })();
  return count;
}

/**
 * Elemente einer Liste (Vorlage, Seite einer Exportdatei) umstellen – an Ort und Stelle. Übersetzungen stehen dort als
 * Objekt je Sprache (Vorlagen) oder als Liste mit `lang` und `data` (Exportdateien).
 */
function convertElementList(elements: unknown[]): boolean {
  let changed = false;
  for (const e of elements) {
    if (!isObject(e) || e.type !== ELEMENT_TYPE) continue;
    const data = convertIntroData(e.data);
    if (data) {
      e.data = data;
      changed = true;
    }
    if (Array.isArray(e.translations)) {
      for (const t of e.translations) {
        const next = isObject(t) ? convertIntroData(t.data) : null;
        if (next) {
          (t as Data).data = next;
          changed = true;
        }
      }
    } else if (isObject(e.translations)) {
      for (const [lang, t] of Object.entries(e.translations)) {
        const next = convertIntroData(t);
        if (next) {
          e.translations[lang] = next;
          changed = true;
        }
      }
    }
  }
  return changed;
}

/** Exportdateien aus 0.9: Einleitungen in den Elementen der Seiten umstellen (globale Blöcke und Vorlagen gehören nicht zum Export) */
export function convertIntroBundle(bundle: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(bundle.pages)) return bundle;
  const next = structuredClone(bundle) as { pages: unknown[] } & Record<string, unknown>;
  let changed = false;
  for (const p of next.pages) if (isObject(p) && Array.isArray(p.elements) && convertElementList(p.elements)) changed = true;
  return changed ? next : bundle;
}
