import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { badRequest, notFound } from '../lib/errors';
import type { ElementRecord, ElementSettings, PageRecord } from '../core/types';

/**
 * Versionen & Arbeitskopie
 *
 * Die Tabellen `content_elements` / `element_translations` sind die **Arbeitskopie** – dort wird bearbeitet.
 * Beim Veröffentlichen wird der Inhalt einer Seite als **Version** eingefroren; die Delivery-API liefert
 * live immer diese Version aus (`pages.live_version_id`). So kann man an Live-Seiten arbeiten, ohne dass
 * jeder Zwischenstand sofort online ist, und jede Veröffentlichung wiederherstellen.
 *
 * Bewusst nicht versioniert: Titel, Slug, SEO, Position im Baum – sie wirken sofort, weil sie Pfade und
 * Navigation aller Seiten betreffen.
 */

export interface SnapshotElement {
  id: number;
  type: string;
  sorting: number;
  data: Record<string, unknown>;
  hidden: boolean;
  settings: ElementSettings;
  /** Übersetzte Inhalte je Sprache */
  translations: Record<string, Record<string, unknown>>;
}

export interface PageSnapshot {
  elements: SnapshotElement[];
}

export interface VersionInfo {
  id: number;
  pageId: number;
  number: number;
  kind: 'publish' | 'backup';
  note: string;
  elementCount: number;
  createdAt: string;
  createdBy: { id: number; name: string } | null;
  live: boolean;
}

interface VersionRow {
  id: number;
  page_id: number;
  number: number;
  kind: string;
  note: string;
  snapshot: string;
  element_count: number;
  created_by: number | null;
  created_by_name: string | null;
  created_at: string;
}

/** Snapshot der Arbeitskopie einer Seite – direkt aus den Tabellen (auch in Migrationen nutzbar). */
export function snapshotOf(db: DB, pageId: number): PageSnapshot {
  const rows = db
    .prepare('SELECT id, type_key, sorting, data, hidden, settings FROM content_elements WHERE page_id = ? ORDER BY sorting, id')
    .all(pageId) as { id: number; type_key: string; sorting: number; data: string; hidden: number; settings: string }[];
  const tr = new Map<number, Record<string, Record<string, unknown>>>();
  if (rows.length) {
    const trRows = db
      .prepare(`SELECT element_id, lang, data FROM element_translations WHERE element_id IN (${rows.map(() => '?').join(',')}) ORDER BY lang`)
      .all(...rows.map((r) => r.id)) as { element_id: number; lang: string; data: string }[];
    for (const t of trRows) tr.set(t.element_id, { ...(tr.get(t.element_id) ?? {}), [t.lang]: parseJson(t.data, {}) });
  }
  return {
    elements: rows.map((r, i) => ({
      id: r.id,
      type: r.type_key,
      sorting: i,
      data: parseJson(r.data, {}),
      hidden: !!r.hidden,
      settings: parseJson(r.settings, {}),
      translations: tr.get(r.id) ?? {},
    })),
  };
}

export class VersionService {
  /**
   * Geparste Live-Snapshots. Versionen ändern sich nie; zur Sicherheit merkt sich jeder Eintrag aber, zu welcher
   * Seite und welchem Zeitpunkt er gehört, und wird beim Anlegen einer Version mit derselben ID verworfen –
   * ein veralteter Eintrag darf nie als Inhalt einer anderen Seite ausgeliefert werden.
   */
  private cache = new Map<number, { pageId: number; snapshot: PageSnapshot }>();
  /**
   * Höchstzahl gemerkter Snapshots. Darüber fliegt der am längsten unbenutzte heraus – nie alle auf einmal, sonst
   * müsste z. B. die öffentliche Suche auf großen Websites bei jeder Anfrage jeden Snapshot neu einlesen.
   */
  cacheLimit = 2000;
  get cacheSize() {
    return this.cache.size;
  }
  /** Seiten, deren Live-Snapshot gerade gemerkt ist (für Tests) */
  cachedPages(): number[] {
    return [...this.cache.values()].map((c) => c.pageId);
  }

  constructor(private readonly db: DB) {}

  private nextNumber(pageId: number): number {
    const row = this.db.prepare('SELECT MAX(number) AS n FROM page_versions WHERE page_id = ?').get(pageId) as { n: number | null };
    return (row.n ?? 0) + 1;
  }

  private insert(pageId: number, kind: 'publish' | 'backup', snapshot: PageSnapshot, userId: number | null, note = ''): number {
    const res = this.db
      .prepare(
        'INSERT INTO page_versions (page_id, number, kind, note, snapshot, element_count, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(pageId, this.nextNumber(pageId), kind, note.slice(0, 200), JSON.stringify(snapshot), snapshot.elements.length, userId, now());
    const id = Number(res.lastInsertRowid);
    this.cache.delete(id);
    return id;
  }

  /** Arbeitskopie einfrieren und live schalten. */
  publish(pageId: number, userId: number | null, note = ''): number {
    return this.db.transaction(() => {
      const id = this.insert(pageId, 'publish', snapshotOf(this.db, pageId), userId, note);
      this.db.prepare('UPDATE pages SET live_version_id = ?, content_changed = 0 WHERE id = ?').run(id, pageId);
      return id;
    })();
  }

  /** Import: den mitgebrachten veröffentlichten Stand live schalten – die Arbeitskopie behält ihre offenen Änderungen */
  importLive(pageId: number, snapshot: PageSnapshot, userId: number | null) {
    const id = this.insert(pageId, 'publish', snapshot, userId, 'Import');
    this.db.prepare('UPDATE pages SET live_version_id = ?, content_changed = 1 WHERE id = ?').run(id, pageId);
  }

  /**
   * Ein globaler Block wird gelöscht: Seiten, die ihn live zeigen, behalten seinen letzten Inhalt. Ohne diese neue
   * Live-Version käme der Stand zurück, den das Element beim Veröffentlichen der Seite hatte. Offene Änderungen bleiben offen.
   */
  keepBlock(pageId: number, block: { id: number; name: string; type: string; data: Record<string, unknown>; translations: Record<string, Record<string, unknown>> }, userId: number | null) {
    const row = this.db.prepare('SELECT v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE p.id = ?').get(pageId) as { snapshot: string } | undefined;
    if (!row) return;
    const { elements } = parseJson<PageSnapshot>(row.snapshot, { elements: [] });
    const next = elements.map((e) => {
      if (e.settings?.blockId !== block.id) return e;
      const { blockId: _, ...settings } = e.settings;
      return { ...e, type: block.type, data: block.data, translations: block.translations, settings };
    });
    const id = this.insert(pageId, 'publish', { elements: next }, userId, `Globaler Block „${block.name}“ gelöscht`);
    this.db.prepare('UPDATE pages SET live_version_id = ? WHERE id = ?').run(id, pageId);
  }

  /**
   * Veröffentlichte Seiten ohne Live-Version (Bestand vor dieser Funktion, Import, CLI) bekommen ihren
   * aktuellen Stand als erste Version – sonst wäre jede Änderung an ihnen sofort live.
   */
  ensureLive() {
    const ids = this.db.prepare("SELECT id FROM pages WHERE status = 'published' AND kind = 'page' AND live_version_id IS NULL").all() as { id: number }[];
    for (const { id } of ids) this.publish(id, null, 'Ausgangsstand');
  }

  markChanged(pageId: number) {
    this.db.prepare('UPDATE pages SET content_changed = 1 WHERE id = ?').run(pageId);
  }

  /** Live-Inhalt einer Seite (null = keine Version → Arbeitskopie ist live, z. B. nie veröffentlichte Seite) */
  live(page: PageRecord): { elements: ElementRecord[]; translations(lang: string): Map<number, Record<string, unknown>> } | null {
    if (!page.liveVersionId) return null;
    let cached = this.cache.get(page.liveVersionId);
    if (cached && cached.pageId === page.id) {
      // zuletzt benutzt → ans Ende der Reihe (Map behält die Einfügereihenfolge)
      this.cache.delete(page.liveVersionId);
      this.cache.set(page.liveVersionId, cached);
    } else {
      const row = this.db.prepare('SELECT snapshot FROM page_versions WHERE id = ? AND page_id = ?').get(page.liveVersionId, page.id) as { snapshot: string } | undefined;
      if (!row) return null;
      cached = { pageId: page.id, snapshot: parseJson<PageSnapshot>(row.snapshot, { elements: [] }) };
      this.cache.delete(page.liveVersionId);
      this.cache.set(page.liveVersionId, cached);
      while (this.cache.size > this.cacheLimit) this.cache.delete(this.cache.keys().next().value!);
    }
    const s = cached.snapshot;
    return {
      elements: s.elements.map((e) => ({
        id: e.id,
        pageId: page.id,
        type: e.type,
        sorting: e.sorting,
        data: e.data,
        hidden: e.hidden,
        settings: e.settings ?? {},
        createdAt: '',
        updatedAt: '',
      })),
      translations: (lang) => new Map(s.elements.filter((e) => e.translations?.[lang]).map((e) => [e.id, e.translations[lang]!])),
    };
  }

  list(pageId: number): VersionInfo[] {
    const live = (this.db.prepare('SELECT live_version_id AS v FROM pages WHERE id = ?').get(pageId) as { v: number | null } | undefined)?.v ?? null;
    const rows = this.db
      .prepare(
        `SELECT v.id, v.page_id, v.number, v.kind, v.note, v.element_count, v.created_by, v.created_at, u.name AS created_by_name
         FROM page_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.page_id = ? ORDER BY v.number DESC LIMIT 100`,
      )
      .all(pageId) as Omit<VersionRow, 'snapshot'>[];
    return rows.map((r) => ({
      id: r.id,
      pageId: r.page_id,
      number: r.number,
      kind: r.kind === 'backup' ? 'backup' : 'publish',
      note: r.note,
      elementCount: r.element_count,
      createdAt: r.created_at,
      createdBy: r.created_by ? { id: r.created_by, name: r.created_by_name ?? 'Gelöschter Benutzer' } : null,
      live: r.id === live,
    }));
  }

  snapshot(versionId: number): { pageId: number; snapshot: PageSnapshot } {
    const row = this.db.prepare('SELECT page_id, snapshot FROM page_versions WHERE id = ?').get(versionId) as
      | { page_id: number; snapshot: string }
      | undefined;
    if (!row) throw notFound('Version nicht gefunden.');
    return { pageId: row.page_id, snapshot: parseJson<PageSnapshot>(row.snapshot, { elements: [] }) };
  }

  /**
   * Version in die Arbeitskopie laden (nicht live – dafür danach veröffentlichen).
   * Der bisherige Arbeitsstand wird vorher als Sicherung abgelegt, falls er sich von der Version unterscheidet.
   */
  restore(versionId: number, userId: number | null, opts: { backupNote?: string } = {}) {
    return this.db.transaction(() => {
      const { pageId, snapshot } = this.snapshot(versionId);
      const live = (this.db.prepare('SELECT live_version_id AS v FROM pages WHERE id = ?').get(pageId) as { v: number | null }).v;
      // Sichern nur, was sonst verloren ginge: Arbeitsstand, der weder live noch das Ziel ist
      const current = JSON.stringify(snapshotOf(this.db, pageId));
      const liveSnap = live ? JSON.stringify(this.snapshot(live).snapshot) : null;
      if (current !== JSON.stringify(snapshot) && current !== liveSnap) {
        this.insert(pageId, 'backup', JSON.parse(current) as PageSnapshot, userId, opts.backupNote ?? 'Automatische Sicherung vor dem Wiederherstellen');
      }
      this.writeWorkingCopy(pageId, snapshot, userId);
      this.db.prepare('UPDATE pages SET content_changed = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(versionId === live ? 0 : 1, now(), userId, pageId);
      return pageId;
    })();
  }

  /** Arbeitskopie auf den Live-Stand zurücksetzen. */
  discard(pageId: number, userId: number | null) {
    const live = (this.db.prepare('SELECT live_version_id AS v FROM pages WHERE id = ?').get(pageId) as { v: number | null } | undefined)?.v;
    if (!live) throw badRequest('Diese Seite hat noch keine veröffentlichte Version.');
    return this.restore(live, userId, { backupNote: 'Automatische Sicherung vor dem Verwerfen' });
  }

  private writeWorkingCopy(pageId: number, snapshot: PageSnapshot, userId: number | null) {
    const ts = now();
    const keep = new Set(snapshot.elements.map((e) => e.id));
    // Elemente, die es in der Version nicht gab, entfernen
    for (const { id } of this.db.prepare('SELECT id FROM content_elements WHERE page_id = ?').all(pageId) as { id: number }[]) {
      if (!keep.has(id)) this.db.prepare('DELETE FROM content_elements WHERE id = ?').run(id);
    }
    const ownerOf = this.db.prepare('SELECT page_id FROM content_elements WHERE id = ?');
    const update = this.db.prepare(
      'UPDATE content_elements SET type_key = ?, sorting = ?, data = ?, hidden = ?, settings = ?, updated_by = ?, updated_at = ? WHERE id = ?',
    );
    const insert = this.db.prepare(
      `INSERT INTO content_elements (id, page_id, type_key, sorting, data, hidden, settings, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const delTr = this.db.prepare('DELETE FROM element_translations WHERE element_id = ?');
    const insTr = this.db.prepare('INSERT INTO element_translations (element_id, lang, data, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)');
    snapshot.elements.forEach((e, i) => {
      const owner = ownerOf.get(e.id) as { page_id: number } | undefined;
      let id = e.id;
      const values = [e.type, i, JSON.stringify(e.data), e.hidden ? 1 : 0, JSON.stringify(e.settings ?? {})] as const;
      if (owner?.page_id === pageId) update.run(...values, userId, ts, id);
      else if (!owner) insert.run(id, pageId, ...values, userId, userId, ts, ts);
      else id = Number(insert.run(null, pageId, ...values, userId, userId, ts, ts).lastInsertRowid); // ID inzwischen anderswo vergeben
      delTr.run(id);
      for (const [lang, data] of Object.entries(e.translations ?? {})) insTr.run(id, lang, JSON.stringify(data), userId, ts);
    });
  }
}
