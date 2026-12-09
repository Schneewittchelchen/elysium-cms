import type { DB } from '../db/connection';
import type { FieldDef } from './fields';
import type { ContentTypeService } from './content-types';
import type { MediaService } from './media';
import type { PageService } from './pages';
import { recordTitle } from './records';
import { isPlainObject } from '../lib/text';

/**
 * Volltextsuche ohne eigenen Index: Der lesbare Text wird aus den Feldern geholt (Text, Mehrzeilig, Richtext –
 * auch in Listen und verschachtelten Elementen) und Wort für Wort verglichen. Für die Größe, für die Elysium CMS
 * gedacht ist (einige hundert Seiten), ist das schnell genug und immer aktuell.
 */

const MAX_TERMS = 6;

/** Suchbegriffe: klein geschrieben, mindestens zwei Zeichen. Alle müssen vorkommen. */
export function tokenize(query: string): string[] {
  return [...new Set(query.toLocaleLowerCase('de').split(/\s+/).filter((t) => t.length >= 2))].slice(0, MAX_TERMS);
}

function richText(node: unknown, out: string[]) {
  if (!isPlainObject(node)) return;
  if (typeof node.text === 'string') out.push(node.text);
  if (Array.isArray(node.content)) {
    for (const child of node.content) richText(child, out);
    // Absätze, Überschriften und Listenpunkte trennen
    if (node.type !== 'doc' && node.type !== 'bulletList' && node.type !== 'orderedList') out.push('\n');
  }
}

/** Lesbare Texte eines Inhalts, in der Reihenfolge der Felder */
export function fieldTexts(fields: FieldDef[], data: unknown, typeFields: (key: string) => FieldDef[] | null, depth = 0): string[] {
  if (!isPlainObject(data)) return [];
  const out: string[] = [];
  for (const f of fields) {
    // Interne Felder (nur fürs Backend) sind nie Teil der Suche
    if (f.internal) continue;
    const v = data[f.key];
    if ((f.type === 'text' || f.type === 'textarea') && typeof v === 'string') {
      if (v.trim()) out.push(v.trim());
    } else if (f.type === 'richtext') {
      const parts: string[] = [];
      richText(v, parts);
      const text = parts.join('').replace(/\s*\n\s*/g, ' · ').replace(/( · )+$/, '').trim();
      if (text) out.push(text);
    } else if (f.type === 'repeater' && Array.isArray(v)) {
      for (const item of v) out.push(...fieldTexts(f.fields ?? [], item, typeFields, depth));
    } else if (f.type === 'blocks' && Array.isArray(v) && depth < 4) {
      for (const b of v) {
        const sub = isPlainObject(b) && typeof b.type === 'string' ? typeFields(b.type) : null;
        if (sub && isPlainObject(b)) out.push(...fieldTexts(sub, b.data, typeFields, depth + 1));
      }
    }
  }
  return out;
}

/**
 * Passt ein Inhalt zu den Begriffen? Jeder Begriff muss im Titel oder im Text stehen. Treffer im Titel zählen
 * deutlich mehr; der Ausschnitt zeigt die erste Fundstelle im Text.
 */
export function match(terms: string[], title: string, parts: string[]): { score: number; snippet: string } | null {
  const head = title.toLocaleLowerCase('de');
  const body = parts.join(' · ');
  const lower = body.toLocaleLowerCase('de');
  let score = 0;
  let first = -1;
  for (const term of terms) {
    const inTitle = head.includes(term);
    let count = 0;
    for (let i = lower.indexOf(term); i !== -1 && count < 5; i = lower.indexOf(term, i + term.length)) {
      if (first === -1 || i < first) first = i;
      count++;
    }
    if (!inTitle && count === 0) return null;
    score += (inTitle ? (head.startsWith(term) ? 15 : 10) : 0) + count;
  }
  return { score, snippet: first === -1 ? body.slice(0, 160).trim() + (body.length > 160 ? ' …' : '') : excerpt(body, first) };
}

function excerpt(text: string, at: number): string {
  let start = Math.max(0, at - 60);
  let end = Math.min(text.length, at + 110);
  // an Wortgrenzen schneiden
  if (start > 0) start = text.indexOf(' ', start) + 1 || start;
  if (end < text.length) end = text.lastIndexOf(' ', end) > at ? text.lastIndexOf(' ', end) : end;
  return `${start > 0 ? '… ' : ''}${text.slice(start, end).trim()}${end < text.length ? ' …' : ''}`;
}

// ---------------------------------------------------------------- Suche im Backend (Arbeitsstand)

export interface AdminHit {
  kind: 'page' | 'record' | 'media';
  id: number;
  title: string;
  /** Pfad der Seite, Name der Sammlung oder Dateityp */
  info: string;
  snippet: string;
  /** Ziel im Backend */
  to: string;
}

interface Services {
  db: DB;
  pages: PageService;
  contentTypes: ContentTypeService;
  media: MediaService;
}

/** Sucht im Arbeitsstand: Texte aller Seiten, Datensätze, Dateien. `sections` regelt, was der Benutzer sehen darf. */
export function adminSearch(
  s: Services,
  query: string,
  sections: { pages: boolean; records: boolean; media: boolean; pageAllowed: (id: number) => boolean },
  limit = 24,
): AdminHit[] {
  const terms = tokenize(query);
  if (!terms.length) return [];
  const typeFields = (key: string) => s.contentTypes.get(key)?.fields ?? null;
  const parse = (raw: string): unknown => {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  };
  const scored: (AdminHit & { score: number })[] = [];

  if (sections.pages) {
    const texts = new Map<number, string[]>();
    for (const e of s.db.prepare('SELECT page_id, type_key, data FROM content_elements ORDER BY page_id, sorting, id').all() as { page_id: number; type_key: string; data: string }[]) {
      const fields = typeFields(e.type_key);
      if (!fields) continue;
      const list = texts.get(e.page_id) ?? [];
      list.push(...fieldTexts(fields, parse(e.data), typeFields));
      texts.set(e.page_id, list);
    }
    const paths = s.pages.paths();
    for (const p of s.pages.all()) {
      if (!sections.pageAllowed(p.id)) continue;
      const m = match(terms, p.title, [p.meta.seoTitle ?? '', p.meta.seoDescription ?? '', ...(texts.get(p.id) ?? [])].filter(Boolean));
      if (m) scored.push({ kind: 'page', id: p.id, title: p.title, info: paths.get(p.id) ?? '/', snippet: m.snippet, to: `/pages/${p.id}`, score: m.score });
    }
  }

  if (sections.records) {
    for (const r of s.db.prepare('SELECT id, type_key, data FROM records').all() as { id: number; type_key: string; data: string }[]) {
      const type = s.contentTypes.get(r.type_key);
      if (!type) continue;
      const data = parse(r.data);
      const title = recordTitle(type.fields, isPlainObject(data) ? data : {}, r.id);
      const m = match(terms, title, fieldTexts(type.fields, data, typeFields));
      if (m) scored.push({ kind: 'record', id: r.id, title, info: type.name, snippet: m.snippet, to: `/records/${r.type_key}/${r.id}`, score: m.score });
    }
  }

  if (sections.media) {
    for (const file of s.media.list({ q: terms[0], limit: 50, offset: 0 }).items) {
      const m = match(terms, file.originalName, [file.alt]);
      if (m) scored.push({ kind: 'media', id: file.id, title: file.originalName, info: file.mime.split('/')[1] ?? file.mime, snippet: file.alt, to: '/media', score: m.score });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ score: _score, ...hit }) => hit);
}
