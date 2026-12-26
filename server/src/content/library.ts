import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { notFound } from '../lib/errors';
import type { ElementSettings } from '../core/types';
import { snapshotOf, type VersionService } from './versions';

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
  constructor(
    private readonly db: DB,
    private readonly versions: VersionService,
  ) {}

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

  /**
   * Elemente der Arbeitskopie, die auf einen Block zeigen. Gelesen wird das JSON hier und nicht in der Datenbank:
   * Deren JSON-Funktionen heißen in SQLite und MySQL verschieden. Das LIKE sortiert nur vor.
   */
  private linked(where = '', ...params: number[]): { id: number; pageId: number; block: number; settings: Record<string, unknown> }[] {
    const rows = this.db
      .prepare(`SELECT id, page_id, settings FROM content_elements WHERE settings LIKE '%"blockId"%' ${where} ORDER BY page_id, sorting`)
      .all(...params) as { id: number; page_id: number; settings: string }[];
    return rows.flatMap((r) => {
      const settings = parseJson<Record<string, unknown>>(r.settings, {});
      return typeof settings.blockId === 'number' ? [{ id: r.id, pageId: r.page_id, block: settings.blockId, settings }] : [];
    });
  }

  /** Verknüpfung lösen – der Inhalt des Elements bleibt, wie er ist */
  private detach(elements: { id: number; settings: Record<string, unknown> }[]) {
    const update = this.db.prepare('UPDATE content_elements SET settings = ? WHERE id = ?');
    for (const e of elements) {
      const { blockId: _, ...rest } = e.settings;
      update.run(JSON.stringify(rest), e.id);
    }
  }

  /** Elemente der Arbeitskopie, die auf diesen Block zeigen */
  usage(id: number): { elementId: number; pageId: number }[] {
    return this.linked()
      .filter((e) => e.block === id)
      .map((e) => ({ elementId: e.id, pageId: e.pageId }));
  }

  /** Wie oft jeder Block verwendet wird (Seiten, nicht Elemente) */
  usageCounts(): Map<number, number[]> {
    const out = new Map<number, number[]>();
    for (const e of this.linked()) {
      const pages = out.get(e.block) ?? [];
      if (!pages.includes(e.pageId)) out.set(e.block, [...pages, e.pageId]);
    }
    return out;
  }

  /**
   * Seiten, deren *Live-Version* auf Blöcke zeigt: Block → Seiten. Die Auslieferung nimmt den Inhalt auch dort vom
   * Block – eine Seite kann ihn also noch live zeigen, obwohl er in der Arbeitskopie schon entfernt ist.
   */
  liveUsage(blockId?: number): Map<number, number[]> {
    const rows = this.db
      .prepare(`SELECT p.id AS page_id, v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE v.snapshot LIKE '%"blockId"%' ORDER BY p.id`)
      .all() as { page_id: number; snapshot: string }[];
    const out = new Map<number, number[]>();
    for (const r of rows) {
      const { elements } = parseJson<{ elements?: { settings?: { blockId?: unknown } }[] }>(r.snapshot, {});
      for (const block of new Set((elements ?? []).map((e) => e?.settings?.blockId))) {
        if (typeof block !== 'number' || (blockId !== undefined && block !== blockId)) continue;
        out.set(block, [...(out.get(block) ?? []), r.page_id]);
      }
    }
    return out;
  }

  /**
   * Seiten im Papierkorb, die auf Blöcke zeigen: Block → Seiten, jeweils mit ihren Vorfahren im Papierkorb (`ids`, die Seite
   * selbst zuerst) und der Seite, unter der sie hingen. Ihr Inhalt ist nicht frei, nur weil die Seite gelöscht ist.
   */
  trashedUsage(): Map<number, { ids: number[]; parentId: number | null }[]> {
    const out = new Map<number, { ids: number[]; parentId: number | null }[]>();
    const rows = this.db.prepare("SELECT payload FROM trash WHERE kind = 'page' AND payload LIKE '%blockId%' ORDER BY id").all() as { payload: string }[];
    for (const row of rows) {
      const { tables } = parseJson<{ tables?: { pages?: { id: number; parent_id: number | null }[]; content_elements?: { page_id: number; settings?: string }[] } }>(row.payload, {});
      const tree = new Map((tables?.pages ?? []).map((p) => [p.id, p.parent_id ?? null]));
      const seen = new Set<string>();
      for (const e of tables?.content_elements ?? []) {
        const block = parseJson<{ blockId?: unknown }>(e.settings, {})?.blockId;
        if (typeof block !== 'number' || seen.has(`${block}|${e.page_id}`)) continue;
        seen.add(`${block}|${e.page_id}`);
        const ids: number[] = [];
        let cursor: number | null = e.page_id;
        while (cursor !== null && tree.has(cursor) && !ids.includes(cursor)) {
          ids.push(cursor);
          cursor = tree.get(cursor) ?? null;
        }
        out.set(block, [...(out.get(block) ?? []), { ids, parentId: cursor }]);
      }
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

  /** Block löschen: Die Elemente auf den Seiten bleiben mit dem letzten Inhalt stehen – als gewöhnliche Elemente, auch live */
  deleteBlock(id: number, userId: number | null = null): BlockRecord {
    return this.db.transaction(() => {
      const b = this.requireBlock(id);
      for (const u of this.usage(id)) this.write(u.elementId, b);
      this.detach(this.linked().filter((e) => e.block === id));
      for (const pageId of this.liveUsage(id).get(id) ?? []) this.versions.keepBlock(pageId, b, userId);
      this.db.prepare('DELETE FROM blocks WHERE id = ?').run(id);
      return b;
    })();
  }

  /** Elemente einer Seite von einem Block lösen – ihr Inhalt bleibt, wie er ist */
  unlink(pageId: number, blockId: number) {
    this.detach(this.linked('AND page_id = ?', pageId).filter((e) => e.block === blockId));
  }

  /** Nach dem Wiederherstellen einer Version: verknüpfte Elemente der Seite wieder auf den Stand ihrer Blöcke bringen */
  resync(pageId: number) {
    for (const r of this.linked('AND page_id = ?', pageId)) {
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
