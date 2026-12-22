import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { notFound } from '../lib/errors';
import type { ElementSettings } from '../core/types';
import { snapshotOf } from './versions';

/**
 * Vorlagen & globale Blöcke
 *
 * **Vorlage** – ein gespeicherter Stand von Elementen (eines oder eine ganze Seite). Beim Einfügen entstehen daraus
 * eigenständige Kopien; die Vorlage selbst bleibt unberührt.
 *
 * **Globaler Block** – ein Inhalt, der an *einer* Stelle gepflegt wird und auf beliebig vielen Seiten erscheint
 * (z. B. ein Kontakt-Band). Auf der Seite steht dafür ein normales Element, das in seinen Einstellungen auf den Block
 * zeigt (`settings.blockId`). Die Auslieferung nimmt Typ und Inhalt dann vom Block – auch in eingefrorenen Versionen,
 * sonst wäre der Block nicht überall aktuell. Die Elemente der Arbeitskopie bekommen den Inhalt zusätzlich
 * hineingeschrieben: So stimmen Suche, Verwendungsnachweis und Qualitätssicherung, und nach dem Lösen bleibt der Inhalt stehen.
 */

export interface TemplateElement {
  type: string;
  data: Record<string, unknown>;
  hidden: boolean;
  settings: ElementSettings;
  translations: Record<string, Record<string, unknown>>;
}

export interface TemplateInfo {
  id: number;
  name: string;
  /** 'element' = einzelne Elemente, 'page' = Inhalt einer ganzen Seite */
  kind: 'element' | 'page';
  /** Typen der enthaltenen Elemente, in Reihenfolge */
  types: string[];
  createdAt: string;
  createdBy: string | null;
  /** Wer sie gespeichert hat (für Umbenennen/Löschen) */
  createdById: number | null;
  /** Seite, aus der sie stammt (null = vor 0.6.1 gespeichert) – für Seitenbereiche */
  sourcePageId: number | null;
  /** Beim Speichern festgehalten: von jemandem ohne Seitenbereich → für alle (null = vor 0.6.1 gespeichert) */
  shared: boolean | null;
}

export interface BlockRecord {
  id: number;
  name: string;
  type: string;
  data: Record<string, unknown>;
  /** Übersetzte Inhalte je Sprache */
  translations: Record<string, Record<string, unknown>>;
  createdAt: string;
  updatedAt: string;
}

interface TemplateRow {
  id: number;
  name: string;
  kind: string;
  elements: string;
  created_at: string;
  created_by: number | null;
  created_by_name: string | null;
  source_page_id: number | null;
  shared: number | null;
}

interface BlockRow {
  id: number;
  name: string;
  type_key: string;
  data: string;
  translations: string;
  created_at: string;
  updated_at: string;
}

const toBlock = (r: BlockRow): BlockRecord => ({
  id: r.id,
  name: r.name,
  type: r.type_key,
  data: parseJson<Record<string, unknown>>(r.data, {}),
  translations: parseJson<Record<string, Record<string, unknown>>>(r.translations, {}),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class LibraryService {
  constructor(private readonly db: DB) {}

  // ---------------------------------------------------------------- Vorlagen

  private toInfo(r: TemplateRow): TemplateInfo {
    return {
      id: r.id,
      name: r.name,
      kind: r.kind === 'page' ? 'page' : 'element',
      types: parseJson<TemplateElement[]>(r.elements, []).map((e) => e.type),
      createdAt: r.created_at,
      createdBy: r.created_by_name,
      createdById: r.created_by,
      sourcePageId: r.source_page_id,
      shared: r.shared === null ? null : !!r.shared,
    };
  }

  templates(): TemplateInfo[] {
    const rows = this.db
      .prepare('SELECT t.id, t.name, t.kind, t.elements, t.created_at, t.created_by, t.source_page_id, t.shared, u.name AS created_by_name FROM templates t LEFT JOIN users u ON u.id = t.created_by ORDER BY t.name COLLATE NOCASE, t.id')
      .all() as TemplateRow[];
    return rows.map((r) => this.toInfo(r));
  }

  template(id: number): TemplateInfo & { elements: TemplateElement[] } {
    const row = this.db
      .prepare('SELECT t.id, t.name, t.kind, t.elements, t.created_at, t.created_by, t.source_page_id, t.shared, u.name AS created_by_name FROM templates t LEFT JOIN users u ON u.id = t.created_by WHERE t.id = ?')
      .get(id) as TemplateRow | undefined;
    if (!row) throw notFound('Vorlage nicht gefunden.');
    return { ...this.toInfo(row), elements: parseJson<TemplateElement[]>(row.elements, []) };
  }

  /** Elemente einer Seite, wie sie in eine Vorlage wandern – alle oder nur die genannten, in der Reihenfolge der Seite */
  capture(pageId: number, ids?: number[]): TemplateElement[] {
    const wanted = ids ? new Set(ids) : null;
    return snapshotOf(this.db, pageId)
      .elements.filter((e) => !wanted || wanted.has(e.id))
      .map((e) => ({ type: e.type, data: e.data, hidden: e.hidden, settings: e.settings ?? {}, translations: e.translations ?? {} }));
  }

  createTemplate(
    name: string,
    kind: 'element' | 'page',
    elements: TemplateElement[],
    userId: number | null,
    sourcePageId: number | null = null,
    shared = false,
  ): TemplateInfo {
    const res = this.db
      .prepare('INSERT INTO templates (name, kind, elements, created_by, created_at, source_page_id, shared) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(name, kind, JSON.stringify(elements), userId, now(), sourcePageId, shared ? 1 : 0);
    return this.template(Number(res.lastInsertRowid));
  }

  renameTemplate(id: number, name: string): TemplateInfo {
    this.template(id);
    this.db.prepare('UPDATE templates SET name = ? WHERE id = ?').run(name, id);
    return this.template(id);
  }

  deleteTemplate(id: number) {
    const t = this.template(id);
    this.db.prepare('DELETE FROM templates WHERE id = ?').run(id);
    return t;
  }

  // ---------------------------------------------------------------- Globale Blöcke

  private readonly blockStmt = () => this.db.prepare('SELECT * FROM blocks WHERE id = ?');

  blocks(): BlockRecord[] {
    return (this.db.prepare('SELECT * FROM blocks ORDER BY name COLLATE NOCASE, id').all() as BlockRow[]).map(toBlock);
  }

  block(id: number): BlockRecord | null {
    const row = this.blockStmt().get(id) as BlockRow | undefined;
    return row ? toBlock(row) : null;
  }

  requireBlock(id: number): BlockRecord {
    const b = this.block(id);
    if (!b) throw notFound('Globaler Block nicht gefunden.');
    return b;
  }

  /** Elemente der Arbeitskopie, die auf diesen Block zeigen */
  usage(id: number): { elementId: number; pageId: number }[] {
    return this.db
      .prepare("SELECT id AS elementId, page_id AS pageId FROM content_elements WHERE json_extract(settings, '$.blockId') = ? ORDER BY page_id, sorting")
      .all(id) as { elementId: number; pageId: number }[];
  }

  /** Wie oft jeder Block verwendet wird (Seiten, nicht Elemente) */
  usageCounts(): Map<number, number[]> {
    const rows = this.db
      .prepare("SELECT DISTINCT json_extract(settings, '$.blockId') AS block, page_id FROM content_elements WHERE json_extract(settings, '$.blockId') IS NOT NULL")
      .all() as { block: number; page_id: number }[];
    const out = new Map<number, number[]>();
    for (const r of rows) out.set(r.block, [...(out.get(r.block) ?? []), r.page_id]);
    return out;
  }

  /**
   * Seiten, deren *Live-Version* auf Blöcke zeigt: Block → Seiten. Die Auslieferung nimmt den Inhalt auch dort vom
   * Block – eine Seite kann ihn also noch live zeigen, obwohl er in der Arbeitskopie schon entfernt ist.
   */
  liveUsage(blockId?: number): Map<number, number[]> {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT json_extract(e.value, '$.settings.blockId') AS block, p.id AS page_id
           FROM pages p JOIN page_versions v ON v.id = p.live_version_id, json_each(v.snapshot, '$.elements') e
          WHERE json_extract(e.value, '$.settings.blockId') IS NOT NULL ${blockId === undefined ? '' : "AND json_extract(e.value, '$.settings.blockId') = ?"}`,
      )
      .all(...(blockId === undefined ? [] : [blockId])) as { block: number; page_id: number }[];
    const out = new Map<number, number[]>();
    for (const r of rows) out.set(r.block, [...(out.get(r.block) ?? []), r.page_id]);
    return out;
  }

  /**
   * Seiten im Papierkorb, die auf Blöcke zeigen: Block → Seiten, jeweils mit ihren Vorfahren im Papierkorb (`ids`, die Seite
   * selbst zuerst) und der Seite, unter der sie hingen. Ihr Inhalt ist nicht frei, nur weil die Seite gelöscht ist.
   */
  trashedUsage(): Map<number, { ids: number[]; parentId: number | null }[]> {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT t.id AS trash_id, json_extract(json_extract(e.value, '$.settings'), '$.blockId') AS block, json_extract(e.value, '$.page_id') AS page_id
           FROM trash t, json_each(t.payload, '$.tables.content_elements') e
          WHERE t.kind = 'page' AND json_extract(json_extract(e.value, '$.settings'), '$.blockId') IS NOT NULL`,
      )
      .all() as { trash_id: number; block: number; page_id: number }[];
    const out = new Map<number, { ids: number[]; parentId: number | null }[]>();
    const parents = new Map<number, Map<number, number | null>>();
    for (const r of rows) {
      let tree = parents.get(r.trash_id);
      if (!tree) {
        const pages = this.db
          .prepare(`SELECT json_extract(p.value, '$.id') AS id, json_extract(p.value, '$.parent_id') AS parent FROM trash t, json_each(t.payload, '$.tables.pages') p WHERE t.id = ?`)
          .all(r.trash_id) as { id: number; parent: number | null }[];
        parents.set(r.trash_id, (tree = new Map(pages.map((p) => [p.id, p.parent]))));
      }
      const ids: number[] = [];
      let cursor: number | null = r.page_id;
      while (cursor !== null && tree.has(cursor) && !ids.includes(cursor)) {
        ids.push(cursor);
        cursor = tree.get(cursor) ?? null;
      }
      out.set(r.block, [...(out.get(r.block) ?? []), { ids, parentId: cursor }]);
    }
    return out;
  }

  createBlock(name: string, type: string, data: Record<string, unknown>, translations: Record<string, Record<string, unknown>>, userId: number | null): BlockRecord {
    const ts = now();
    const res = this.db
      .prepare('INSERT INTO blocks (name, type_key, data, translations, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(name, type, JSON.stringify(data), JSON.stringify(translations), userId, userId, ts, ts);
    return this.requireBlock(Number(res.lastInsertRowid));
  }

  updateBlock(id: number, patch: { name?: string; data?: Record<string, unknown>; translations?: Record<string, Record<string, unknown>> }, userId: number | null): BlockRecord {
    return this.db.transaction(() => {
      const b = this.requireBlock(id);
      this.db
        .prepare('UPDATE blocks SET name = ?, data = ?, translations = ?, updated_by = ?, updated_at = ? WHERE id = ?')
        .run(patch.name ?? b.name, JSON.stringify(patch.data ?? b.data), JSON.stringify(patch.translations ?? b.translations), userId, now(), id);
      const next = this.requireBlock(id);
      for (const u of this.usage(id)) this.write(u.elementId, next);
      return next;
    })();
  }

  /** Block löschen: Die Elemente auf den Seiten bleiben mit dem letzten Inhalt stehen – als gewöhnliche Elemente */
  deleteBlock(id: number): BlockRecord {
    return this.db.transaction(() => {
      const b = this.requireBlock(id);
      for (const u of this.usage(id)) this.write(u.elementId, b);
      this.db.prepare("UPDATE content_elements SET settings = json_remove(settings, '$.blockId') WHERE json_extract(settings, '$.blockId') = ?").run(id);
      this.db.prepare('DELETE FROM blocks WHERE id = ?').run(id);
      return b;
    })();
  }

  /** Elemente einer Seite von einem Block lösen – ihr Inhalt bleibt, wie er ist */
  unlink(pageId: number, blockId: number) {
    this.db.prepare("UPDATE content_elements SET settings = json_remove(settings, '$.blockId') WHERE page_id = ? AND json_extract(settings, '$.blockId') = ?").run(pageId, blockId);
  }

  /** Nach dem Wiederherstellen einer Version: verknüpfte Elemente der Seite wieder auf den Stand ihrer Blöcke bringen */
  resync(pageId: number) {
    const rows = this.db
      .prepare("SELECT id, json_extract(settings, '$.blockId') AS block FROM content_elements WHERE page_id = ? AND json_extract(settings, '$.blockId') IS NOT NULL")
      .all(pageId) as { id: number; block: number }[];
    for (const r of rows) {
      const b = this.block(r.block);
      if (b) this.write(r.id, b);
    }
  }

  /** Inhalt eines Blocks in ein verknüpftes Element der Arbeitskopie schreiben (ohne die Seite als geändert zu markieren) */
  write(elementId: number, block: BlockRecord) {
    this.db.prepare('UPDATE content_elements SET type_key = ?, data = ? WHERE id = ?').run(block.type, JSON.stringify(block.data), elementId);
    this.db.prepare('DELETE FROM element_translations WHERE element_id = ?').run(elementId);
    const ins = this.db.prepare('INSERT INTO element_translations (element_id, lang, data, updated_by, updated_at) VALUES (?, ?, ?, NULL, ?)');
    for (const [lang, data] of Object.entries(block.translations)) ins.run(elementId, lang, JSON.stringify(data), block.updatedAt);
  }
}
