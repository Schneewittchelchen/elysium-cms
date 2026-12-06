import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { badRequest, conflict, notFound } from '../lib/errors';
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

const MAX_ELEMENTS_PER_PAGE = 1000;

/** Rohzeilen eines Elements und seiner Übersetzungen (siehe ElementService.snapshot) */
export interface ElementSnapshot {
  row: Record<string, unknown>;
  translations: Record<string, unknown>[];
}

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

  /**
   * Obergrenze pro Seite. Schützt Abfragen, die alle Elemente einer Seite auf einmal nennen (SQLite erlaubt
   * höchstens 32.766 Platzhalter) – und keine echte Seite kommt auch nur in die Nähe.
   */
  private assertRoom(pageId: number, adding: number) {
    const count = (this.db.prepare('SELECT COUNT(*) AS c FROM content_elements WHERE page_id = ?').get(pageId) as { c: number }).c;
    if (count + adding > MAX_ELEMENTS_PER_PAGE) throw conflict(`Eine Seite kann höchstens ${MAX_ELEMENTS_PER_PAGE} Elemente haben.`);
  }

  create(pageId: number, type: string, data: Record<string, unknown>, index: number | undefined, userId: number | null) {
    return this.db.transaction(() => {
      this.assertRoom(pageId, 1);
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
      this.touchPage(pageId, userId); // ein neues Element ist eine Änderung am Arbeitsstand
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

  /**
   * Elemente (auch von anderen Seiten) als Kopie einfügen – inkl. Einstellungen, Sichtbarkeit und Übersetzungen.
   * Reihenfolge wie übergeben, ab Position `index` (Standard: ans Ende).
   */
  copy(sourceIds: number[], pageId: number, index: number | undefined, userId: number | null): ElementRecord[] {
    return this.db.transaction(() => {
      this.assertRoom(pageId, sourceIds.length);
      const ts = now();
      const insert = this.db.prepare(
        `INSERT INTO content_elements (page_id, type_key, sorting, data, hidden, settings, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const copyTr = this.db.prepare(
        'INSERT INTO element_translations (element_id, lang, data, updated_by, updated_at) SELECT ?, lang, data, ?, ? FROM element_translations WHERE element_id = ?',
      );
      const created: number[] = [];
      for (const srcId of sourceIds) {
        const src = this.require(srcId);
        const id = Number(insert.run(pageId, src.type, JSON.stringify(src.data), src.hidden ? 1 : 0, JSON.stringify(src.settings), userId, userId, ts, ts).lastInsertRowid);
        copyTr.run(id, userId, ts, srcId);
        created.push(id);
      }
      const ids = this.ids(pageId).filter((x) => !created.includes(x));
      ids.splice(Math.min(Math.max(index ?? ids.length, 0), ids.length), 0, ...created);
      this.resequence(ids);
      this.touchPage(pageId, userId);
      return created.map((id) => this.get(id)!);
    })();
  }

  /** Mehrere neue Elemente an einer Stelle anlegen – mit Einstellungen und Sichtbarkeit (Vorlagen, globale Blöcke) */
  insertMany(
    pageId: number,
    items: { type: string; data: Record<string, unknown>; hidden: boolean; settings: ElementSettings }[],
    index: number | undefined,
    userId: number | null,
  ): ElementRecord[] {
    return this.db.transaction(() => {
      this.assertRoom(pageId, items.length);
      const ts = now();
      const insert = this.db.prepare(
        `INSERT INTO content_elements (page_id, type_key, sorting, data, hidden, settings, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const created = items.map((it) => Number(insert.run(pageId, it.type, JSON.stringify(it.data), it.hidden ? 1 : 0, JSON.stringify(it.settings ?? {}), userId, userId, ts, ts).lastInsertRowid));
      const ids = this.ids(pageId).filter((x) => !created.includes(x));
      ids.splice(Math.min(Math.max(index ?? ids.length, 0), ids.length), 0, ...created);
      this.resequence(ids);
      this.touchPage(pageId, userId);
      return created.map((id) => this.get(id)!);
    })();
  }

  move(id: number, pageId: number, index: number, userId: number | null) {
    return this.db.transaction(() => {
      const el = this.require(id);
      if (!this.db.prepare('SELECT 1 FROM pages WHERE id = ?').get(pageId)) throw badRequest('Zielseite existiert nicht.');
      if (el.pageId !== pageId) this.assertRoom(pageId, 1);
      const ids = this.ids(pageId, id);
      ids.splice(Math.min(Math.max(index, 0), ids.length), 0, id);
      // Position ist kein Inhalt: updated_at bleibt, sonst meldet die Konfliktprüfung danach fälschlich „inzwischen geändert“
      this.db.prepare('UPDATE content_elements SET page_id = ? WHERE id = ?').run(pageId, id);
      this.resequence(ids);
      if (el.pageId !== pageId) {
        this.resequence(this.ids(el.pageId));
        // Auch die Herkunftsseite hat sich geändert – sonst bliebe das Element dort live, ohne dass es jemand merkt
        this.touchPage(el.pageId, userId);
      }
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

  /** Vollständiger Stand eines Elements samt Übersetzungen – zum späteren Wiederherstellen mit derselben ID */
  snapshot(id: number): ElementSnapshot {
    const row = this.db.prepare('SELECT * FROM content_elements WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) throw notFound('Element nicht gefunden.');
    return { row, translations: this.db.prepare('SELECT * FROM element_translations WHERE element_id = ?').all(id) as Record<string, unknown>[] };
  }

  /** Holt ein gelöschtes Element aus seinem Stand zurück – mit der früheren ID und an der früheren Stelle der Seite */
  restore(snap: ElementSnapshot, userId: number | null): ElementRecord {
    return this.db.transaction(() => {
      const id = Number(snap.row.id);
      const pageId = Number(snap.row.page_id);
      if (this.get(id)) throw conflict('Dieses Element existiert bereits wieder.');
      if (!this.db.prepare('SELECT 1 FROM pages WHERE id = ?').get(pageId)) throw badRequest('Die Seite dieses Elements gibt es nicht mehr.');
      this.assertRoom(pageId, 1);
      const insert = (table: string, row: Record<string, unknown>) => {
        const known = new Set((this.db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[]).map((c) => c.name));
        const keys = Object.keys(row).filter((k) => known.has(k));
        // Benutzer, die es nicht mehr gibt, hinterlassen eine leere Angabe statt eines Fehlers
        const value = (k: string) => ((k === 'created_by' || k === 'updated_by') && row[k] != null && !this.db.prepare('SELECT 1 FROM users WHERE id = ?').get(row[k]) ? null : row[k]);
        this.db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map(value));
      };
      insert('content_elements', snap.row);
      for (const t of snap.translations) insert('element_translations', t);
      // Bei gleicher Position steht das zurückgeholte Element vor dem, das inzwischen nachgerückt ist
      this.resequence(
        (this.db.prepare('SELECT id FROM content_elements WHERE page_id = ? ORDER BY sorting, id = ? DESC, id').all(pageId, id) as { id: number }[]).map((r) => r.id),
      );
      this.touchPage(pageId, userId);
      return this.get(id)!;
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
