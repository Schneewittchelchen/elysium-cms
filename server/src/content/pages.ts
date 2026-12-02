import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { badRequest, conflict, notFound } from '../lib/errors';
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
  const resolve = (p: PageRecord, guard: number): string => {
    const hit = cache.get(p.id);
    if (hit !== undefined) return hit;
    let result: string;
    if (p.isHome) result = '/';
    else {
      const parent = p.parentId != null ? byId.get(p.parentId) : undefined;
      const base = parent && guard < 100 ? resolve(parent, guard + 1) : '/';
      result = `${base === '/' ? '' : base}/${slugOf(p)}`;
    }
    cache.set(p.id, result);
    return result;
  };
  for (const p of pages) resolve(p, 0);
  return cache;
}

export interface CreatePageInput {
  parentId: number | null;
  title: string;
  slug?: string;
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
  assertPathsValid(affectedIds: number[]) {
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
      this.assertPathsValid([id]);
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
      this.db.prepare('DELETE FROM pages WHERE id = ?').run(id);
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
          kind: src.kind,
          index: siblings.indexOf(id) + 1,
        },
        userId,
      );
      this.db
        .prepare('UPDATE pages SET meta = ?, hidden_in_nav = ?, environments = ? WHERE id = ?')
        .run(JSON.stringify(src.meta), src.hiddenInNav ? 1 : 0, JSON.stringify(src.environments), copy.id);
      const ts = now();
      this.db
        .prepare(
          `INSERT INTO content_elements (page_id, type_key, sorting, data, hidden, settings, created_by, updated_by, created_at, updated_at)
           SELECT ?, type_key, sorting, data, hidden, settings, ?, ?, ?, ? FROM content_elements WHERE page_id = ? ORDER BY sorting`,
        )
        .run(copy.id, userId, userId, ts, ts, id);
      return this.get(copy.id)!;
    })();
  }
}
