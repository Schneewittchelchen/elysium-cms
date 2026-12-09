import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { conflict, notFound } from '../lib/errors';
import type { FieldDef } from './fields';

/**
 * Datensätze: Inhalte, die nicht an einer Seite hängen – News, Produkte, Teammitglieder, Kategorien,
 * globale Bausteine wie Footer-Texte. Ihr Aufbau ist ein Inhaltstyp mit `kind = 'record'`.
 *
 * Wie bei Seiten gibt es Arbeitsstand (`data`) und Live-Stand (`published_data`): Speichern ändert nur den
 * Arbeitsstand, erst „Veröffentlichen“ übernimmt ihn in die Delivery-API.
 */
export interface RecordItem {
  id: number;
  type: string;
  title: string;
  data: Record<string, unknown>;
  status: 'draft' | 'published';
  /** Arbeitsstand weicht vom Live-Stand ab */
  contentChanged: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: { id: number; name: string } | null;
}

interface Row {
  id: number;
  type_key: string;
  data: string;
  published_data: string | null;
  status: string;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  updated_by: number | null;
  updated_by_name: string | null;
}

/** Anzeigename eines Datensatzes: erstes gefülltes Text-Feld (keins, das nur fürs Backend ist), sonst „#ID“ */
export function recordTitle(fields: FieldDef[], data: Record<string, unknown>, id: number): string {
  for (const f of fields) {
    if (f.internal) continue;
    const v = data[f.key];
    if ((f.type === 'text' || f.type === 'textarea') && typeof v === 'string' && v.trim()) return v.trim().slice(0, 140);
  }
  return `#${id}`;
}

const SELECT = 'SELECT r.*, u.name AS updated_by_name FROM records r LEFT JOIN users u ON u.id = r.updated_by';

/** So viele Versionen bleiben je Datensatz erhalten (die ältesten weichen) */
const KEEP_VERSIONS = 30;

export interface RecordVersion {
  id: number;
  recordId: number;
  number: number;
  /** publish = veröffentlichter Stand, backup = Arbeitsstand, der vor dem Verwerfen/Wiederherstellen gesichert wurde */
  kind: 'publish' | 'backup';
  createdAt: string;
  createdBy: { id: number; name: string } | null;
  /** Das ist der Stand, der gerade live ist */
  live: boolean;
}

export class RecordService {
  constructor(
    private readonly db: DB,
    private readonly fieldsOf: (type: string) => FieldDef[] | null,
  ) {}

  private toItem = (r: Row): RecordItem => {
    const data = parseJson<Record<string, unknown>>(r.data, {});
    return {
      id: r.id,
      type: r.type_key,
      title: recordTitle(this.fieldsOf(r.type_key) ?? [], data, r.id),
      data,
      status: r.status === 'published' ? 'published' : 'draft',
      contentChanged: r.published_data != null && r.published_data !== r.data,
      publishedAt: r.published_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      updatedBy: r.updated_by ? { id: r.updated_by, name: r.updated_by_name ?? 'Gelöschter Benutzer' } : null,
    };
  };

  list(type: string, opts: { search?: string } = {}): RecordItem[] {
    const rows = this.db.prepare(`${SELECT} WHERE r.type_key = ? ORDER BY r.created_at DESC, r.id DESC`).all(type) as Row[];
    const items = rows.map(this.toItem);
    const q = opts.search?.trim().toLowerCase();
    return q ? items.filter((i) => i.title.toLowerCase().includes(q) || JSON.stringify(i.data).toLowerCase().includes(q)) : items;
  }

  counts(): Map<string, number> {
    const rows = this.db.prepare('SELECT type_key, COUNT(*) AS c FROM records GROUP BY type_key').all() as { type_key: string; c: number }[];
    return new Map(rows.map((r) => [r.type_key, r.c]));
  }

  get(id: number): RecordItem | null {
    const row = this.db.prepare(`${SELECT} WHERE r.id = ?`).get(id) as Row | undefined;
    return row ? this.toItem(row) : null;
  }

  require(id: number, type?: string): RecordItem {
    const item = this.get(id);
    if (!item || (type && item.type !== type)) throw notFound('Datensatz nicht gefunden.');
    return item;
  }

  exists(id: number, type?: string): boolean {
    const row = this.db.prepare('SELECT type_key FROM records WHERE id = ?').get(id) as { type_key: string } | undefined;
    return !!row && (!type || row.type_key === type);
  }

  /** Live-Inhalt (null = nicht veröffentlicht) bzw. in der Vorschau der Arbeitsstand */
  deliverable(id: number, preview: boolean): { id: number; type: string; data: Record<string, unknown>; publishedAt: string | null; updatedAt: string } | null {
    const row = this.db.prepare('SELECT * FROM records WHERE id = ?').get(id) as Row | undefined;
    if (!row) return null;
    if (preview) return { id: row.id, type: row.type_key, data: parseJson(row.data, {}), publishedAt: row.published_at, updatedAt: row.updated_at };
    if (row.status !== 'published' || row.published_data == null) return null;
    return { id: row.id, type: row.type_key, data: parseJson(row.published_data, {}), publishedAt: row.published_at, updatedAt: row.updated_at };
  }

  /** Eine Seite der Liste – direkt aus der Datenbank (nicht erst alles laden und dann abschneiden) */
  deliverableList(type: string, preview: boolean, page: { limit: number; offset: number }) {
    const where = preview ? 'type_key = ?' : "type_key = ? AND status = 'published' AND published_data IS NOT NULL";
    const order = preview ? 'created_at DESC, id DESC' : 'published_at DESC, id DESC';
    const total = (this.db.prepare(`SELECT COUNT(*) AS c FROM records WHERE ${where}`).get(type) as { c: number }).c;
    const rows = this.db.prepare(`SELECT * FROM records WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(type, page.limit, page.offset) as Row[];
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        type: row.type_key,
        data: parseJson<Record<string, unknown>>(preview ? row.data : row.published_data, {}),
        publishedAt: row.published_at,
        updatedAt: row.updated_at,
      })),
    };
  }

  usage(type: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM records WHERE type_key = ?').get(type) as { c: number }).c;
  }

  create(type: string, data: Record<string, unknown>, userId: number | null): RecordItem {
    const ts = now();
    const res = this.db
      .prepare('INSERT INTO records (type_key, data, status, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(type, JSON.stringify(data), 'draft', userId, userId, ts, ts);
    return this.get(Number(res.lastInsertRowid))!;
  }

  update(id: number, data: Record<string, unknown>, userId: number | null, baseUpdatedAt?: string): RecordItem {
    const current = this.require(id);
    if (baseUpdatedAt && baseUpdatedAt !== current.updatedAt) {
      const self = current.updatedBy?.id === userId;
      throw conflict(
        self
          ? 'Du hast diesen Eintrag inzwischen an anderer Stelle gespeichert (z. B. in einem anderen Tab). Lade die neue Fassung oder überschreibe sie bewusst.'
          : `Dieser Datensatz wurde inzwischen${current.updatedBy ? ` von ${current.updatedBy.name}` : ''} geändert. Lade die neue Fassung oder überschreibe sie bewusst.`,
        { record: current, editor: self ? null : (current.updatedBy?.name ?? null), self },
      );
    }
    this.db.prepare('UPDATE records SET data = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), userId, now(), id);
    return this.get(id)!;
  }

  // ---------------------------------------------------------------- Versionen

  private latestVersion(id: number): { kind: string; data: string } | undefined {
    return this.db.prepare('SELECT kind, data FROM record_versions WHERE record_id = ? ORDER BY number DESC LIMIT 1').get(id) as { kind: string; data: string } | undefined;
  }

  /** Hält einen Stand fest – außer er ist derselbe wie der zuletzt festgehaltene */
  private addVersion(id: number, kind: 'publish' | 'backup', json: string, userId: number | null) {
    const latest = this.latestVersion(id);
    if (latest && latest.data === json && (latest.kind === kind || kind === 'backup')) return;
    const next = ((this.db.prepare('SELECT MAX(number) AS n FROM record_versions WHERE record_id = ?').get(id) as { n: number | null }).n ?? 0) + 1;
    this.db.prepare('INSERT INTO record_versions (record_id, number, kind, data, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, next, kind, json, userId, now());
    this.db
      .prepare('DELETE FROM record_versions WHERE record_id = ? AND id NOT IN (SELECT id FROM record_versions WHERE record_id = ? ORDER BY number DESC LIMIT ?)')
      .run(id, id, KEEP_VERSIONS);
  }

  /** Neueste zuerst */
  versions(id: number): RecordVersion[] {
    const row = this.db.prepare('SELECT status, published_data FROM records WHERE id = ?').get(id) as { status: string; published_data: string | null } | undefined;
    if (!row) throw notFound('Datensatz nicht gefunden.');
    const rows = this.db
      .prepare('SELECT v.*, u.name AS created_by_name FROM record_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.record_id = ? ORDER BY v.number DESC')
      .all(id) as { id: number; number: number; kind: string; data: string; created_by: number | null; created_by_name: string | null; created_at: string }[];
    // Live ist die neueste Veröffentlichung mit genau dem Stand, der ausgeliefert wird
    const liveId = row.status === 'published' ? rows.find((v) => v.kind === 'publish' && v.data === row.published_data)?.id : undefined;
    return rows.map((v) => ({
      id: v.id,
      recordId: id,
      number: v.number,
      kind: v.kind === 'backup' ? 'backup' : 'publish',
      createdAt: v.created_at,
      createdBy: v.created_by && v.created_by_name ? { id: v.created_by, name: v.created_by_name } : null,
      live: v.id === liveId,
    }));
  }

  versionData(id: number, versionId: number): Record<string, unknown> {
    const row = this.db.prepare('SELECT data FROM record_versions WHERE id = ? AND record_id = ?').get(versionId, id) as { data: string } | undefined;
    if (!row) throw notFound('Diese Version gibt es nicht (mehr).');
    return parseJson<Record<string, unknown>>(row.data, {});
  }

  /**
   * Eine Version wird zum Arbeitsstand (`data`: ihr Inhalt, an die heutigen Felder angepasst). Live ändert sich
   * erst mit „Veröffentlichen“. Der bisherige Arbeitsstand wird vorher als Sicherung festgehalten.
   */
  restoreVersion(id: number, data: Record<string, unknown>, userId: number | null): RecordItem {
    return this.db.transaction(() => {
      const row = this.db.prepare('SELECT data, published_data FROM records WHERE id = ?').get(id) as { data: string; published_data: string | null } | undefined;
      if (!row) throw notFound('Datensatz nicht gefunden.');
      if (row.data !== row.published_data) this.addVersion(id, 'backup', row.data, userId);
      this.db.prepare('UPDATE records SET data = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), userId, now(), id);
      return this.get(id)!;
    })();
  }

  /** `data`: der gegen die aktuellen Felder geprüfte Stand – genau der geht live (nicht ungeprüft der gespeicherte). */
  publish(id: number, userId: number | null, data?: Record<string, unknown>): RecordItem {
    return this.db.transaction(() => {
      const current = this.require(id);
      const json = JSON.stringify(data ?? current.data);
      this.db
        .prepare("UPDATE records SET data = ?, published_data = ?, status = 'published', published_at = ?, updated_by = ? WHERE id = ?")
        .run(json, json, now(), userId, id);
      this.addVersion(id, 'publish', json, userId);
      return this.get(id)!;
    })();
  }

  unpublish(id: number): RecordItem {
    this.require(id);
    this.db.prepare("UPDATE records SET status = 'draft' WHERE id = ?").run(id);
    return this.get(id)!;
  }

  /** Arbeitsstand auf den Live-Stand zurücksetzen */
  discard(id: number, userId: number | null): RecordItem {
    const row = this.db.prepare('SELECT published_data FROM records WHERE id = ?').get(id) as { published_data: string | null } | undefined;
    if (!row) throw notFound('Datensatz nicht gefunden.');
    if (row.published_data == null) throw conflict('Dieser Datensatz wurde noch nie veröffentlicht.');
    // Was verworfen wird, bleibt als Sicherung unter „Versionen“
    const working = (this.db.prepare('SELECT data FROM records WHERE id = ?').get(id) as { data: string }).data;
    if (working !== row.published_data) this.addVersion(id, 'backup', working, userId);
    this.db.prepare('UPDATE records SET data = published_data, updated_by = ?, updated_at = ? WHERE id = ?').run(userId, now(), id);
    return this.get(id)!;
  }

  delete(id: number) {
    const item = this.require(id);
    this.db.prepare('DELETE FROM records WHERE id = ?').run(id);
    return item;
  }
}
