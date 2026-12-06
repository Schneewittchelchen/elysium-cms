import type { DB } from '../db/connection';
import { now } from '../db/connection';
import { forbidden, notFound } from '../lib/errors';

/**
 * Veröffentlichungen (im Code „releases“): Änderungen an mehreren Seiten und Datensätzen bündeln und gemeinsam veröffentlichen – sofort oder zu
 * einem Termin („Kampagne geht Montag um 9 live“). Eine Veröffentlichung merkt sich nur, *was* dazugehört; veröffentlicht
 * wird der Arbeitsstand, den die Einträge in dem Moment haben.
 *
 * Zum Termin geht das mit den Rechten der Person online, die geplant hat. Was zu einer geplanten Veröffentlichung gehört,
 * ändert bis dahin deshalb nur, wer es auch selbst veröffentlichen dürfte (`assertChangeable`) – sonst ginge ungeprüft
 * mit hinaus, was jemand ohne dieses Recht nach der Planung eingetragen hat.
 */

export type ReleaseItemKind = 'page' | 'record';

export interface ReleaseRecord {
  id: number;
  name: string;
  note: string;
  status: 'open' | 'published';
  /** Geplanter Zeitpunkt (ISO), null = ohne Termin */
  publishAt: string | null;
  scheduledBy: { id: number; name: string } | null;
  publishedAt: string | null;
  publishedBy: { id: number; name: string } | null;
  /** Warum die geplante Veröffentlichung nicht geklappt hat */
  error: string;
  createdAt: string;
  createdBy: { id: number; name: string } | null;
  items: { kind: ReleaseItemKind; id: number }[];
}

interface Row {
  id: number;
  name: string;
  note: string;
  status: string;
  publish_at: string | null;
  scheduled_by: number | null;
  scheduled_by_name: string | null;
  published_at: string | null;
  published_by: number | null;
  published_by_name: string | null;
  error: string;
  created_at: string;
  created_by: number | null;
  created_by_name: string | null;
}

const SELECT = `SELECT r.*, s.name AS scheduled_by_name, p.name AS published_by_name, c.name AS created_by_name
  FROM releases r LEFT JOIN users s ON s.id = r.scheduled_by LEFT JOIN users p ON p.id = r.published_by LEFT JOIN users c ON c.id = r.created_by`;
const person = (id: number | null, name: string | null) => (id ? { id, name: name ?? 'Gelöschter Benutzer' } : null);

export const MAX_RELEASE_ITEMS = 200;

export class ReleaseService {
  constructor(private readonly db: DB) {}

  private toRelease(r: Row): ReleaseRecord {
    const items = this.db.prepare('SELECT kind, item_id AS id FROM release_items WHERE release_id = ? ORDER BY added_at, kind, item_id').all(r.id) as { kind: ReleaseItemKind; id: number }[];
    return {
      id: r.id,
      name: r.name,
      note: r.note,
      status: r.status === 'published' ? 'published' : 'open',
      publishAt: r.publish_at,
      scheduledBy: person(r.scheduled_by, r.scheduled_by_name),
      publishedAt: r.published_at,
      publishedBy: person(r.published_by, r.published_by_name),
      error: r.error,
      createdAt: r.created_at,
      createdBy: person(r.created_by, r.created_by_name),
      items,
    };
  }

  /** Offene zuerst (geplante nach Termin), danach die veröffentlichten, neueste oben */
  list(): ReleaseRecord[] {
    const rows = this.db.prepare(`${SELECT} ORDER BY r.status = 'published', COALESCE(r.published_at, '') DESC, r.publish_at IS NULL, r.publish_at, r.id DESC LIMIT 200`).all() as Row[];
    return rows.map((r) => this.toRelease(r));
  }

  get(id: number): ReleaseRecord | null {
    const row = this.db.prepare(`${SELECT} WHERE r.id = ?`).get(id) as Row | undefined;
    return row ? this.toRelease(row) : null;
  }

  require(id: number): ReleaseRecord {
    const r = this.get(id);
    if (!r) throw notFound('Veröffentlichung nicht gefunden.');
    return r;
  }

  create(name: string, note: string, userId: number | null): ReleaseRecord {
    const res = this.db.prepare('INSERT INTO releases (name, note, created_by, created_at) VALUES (?, ?, ?, ?)').run(name, note, userId, now());
    return this.require(Number(res.lastInsertRowid));
  }

  update(id: number, patch: { name?: string; note?: string }): ReleaseRecord {
    const r = this.require(id);
    this.db.prepare('UPDATE releases SET name = ?, note = ? WHERE id = ?').run(patch.name ?? r.name, patch.note ?? r.note, id);
    return this.require(id);
  }

  /** Termin setzen oder (mit null) wieder entfernen – ein früherer Fehler ist damit erledigt */
  schedule(id: number, publishAt: string | null, userId: number | null): ReleaseRecord {
    this.db.prepare("UPDATE releases SET publish_at = ?, scheduled_by = ?, error = '' WHERE id = ?").run(publishAt, publishAt ? userId : null, id);
    return this.require(id);
  }

  delete(id: number) {
    this.db.prepare('DELETE FROM releases WHERE id = ?').run(id);
  }

  addItem(id: number, kind: ReleaseItemKind, itemId: number, userId: number | null) {
    this.db.prepare('INSERT OR IGNORE INTO release_items (release_id, kind, item_id, added_by, added_at) VALUES (?, ?, ?, ?, ?)').run(id, kind, itemId, userId, now());
  }

  removeItem(id: number, kind: ReleaseItemKind, itemId: number) {
    this.db.prepare('DELETE FROM release_items WHERE release_id = ? AND kind = ? AND item_id = ?').run(id, kind, itemId);
  }

  markPublished(id: number, userId: number | null) {
    this.db.prepare("UPDATE releases SET status = 'published', published_at = ?, published_by = ?, publish_at = NULL, error = '' WHERE id = ?").run(now(), userId, id);
  }

  /** Geplante Veröffentlichung gescheitert: Termin entfernen und den Grund festhalten – sonst liefe sie alle paar Sekunden erneut an */
  markFailed(id: number, error: string) {
    this.db.prepare('UPDATE releases SET publish_at = NULL, error = ? WHERE id = ?').run(error.slice(0, 500), id);
  }

  /** Offene Veröffentlichungen, deren Termin erreicht ist */
  due(at: string): ReleaseRecord[] {
    const rows = this.db.prepare(`${SELECT} WHERE r.status = 'open' AND r.publish_at IS NOT NULL AND r.publish_at <= ? ORDER BY r.publish_at`).all(at) as Row[];
    return rows.map((r) => this.toRelease(r));
  }

  /** Die (früheste) geplante Veröffentlichung, zu der ein Eintrag gehört – oder null */
  scheduledFor(kind: ReleaseItemKind, itemId: number): { id: number; name: string; publishAt: string; scheduledBy: string | null } | null {
    return (
      (this.db
        .prepare(
          `SELECT r.id, r.name, r.publish_at AS publishAt, u.name AS scheduledBy FROM releases r JOIN release_items i ON i.release_id = r.id
             LEFT JOIN users u ON u.id = r.scheduled_by
            WHERE r.status = 'open' AND r.publish_at IS NOT NULL AND i.kind = ? AND i.item_id = ? ORDER BY r.publish_at LIMIT 1`,
        )
        .get(kind, itemId) as { id: number; name: string; publishAt: string; scheduledBy: string | null } | undefined) ?? null
    );
  }

  /**
   * Gehört der Eintrag zu einer geplanten Veröffentlichung, ändert ihn bis zum Termin nur, wer ihn veröffentlichen darf.
   * Erst wird nachgesehen, ob es überhaupt einen Termin gibt – `can` (lädt evtl. den Benutzer) nur, wenn ja.
   */
  assertChangeable(kind: ReleaseItemKind, itemId: number, can: (permission: string) => boolean) {
    const planned = this.scheduledFor(kind, itemId);
    if (!planned || can(kind === 'page' ? 'pages.publish' : 'records.publish')) return;
    // Mit Zeitzone (Zeit des Servers, z. B. „MEZ“ oder „UTC“) – sonst wiche sie unbemerkt von der Anzeige im Editor ab
    const when = new Date(planned.publishAt).toLocaleString('de-DE', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
    const who = planned.scheduledBy;
    const ask = who ? `frag ${who} oder eine andere Person, die veröffentlichen darf` : 'frag eine Person, die veröffentlichen darf';
    throw forbidden(
      kind === 'page'
        ? `Diese Seite ist für den ${when} geplant (Veröffentlichung „${planned.name}“${who ? `, von ${who}` : ''}). Bis dahin können sie nur Personen ändern, die Seiten veröffentlichen dürfen – ${ask}.`
        : `Dieser Datensatz ist für den ${when} geplant (Veröffentlichung „${planned.name}“${who ? `, von ${who}` : ''}). Bis dahin können ihn nur Personen ändern, die Datensätze veröffentlichen dürfen – ${ask}.`,
    );
  }

  /** In welchen offenen Veröffentlichungen steckt ein Eintrag? (für den Hinweis im Editor) */
  openFor(kind: ReleaseItemKind, itemId: number): { id: number; name: string; publishAt: string | null; scheduledBy: string | null }[] {
    return this.db
      .prepare(
        `SELECT r.id, r.name, r.publish_at AS publishAt, CASE WHEN r.publish_at IS NULL THEN NULL ELSE u.name END AS scheduledBy
           FROM releases r JOIN release_items i ON i.release_id = r.id LEFT JOIN users u ON u.id = r.scheduled_by
          WHERE r.status = 'open' AND i.kind = ? AND i.item_id = ? ORDER BY r.id`,
      )
      .all(kind, itemId) as { id: number; name: string; publishAt: string | null; scheduledBy: string | null }[];
  }
}
