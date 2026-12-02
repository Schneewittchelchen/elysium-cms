import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { conflict } from '../lib/errors';
import { computePaths, type PageService } from './pages';
import type { PageMeta, PageRecord, PageStatus, PageTranslation } from '../core/types';

interface PageRow {
  page_id: number;
  lang: string;
  title: string;
  slug: string;
  meta: string;
  status: string;
  updated_at: string;
}

const toTranslation = (r: PageRow): PageTranslation => ({
  pageId: r.page_id,
  lang: r.lang,
  title: r.title,
  slug: r.slug,
  meta: parseJson<PageMeta>(r.meta, {}),
  status: r.status as PageStatus,
  updatedAt: r.updated_at,
});

/**
 * Übersetzungen nach dem TYPO3-Prinzip: Baum und Reihenfolge teilen sich alle Sprachen,
 * übersetzt werden Titel, Slug, SEO-Daten und Element-Inhalte.
 */
export class TranslationService {
  constructor(
    private readonly db: DB,
    private readonly pages: PageService,
  ) {}

  // ---------------------------------------------------------------- Seiten

  pagesFor(lang: string): Map<number, PageTranslation> {
    const rows = this.db.prepare('SELECT * FROM page_translations WHERE lang = ?').all(lang) as PageRow[];
    return new Map(rows.map((r) => [r.page_id, toTranslation(r)]));
  }

  forPage(pageId: number): PageTranslation[] {
    return (this.db.prepare('SELECT * FROM page_translations WHERE page_id = ? ORDER BY lang').all(pageId) as PageRow[]).map(toTranslation);
  }

  page(pageId: number, lang: string): PageTranslation | null {
    const row = this.db.prepare('SELECT * FROM page_translations WHERE page_id = ? AND lang = ?').get(pageId, lang) as PageRow | undefined;
    return row ? toTranslation(row) : null;
  }

  /**
   * Pfade einer Sprache. `usable` entscheidet, ob ein übersetzter Slug zählt
   * (z. B. nur veröffentlichte Übersetzungen in der Auslieferung).
   */
  paths(
    lang: string,
    isDefault: boolean,
    usable: (t: PageTranslation) => boolean = () => true,
    pages: PageRecord[] = this.pages.all(),
  ): Map<number, string> {
    if (isDefault) return computePaths(pages);
    const tr = this.pagesFor(lang);
    const raw = computePaths(pages, (p) => {
      const t = tr.get(p.id);
      return t && usable(t) ? t.slug : p.slug;
    });
    const out = new Map<number, string>();
    for (const [id, path] of raw) out.set(id, path === '/' ? `/${lang}` : `/${lang}${path}`);
    return out;
  }

  upsertPage(
    pageId: number,
    lang: string,
    input: { title: string; slug: string; meta: PageMeta; status: PageStatus },
    userId: number | null,
  ): PageTranslation {
    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO page_translations (page_id, lang, title, slug, meta, status, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(page_id, lang) DO UPDATE SET title = excluded.title, slug = excluded.slug, meta = excluded.meta,
             status = excluded.status, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        )
        .run(pageId, lang, input.title, input.slug, JSON.stringify(input.meta), input.status, userId, now());
      this.assertUniquePaths(lang, this.pages.subtreeIds(pageId));
      return this.page(pageId, lang)!;
    })();
  }

  deletePage(pageId: number, lang: string) {
    this.db.prepare('DELETE FROM page_translations WHERE page_id = ? AND lang = ?').run(pageId, lang);
  }

  /** Doppelte Pfade innerhalb einer Sprache verhindern. */
  assertUniquePaths(lang: string, affectedIds: number[]) {
    const pages = this.pages.all();
    const paths = this.paths(lang, false, () => true, pages);
    const affected = new Set(affectedIds);
    const owners = new Map<string, number>();
    for (const p of pages) {
      if (p.kind === 'folder') continue;
      const path = paths.get(p.id)!;
      const other = owners.get(path);
      if (other !== undefined && (affected.has(p.id) || affected.has(other))) {
        throw conflict(`Der Pfad „${path}“ ist in dieser Sprache bereits belegt.`, { path });
      }
      owners.set(path, p.id);
    }
  }

  // ---------------------------------------------------------------- Elemente

  elementsFor(lang: string, elementIds: number[]): Map<number, Record<string, unknown>> {
    if (!elementIds.length) return new Map();
    const rows = this.db
      .prepare(`SELECT element_id, data FROM element_translations WHERE lang = ? AND element_id IN (${elementIds.map(() => '?').join(',')})`)
      .all(lang, ...elementIds) as { element_id: number; data: string }[];
    return new Map(rows.map((r) => [r.element_id, parseJson<Record<string, unknown>>(r.data, {})]));
  }

  /** Welche Sprachen sind für ein Element übersetzt? */
  elementLanguages(elementIds: number[]): Map<number, string[]> {
    if (!elementIds.length) return new Map();
    const rows = this.db
      .prepare(`SELECT element_id, lang FROM element_translations WHERE element_id IN (${elementIds.map(() => '?').join(',')})`)
      .all(...elementIds) as { element_id: number; lang: string }[];
    const out = new Map<number, string[]>();
    for (const r of rows) out.set(r.element_id, [...(out.get(r.element_id) ?? []), r.lang]);
    return out;
  }

  upsertElement(elementId: number, lang: string, data: Record<string, unknown>, userId: number | null) {
    this.db
      .prepare(
        `INSERT INTO element_translations (element_id, lang, data, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(element_id, lang) DO UPDATE SET data = excluded.data, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(elementId, lang, JSON.stringify(data), userId, now());
    this.markElementPage(elementId);
  }

  private markElementPage(elementId: number) {
    this.db.prepare('UPDATE pages SET content_changed = 1 WHERE id = (SELECT page_id FROM content_elements WHERE id = ?)').run(elementId);
  }

  deleteElement(elementId: number, lang: string) {
    const res = this.db.prepare('DELETE FROM element_translations WHERE element_id = ? AND lang = ?').run(elementId, lang);
    if (res.changes) this.markElementPage(elementId);
  }
}
