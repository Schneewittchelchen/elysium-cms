import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { HttpError, badRequest, conflict, notFound } from '../lib/errors';
import { slugify } from '../lib/text';
import type { PageKind, PageMeta, PageRecord, PageStatus } from '../core/types';


interface Row {
  id: number;
  parent_id: number | null;
  sorting: number;
  title: string;
  slug: string;
  kind: string;
  status: string;
  hidden_in_nav: number;
  is_home: number;
  meta: string;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  publish_at: string | null;
  unpublish_at: string | null;
  environments: string | null;
  live_version_id: number | null;
  content_changed: number;
}

export const toPage = (r: Row): PageRecord => ({
  id: r.id,
  parentId: r.parent_id,
  sorting: r.sorting,
  title: r.title,
  slug: r.slug,
  kind: r.kind as PageKind,
  status: r.status as PageStatus,
  hiddenInNav: !!r.hidden_in_nav,
  isHome: !!r.is_home,
  meta: parseJson<PageMeta>(r.meta, {}),
  createdBy: r.created_by,
  updatedBy: r.updated_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  publishedAt: r.published_at,
  publishAt: r.publish_at,
  unpublishAt: r.unpublish_at,
  environments: parseJson<string[]>(r.environments, []),
  liveVersionId: r.live_version_id ?? null,
  // Nie veröffentlichte Seiten haben keinen Unterschied zu „live“
  contentChanged: !!r.content_changed && r.live_version_id != null,
});

/**
 * Pfade aus dem Baum berechnen.
 * Die Startseite ist „/“; ihre Unterseiten hängen direkt darunter (wie eine TYPO3-Site-Root).
 */
export function computePaths(pages: PageRecord[], slugOf: (p: PageRecord) => string = (p) => p.slug): Map<number, string> {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const cache = new Map<number, string>();
  // Ohne Rekursion und ohne Tiefengrenze: Ein abgeschnittener Pfad („/impressum“ statt „/bereich/…/impressum“)
  // ließe Seiten aus einem Teilbaum unter fremden Adressen erscheinen.
  for (const start of pages) {
    const chain: PageRecord[] = [];
    const seen = new Set<number>();
    let base = '/';
    let cursor: PageRecord | undefined = start;
    while (cursor) {
      const hit = cache.get(cursor.id);
      if (hit !== undefined) {
        base = hit;
        break;
      }
      if (cursor.isHome) {
        cache.set(cursor.id, '/');
        break;
      }
      if (seen.has(cursor.id)) break; // Schleife in den Daten
      seen.add(cursor.id);
      chain.push(cursor);
      cursor = cursor.parentId != null ? byId.get(cursor.parentId) : undefined;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      base = `${base === '/' ? '' : base}/${slugOf(chain[i]!)}`;
      cache.set(chain[i]!.id, base);
    }
  }
  return cache;
}

const TOO_DEEP = 'So tief lässt sich der Seitenbaum nicht verschachteln.';
/** So tief darf der Seitenbaum höchstens verschachtelt sein */
export const MAX_PAGE_DEPTH = 60;

export interface CreatePageInput {
  parentId: number | null;
  title: string;
  slug?: string;
  /** `slug` ist nur ein Vorschlag: Ist sein Pfad (auch in einer Übersetzung) belegt, weicht er aus („…-2“) */
  slugIsSuggestion?: boolean;
  kind: PageKind;
  index?: number;
}

export interface UpdatePageInput {
  title?: string;
  slug?: string;
  kind?: PageKind;
  status?: PageStatus;
  hiddenInNav?: boolean;
  isHome?: boolean;
  meta?: PageMeta;
  publishAt?: string | null;
  unpublishAt?: string | null;
  environments?: string[];
}

export class PageService {
  constructor(private readonly db: DB) {}

  all(): PageRecord[] {
    return (this.db.prepare('SELECT * FROM pages ORDER BY parent_id, sorting, id').all() as Row[]).map(toPage);
  }

  get(id: number): PageRecord | null {
    const row = this.db.prepare('SELECT * FROM pages WHERE id = ?').get(id) as Row | undefined;
    return row ? toPage(row) : null;
  }

  require(id: number): PageRecord {
    const page = this.get(id);
    if (!page) throw notFound('Seite nicht gefunden.');
    return page;
  }

  exists(id: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM pages WHERE id = ?').get(id);
  }

  paths(): Map<number, string> {
    return computePaths(this.all());
  }

  pathOf(id: number): string {
    return this.paths().get(id) ?? '/';
  }

  /** Liegt die Seite in einem der Teilbäume? (null = keine Einschränkung) */
  isWithin(id: number, mounts: number[] | null): boolean {
    if (mounts === null) return true;
    const allowed = new Set(mounts);
    let cursor = this.get(id);
    for (let guard = 0; cursor && guard < 200; guard++) {
      if (allowed.has(cursor.id)) return true;
      cursor = cursor.parentId != null ? this.get(cursor.parentId) : null;
    }
    return false;
  }

  /** Ebene einer Seite (oberste Ebene = 1) */
  depthOf(id: number): number {
    const row = this.db
      .prepare(
        `WITH RECURSIVE up(id, d) AS (SELECT ?, 1 UNION ALL SELECT p.parent_id, up.d + 1 FROM pages p JOIN up ON p.id = up.id WHERE p.parent_id IS NOT NULL AND up.d < 500)
         SELECT MAX(d) AS d FROM up`,
      )
      .get(id) as { d: number };
    return row.d;
  }

  /** Anzahl der Ebenen eines Teilbaums (Seite ohne Unterseiten = 1) */
  private heightOf(id: number): number {
    const row = this.db
      .prepare(
        `WITH RECURSIVE down(id, d) AS (SELECT ?, 1 UNION ALL SELECT p.id, down.d + 1 FROM pages p JOIN down ON p.parent_id = down.id WHERE down.d < 500)
         SELECT MAX(d) AS d FROM down`,
      )
      .get(id) as { d: number };
    return row.d;
  }

  /** IDs der Seite und aller Nachfahren. */
  subtreeIds(id: number): number[] {
    const rows = this.db
      .prepare(
        `WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT p.id FROM pages p JOIN t ON p.parent_id = t.id) SELECT id FROM t`,
      )
      .all(id) as { id: number }[];
    return rows.map((r) => r.id);
  }

  private siblingIds(parentId: number | null, excludeId?: number): number[] {
    const rows = this.db
      .prepare('SELECT id FROM pages WHERE parent_id IS ? AND id IS NOT ? ORDER BY sorting, id')
      .all(parentId, excludeId ?? null) as { id: number }[];
    return rows.map((r) => r.id);
  }

  private resequence(ids: number[]) {
    const stmt = this.db.prepare('UPDATE pages SET sorting = ? WHERE id = ?');
    ids.forEach((id, i) => stmt.run(i, id));
  }

  /** Prüft, ob die betroffenen Seiten eindeutige Pfade haben. */
  assertPathsValid(affectedIds: number[], opts: { languages?: boolean } = {}) {
    const pages = this.all();
    const paths = computePaths(pages);
    const affected = new Set(affectedIds);
    const owners = new Map<string, number>();
    for (const p of pages) {
      if (p.kind === 'folder' && !affected.has(p.id)) continue;
      const path = paths.get(p.id)!;
      const other = owners.get(path);
      if (other !== undefined && (affected.has(p.id) || affected.has(other))) {
        const otherTitle = pages.find((x) => x.id === other)?.title ?? other;
        throw conflict(`Der Pfad „${path}“ ist bereits von „${otherTitle}“ belegt.`, { path });
      }
      owners.set(path, p.id);
    }
    // Dieselbe Prüfung in den übrigen Sprachen (eine Seite ohne Übersetzung nutzt dort ihren Slug der Standardsprache)
    if (opts.languages !== false) this.languagePathCheck?.(affectedIds);
  }

  private languagePathCheck: ((affectedIds: number[]) => void) | null = null;
  /** Prüfung der Pfade in den übrigen Sprachen – setzt der Kontext, sobald die Übersetzungen bereitstehen */
  setLanguagePathCheck(fn: (affectedIds: number[]) => void) {
    this.languagePathCheck = fn;
  }

  freeSlug(parentId: number | null, base: string, excludeId?: number): string {
    const taken = new Set(
      (
        this.db.prepare('SELECT slug FROM pages WHERE parent_id IS ? AND id IS NOT ?').all(parentId, excludeId ?? null) as {
          slug: string;
        }[]
      ).map((r) => r.slug),
    );
    const root = base;
    if (!taken.has(root)) return root;
    for (let i = 2; i < 1000; i++) if (!taken.has(`${root}-${i}`)) return `${root}-${i}`;
    return `${root}-${Date.now()}`;
  }

  create(input: CreatePageInput, userId: number | null): PageRecord {
    return this.db.transaction(() => {
      if (input.parentId !== null && !this.exists(input.parentId)) throw badRequest('Übergeordnete Seite existiert nicht.');
      if (input.parentId !== null && this.depthOf(input.parentId) + 1 > MAX_PAGE_DEPTH) throw badRequest(TOO_DEEP);
      const slug = input.slug ?? this.freeSlug(input.parentId, slugify(input.title));
      const ts = now();
      const meta: PageMeta = input.kind === 'link' ? { linkUrl: '' } : {};
      const result = this.db
        .prepare(
          `INSERT INTO pages (parent_id, sorting, title, slug, kind, status, meta, created_by, updated_by, created_at, updated_at)
           VALUES (?, 0, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
        )
        .run(input.parentId, input.title, slug, input.kind, JSON.stringify(meta), userId, userId, ts, ts);
      const id = Number(result.lastInsertRowid);
      const siblings = this.siblingIds(input.parentId, id);
      const index = Math.min(Math.max(input.index ?? siblings.length, 0), siblings.length);
      siblings.splice(index, 0, id);
      this.resequence(siblings);
      // Ein automatisch vergebener (oder nur vorgeschlagener) Slug, dessen Pfad – auch in einer Übersetzung – schon belegt ist,
      // weicht aus: „team“ → „team-2“. Einen ausdrücklich gewählten Slug lehnt die Prüfung dagegen mit 409 ab.
      for (let n = 2; ; n++) {
        try {
          this.assertPathsValid([id]);
          break;
        } catch (err) {
          if ((input.slug !== undefined && !input.slugIsSuggestion) || n > 30 || !(err instanceof HttpError) || err.statusCode !== 409) throw err;
          this.db.prepare('UPDATE pages SET slug = ? WHERE id = ?').run(this.freeSlug(input.parentId, `${slug}-${n}`, id), id);
        }
      }
      return this.get(id)!;
    })();
  }

  update(id: number, input: UpdatePageInput, userId: number | null): PageRecord {
    return this.db.transaction(() => {
      const page = this.require(id);
      const next = {
        title: input.title ?? page.title,
        slug: input.slug ?? page.slug,
        kind: input.kind ?? page.kind,
        status: input.status ?? page.status,
        hiddenInNav: input.hiddenInNav ?? page.hiddenInNav,
        isHome: input.isHome ?? page.isHome,
        meta: input.meta ?? page.meta,
        publishAt: input.publishAt === undefined ? page.publishAt : input.publishAt,
        unpublishAt: input.unpublishAt === undefined ? page.unpublishAt : input.unpublishAt,
        environments: input.environments ?? page.environments,
      };
      if (next.isHome && next.kind !== 'page') throw badRequest('Nur normale Seiten können Startseite sein.');
      const publishedAt =
        next.status === 'published' && page.status !== 'published' ? now() : next.status === 'draft' ? null : page.publishedAt;
      if (next.isHome && !page.isHome) this.db.prepare('UPDATE pages SET is_home = 0 WHERE is_home = 1').run();
      this.db
        .prepare(
          `UPDATE pages SET title = ?, slug = ?, kind = ?, status = ?, hidden_in_nav = ?, is_home = ?, meta = ?,
             published_at = ?, publish_at = ?, unpublish_at = ?, environments = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          next.title,
          next.slug,
          next.kind,
          next.status,
          next.hiddenInNav ? 1 : 0,
          next.isHome ? 1 : 0,
          JSON.stringify(next.meta),
          publishedAt,
          next.publishAt,
          next.unpublishAt,
          JSON.stringify(next.environments),
          userId,
          now(),
          id,
        );
      if (next.slug !== page.slug || next.isHome !== page.isHome || next.kind !== page.kind) {
        // Eine neue Startseite verändert die Pfade aller Seiten.
        this.assertPathsValid(next.isHome !== page.isHome ? this.all().map((p) => p.id) : this.subtreeIds(id));
      }
      return this.get(id)!;
    })();
  }

  /** Verschiebt eine Seite an `index` unter `parentId` (null = oberste Ebene). */
  move(id: number, parentId: number | null, index: number, userId: number | null): PageRecord {
    return this.db.transaction(() => {
      const page = this.require(id);
      if (parentId !== null) {
        if (!this.exists(parentId)) throw badRequest('Ziel existiert nicht.');
        if (this.subtreeIds(id).includes(parentId)) {
          throw badRequest('Eine Seite kann nicht in sich selbst oder ihre Unterseiten verschoben werden.');
        }
        if (page.parentId !== parentId && this.depthOf(parentId) + this.heightOf(id) > MAX_PAGE_DEPTH) throw badRequest(TOO_DEEP);
      }
      const siblings = this.siblingIds(parentId, id);
      const at = Math.min(Math.max(index, 0), siblings.length);
      siblings.splice(at, 0, id);
      // Anderer Zweig: Slug dort eindeutig machen („team“ → „team-2“), statt das Verschieben scheitern zu lassen
      const slug = page.parentId !== parentId ? this.freeSlug(parentId, page.slug, id) : page.slug;
      this.db.prepare('UPDATE pages SET parent_id = ?, slug = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(parentId, slug, userId, now(), id);
      this.resequence(siblings);
      if (page.parentId !== parentId) {
        this.resequence(this.siblingIds(page.parentId));
        this.assertPathsValid(this.subtreeIds(id));
      }
      return this.get(id)!;
    })();
  }

  delete(id: number): PageRecord[] {
    return this.db.transaction(() => {
      const page = this.require(id);
      const ids = this.subtreeIds(id);
      const removed = ids.map((x) => this.get(x)!).filter(Boolean);
      // Von unten nach oben: MySQL löst höchstens 15 Ebenen auf einmal auf
      const remove = this.db.prepare('DELETE FROM pages WHERE id = ?');
      for (const x of [...ids].reverse()) remove.run(x);
      this.resequence(this.siblingIds(page.parentId));
      return removed;
    })();
  }

  duplicate(id: number, userId: number | null): PageRecord {
    return this.db.transaction(() => {
      const src = this.require(id);
      const siblings = this.siblingIds(src.parentId);
      const copy = this.create(
        {
          parentId: src.parentId,
          title: `${src.title} (Kopie)`,
          slug: this.freeSlug(src.parentId, `${src.slug}-kopie`),
          slugIsSuggestion: true,
          kind: src.kind,
          index: siblings.indexOf(id) + 1,
        },
        userId,
      );
      this.db
        .prepare('UPDATE pages SET meta = ?, hidden_in_nav = ?, environments = ? WHERE id = ?')
        .run(JSON.stringify(src.meta), src.hiddenInNav ? 1 : 0, JSON.stringify(src.environments), copy.id);
      const ts = now();
      const sources = this.db.prepare('SELECT id FROM content_elements WHERE page_id = ? ORDER BY sorting, id').all(id) as { id: number }[];
      const copyElement = this.db.prepare(
        `INSERT INTO content_elements (page_id, type_key, sorting, data, hidden, settings, created_by, updated_by, created_at, updated_at)
         SELECT ?, type_key, sorting, data, hidden, settings, ?, ?, ?, ? FROM content_elements WHERE id = ?`,
      );
      // Übersetzungen der Elemente ziehen mit (samt Ausgangsstand – das Original ist ja dasselbe)
      const copyTranslations = this.db.prepare(
        `INSERT INTO element_translations (element_id, lang, data, source_hash, updated_by, updated_at)
         SELECT ?, lang, data, source_hash, ?, ? FROM element_translations WHERE element_id = ?`,
      );
      for (const src of sources) {
        const newId = Number(copyElement.run(copy.id, userId, userId, ts, ts, src.id).lastInsertRowid);
        copyTranslations.run(newId, userId, ts, src.id);
      }
      // Übersetzungen der Seite: als Entwurf und mit eigener Adresse, damit die Kopie nicht neben dem Original online geht
      const translations = this.db.prepare('SELECT lang, title, slug, meta FROM page_translations WHERE page_id = ?').all(id) as { lang: string; title: string; slug: string; meta: string }[];
      const insertTranslation = this.db.prepare(
        "INSERT INTO page_translations (page_id, lang, title, slug, meta, status, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)",
      );
      const setSlug = this.db.prepare('UPDATE page_translations SET slug = ? WHERE page_id = ? AND lang = ?');
      for (const t of translations) {
        const base = `${t.slug.slice(0, 68)}-kopie`;
        insertTranslation.run(copy.id, t.lang, `${t.title} (Kopie)`.slice(0, 200), base, t.meta, userId, ts);
        for (let n = 2; ; n++) {
          try {
            this.languagePathCheck?.([copy.id]);
            break;
          } catch (err) {
            if (n > 30 || !(err instanceof HttpError) || err.statusCode !== 409) throw err;
            setSlug.run(`${base}-${n}`, copy.id, t.lang);
          }
        }
      }
      return this.get(copy.id)!;
    })();
  }
}
