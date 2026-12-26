import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { conflict } from '../lib/errors';
import { sourceHash } from '../lib/hash';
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

  /** Ohne Übersetzung gilt wieder die Adresse der Standardsprache – auch die darf keiner anderen Seite gehören */
  deletePage(pageId: number, lang: string) {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM page_translations WHERE page_id = ? AND lang = ?').run(pageId, lang);
      this.assertUniquePaths(lang, this.pages.subtreeIds(pageId));
    })();
  }

  /**
   * Doppelte Pfade innerhalb einer Sprache verhindern – in beiden Sichten, die es gibt: mit allen Übersetzungen (Vorschau,
   * und der Stand, sobald Entwürfe online gehen) und nur mit den veröffentlichten, wie Besucher sie bekommen. Dort gilt
   * für einen Entwurf die Adresse der Standardsprache; wer nur die erste Sicht prüft, übersieht, dass eine Seite so die
   * Adresse einer fremden Übersetzung belegt.
   */
  assertUniquePaths(lang: string, affectedIds: number[]) {
    const pages = this.pages.all();
    const affected = new Set(affectedIds);
    const views: ((t: PageTranslation) => boolean)[] = [() => true, (t) => t.status === 'published'];
    for (const usable of views) {
      const paths = this.paths(lang, false, usable, pages);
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
  }

  /**
   * Zurückgeholte oder importierte Seiten (`affectedIds`): Kollidiert in einer Sprache ein Pfad einer dieser Seiten mit
   * einem vorhandenen, weicht ihre Übersetzung aus – freie Adresse („products-2“) und als Entwurf, damit niemand eine
   * fremde Adresse unbemerkt übernimmt. Hat die Seite selbst keine Übersetzung, rückt die nächste übersetzte
   * übergeordnete Seite aus `affectedIds` aus. Was übrig bleibt (Pfade aus der Standardsprache), meldet danach die
   * gewöhnliche Pfadprüfung. Gibt zurück, welche Übersetzungen geändert wurden.
   */
  makeRoom(langs: string[], affectedIds: number[]): { pageId: number; lang: string; slug: string }[] {
    const affected = new Set(affectedIds);
    const changed: { pageId: number; lang: string; slug: string }[] = [];
    const setSlug = this.db.prepare("UPDATE page_translations SET slug = ?, status = 'draft' WHERE page_id = ? AND lang = ?");
    for (const lang of langs) {
      const bumps = new Map<number, { base: string; n: number }>(); // Seite → ursprünglicher Slug, wie oft ausgewichen
      for (let round = 0; round < 500; round++) {
        const pages = this.pages.all();
        const byId = new Map(pages.map((p) => [p.id, p]));
        const tr = this.pagesFor(lang);
        const paths = this.paths(lang, false, () => true, pages);
        const owners = new Map<string, number>();
        let target: number | null = null;
        for (const p of pages) {
          if (p.kind === 'folder') continue;
          const path = paths.get(p.id)!;
          const other = owners.get(path);
          if (other !== undefined && (affected.has(p.id) || affected.has(other))) {
            // Die eingespielte Seite weicht aus – bzw. ihre nächste übersetzte Vorfahrin aus derselben Lieferung
            for (const start of [p.id, other]) {
              for (let cursor = byId.get(start); cursor && affected.has(cursor.id); cursor = cursor.parentId != null ? byId.get(cursor.parentId) : undefined) {
                if (tr.has(cursor.id)) {
                  target = cursor.id;
                  break;
                }
              }
              if (target !== null) break;
            }
            if (target !== null) break;
          }
          owners.set(path, p.id);
        }
        if (target === null) break;
        const bump = bumps.get(target) ?? { base: tr.get(target)!.slug.slice(0, 70), n: 1 };
        const n = ++bump.n;
        if (n > 50) break;
        bumps.set(target, bump);
        const base = bump.base;
        setSlug.run(`${base}-${n}`, target, lang);
        const entry = changed.find((c) => c.pageId === target && c.lang === lang);
        if (entry) entry.slug = `${base}-${n}`;
        else changed.push({ pageId: target, lang, slug: `${base}-${n}` });
      }
    }
    return changed;
  }

  // ---------------------------------------------------------------- Elemente

  elementsFor(lang: string, elementIds: number[]): Map<number, Record<string, unknown>> {
    if (!elementIds.length) return new Map();
    const rows = this.db
      .prepare(`SELECT element_id, data FROM element_translations WHERE lang = ? AND element_id IN (${elementIds.map(() => '?').join(',')})`)
      .all(lang, ...elementIds) as { element_id: number; data: string }[];
    return new Map(rows.map((r) => [r.element_id, parseJson<Record<string, unknown>>(r.data, {})]));
  }

  /**
   * Übersetzungen, deren Original seitdem geändert wurde: Sprache → IDs der Elemente. Ohne gemerkten Ausgangsstand
   * (z. B. wiederhergestellt oder importiert) gilt eine Übersetzung nicht als veraltet.
   */
  outdatedElements(pageId: number): Map<string, number[]> {
    const rows = this.db
      .prepare(
        `SELECT t.element_id, t.lang, t.source_hash, e.data FROM element_translations t
           JOIN content_elements e ON e.id = t.element_id WHERE e.page_id = ? AND t.source_hash IS NOT NULL ORDER BY e.sorting`,
      )
      .all(pageId) as { element_id: number; lang: string; source_hash: string; data: string }[];
    const out = new Map<string, number[]>();
    for (const r of rows) if (sourceHash(r.data) !== r.source_hash) out.set(r.lang, [...(out.get(r.lang) ?? []), r.element_id]);
    return out;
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
    // Wer eine Übersetzung speichert, hat sie am jetzigen Original ausgerichtet – das merken wir uns
    const original = this.db.prepare('SELECT data FROM content_elements WHERE id = ?').get(elementId) as { data: string } | undefined;
    this.db
      .prepare(
        `INSERT INTO element_translations (element_id, lang, data, source_hash, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(element_id, lang) DO UPDATE SET data = excluded.data, source_hash = excluded.source_hash, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(elementId, lang, JSON.stringify(data), original ? sourceHash(original.data) : null, userId, now());
    this.markElementPage(elementId);
  }

  /** Wer hat diese Übersetzung zuletzt gespeichert? */
  elementEditor(elementId: number, lang: string): { id: number | null; name: string | null } {
    const row = this.db
      .prepare('SELECT u.id, u.name FROM element_translations t LEFT JOIN users u ON u.id = t.updated_by WHERE t.element_id = ? AND t.lang = ?')
      .get(elementId, lang) as { id: number | null; name: string | null } | undefined;
    return row ?? { id: null, name: null };
  }

  private markElementPage(elementId: number) {
    this.db.prepare('UPDATE pages SET content_changed = 1 WHERE id = (SELECT page_id FROM content_elements WHERE id = ?)').run(elementId);
  }

  deleteElement(elementId: number, lang: string) {
    const res = this.db.prepare('DELETE FROM element_translations WHERE element_id = ? AND lang = ?').run(elementId, lang);
    if (res.changes) this.markElementPage(elementId);
  }
}
