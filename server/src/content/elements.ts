import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { badRequest, notFound } from '../lib/errors';
import type { ElementRecord, ElementSettings } from '../core/types';

interface Row {
  id: number;
  page_id: number;
  type_key: string;
  sorting: number;
  data: string;
  hidden: number;
  settings: string;
  created_at: string;
  updated_at: string;
}

const toElement = (r: Row): ElementRecord => ({
  id: r.id,
  pageId: r.page_id,
  type: r.type_key,
  sorting: r.sorting,
  data: parseJson<Record<string, unknown>>(r.data, {}),
  hidden: !!r.hidden,
  settings: parseJson<ElementSettings>(r.settings, {}),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class ElementService {
  constructor(private readonly db: DB) {}

  forPage(pageId: number, includeHidden = true): ElementRecord[] {
    const sql = includeHidden
      ? 'SELECT * FROM content_elements WHERE page_id = ? ORDER BY sorting, id'
      : 'SELECT * FROM content_elements WHERE page_id = ? AND hidden = 0 ORDER BY sorting, id';
    return (this.db.prepare(sql).all(pageId) as Row[]).map(toElement);
  }

  get(id: number): ElementRecord | null {
    const row = this.db.prepare('SELECT * FROM content_elements WHERE id = ?').get(id) as Row | undefined;
    return row ? toElement(row) : null;
  }

  require(id: number): ElementRecord {
    const el = this.get(id);
    if (!el) throw notFound('Element nicht gefunden.');
    return el;
  }

  private ids(pageId: number, exclude?: number): number[] {
    return (
      this.db
        .prepare('SELECT id FROM content_elements WHERE page_id = ? AND id IS NOT ? ORDER BY sorting, id')
        .all(pageId, exclude ?? null) as { id: number }[]
    ).map((r) => r.id);
  }

  private resequence(ids: number[]) {
    const stmt = this.db.prepare('UPDATE content_elements SET sorting = ? WHERE id = ?');
    ids.forEach((id, i) => stmt.run(i, id));
  }

  create(pageId: number, type: string, data: Record<string, unknown>, index: number | undefined, userId: number | null) {
    return this.db.transaction(() => {
      const ts = now();
      const res = this.db
        .prepare(
          `INSERT INTO content_elements (page_id, type_key, sorting, data, hidden, created_by, updated_by, created_at, updated_at)
           VALUES (?, ?, 0, ?, 0, ?, ?, ?, ?)`,
        )
        .run(pageId, type, JSON.stringify(data), userId, userId, ts, ts);
      const id = Number(res.lastInsertRowid);
      const ids = this.ids(pageId, id);
      ids.splice(Math.min(Math.max(index ?? ids.length, 0), ids.length), 0, id);
      this.resequence(ids);
      return this.get(id)!;
    })();
  }

  update(id: number, patch: { data?: Record<string, unknown>; hidden?: boolean; settings?: ElementSettings }, userId: number | null) {
    const el = this.require(id);
    this.db
      .prepare('UPDATE content_elements SET data = ?, hidden = ?, settings = ?, updated_by = ?, updated_at = ? WHERE id = ?')
      .run(
        JSON.stringify(patch.data ?? el.data),
        (patch.hidden ?? el.hidden) ? 1 : 0,
        JSON.stringify(patch.settings ?? el.settings),
        userId,
        now(),
        id,
      );
    this.touchPage(el.pageId, userId);
    return this.get(id)!;
  }

  move(id: number, pageId: number, index: number, userId: number | null) {
    return this.db.transaction(() => {
      const el = this.require(id);
      if (!this.db.prepare('SELECT 1 FROM pages WHERE id = ?').get(pageId)) throw badRequest('Zielseite existiert nicht.');
      const ids = this.ids(pageId, id);
      ids.splice(Math.min(Math.max(index, 0), ids.length), 0, id);
      // Position ist kein Inhalt: updated_at bleibt, sonst meldet die Konfliktprüfung danach fälschlich „inzwischen geändert“
      this.db.prepare('UPDATE content_elements SET page_id = ? WHERE id = ?').run(pageId, id);
      this.resequence(ids);
      if (el.pageId !== pageId) this.resequence(this.ids(el.pageId));
      this.touchPage(pageId, userId);
      return this.get(id)!;
    })();
  }

  delete(id: number, userId: number | null) {
    return this.db.transaction(() => {
      const el = this.require(id);
      this.db.prepare('DELETE FROM content_elements WHERE id = ?').run(id);
      this.resequence(this.ids(el.pageId));
      this.touchPage(el.pageId, userId);
      return el;
    })();
  }

  /** Seite als geändert markieren – die Arbeitskopie weicht jetzt von der Live-Version ab */
  private touchPage(pageId: number, userId: number | null) {
    this.db.prepare('UPDATE pages SET updated_at = ?, updated_by = ?, content_changed = 1 WHERE id = ?').run(now(), userId, pageId);
  }

  /** Wer hat ein Element zuletzt gespeichert? (für Konfliktmeldungen) */
  lastEditor(id: number): { id: number | null; name: string | null } {
    const row = this.db
      .prepare('SELECT e.updated_by AS id, u.name FROM content_elements e LEFT JOIN users u ON u.id = e.updated_by WHERE e.id = ?')
      .get(id) as { id: number | null; name: string | null } | undefined;
    return { id: row?.id ?? null, name: row?.name ?? null };
  }
}
