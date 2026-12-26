import { MAX_PAGE_DEPTH } from './pages';
import type { DB } from '../db/connection';
import { now } from '../db/connection';
import { HttpError, conflict, notFound } from '../lib/errors';
import type { PageRecord } from '../core/types';
import type { PageService } from './pages';
import type { RecordService } from './records';

/**
 * Papierkorb für Seiten und Datensätze.
 *
 * Beim Löschen werden die betroffenen Zeilen vollständig aufbewahrt – bei Seiten der ganze Teilbaum samt Elementen,
 * Übersetzungen, Versionen und Weiterleitungen. Wiederhergestellt wird mit den ursprünglichen IDs (IDs werden nie
 * neu vergeben), sodass alle Verweise wieder stimmen: Links aus anderen Seiten, Seitenbereiche von Rollen,
 * eingefrorene Versionen. Nach KEEP_DAYS Tagen räumt der Papierkorb sich selbst auf.
 */
export const TRASH_KEEP_DAYS = 30;

type Row = Record<string, unknown>;
type PageTable = 'pages' | 'page_versions' | 'content_elements' | 'element_translations' | 'page_translations' | 'redirects' | 'comments';

interface PagePayload {
  rootId: number;
  parentId: number | null;
  /** `comments` fehlt in Einträgen von vor 0.10 */
  tables: Record<Exclude<PageTable, 'comments'>, Row[]> & { comments?: Row[] };
}

export interface TrashEntry {
  id: number;
  kind: 'page' | 'record';
  title: string;
  info: string;
  /** Bei Seiten: wo die Seite hing (null = oberste Ebene) */
  parentId: number | null;
  /** Enthält veröffentlichte Inhalte – beim Wiederherstellen wären sie wieder öffentlich */
  published: boolean;
  deletedAt: string;
  deletedBy: { id: number; name: string } | null;
}

interface TrashRow {
  id: number;
  kind: string;
  title: string;
  info: string;
  parent_id: number | null;
  published: number;
  payload: string;
  deleted_at: string;
  deleted_by: number | null;
  deleted_by_name: string | null;
}

const toEntry = (r: TrashRow): TrashEntry => ({
  id: r.id,
  kind: r.kind === 'record' ? 'record' : 'page',
  title: r.title,
  info: r.info,
  parentId: r.parent_id,
  published: !!r.published,
  deletedAt: r.deleted_at,
  deletedBy: r.deleted_by && r.deleted_by_name ? { id: r.deleted_by, name: r.deleted_by_name } : null,
});

export class TrashService {
  constructor(
    private readonly db: DB,
    private readonly pages: PageService,
    private readonly records: RecordService,
    /** Übersetzungen zurückgeholter Seiten, deren Pfad inzwischen belegt ist, ausweichen lassen (siehe TranslationService.makeRoom) */
    private readonly makeRoom: (pageIds: number[]) => { pageId: number; lang: string; slug: string }[] = () => [],
  ) {}

  private readonly columnCache = new Map<string, Set<string>>();
  /** Spalten, die es heute gibt – was eine Zeile sonst noch mitbringt (aus einem älteren Stand), wird ignoriert */
  private columns(table: string): Set<string> {
    let cols = this.columnCache.get(table);
    if (!cols) {
      cols = new Set((this.db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[]).map((c) => c.name));
      this.columnCache.set(table, cols);
    }
    return cols;
  }

  private insert(table: string, row: Row, orIgnore = false): number {
    const cols = this.columns(table);
    const keys = Object.keys(row).filter((k) => cols.has(k));
    const values = keys.map((k) => {
      // Benutzer, die es nicht mehr gibt, hinterlassen eine leere Angabe statt eines Fehlers
      if (['created_by', 'updated_by', 'author_id', 'resolved_by'].includes(k) && row[k] != null && !this.db.prepare('SELECT 1 FROM users WHERE id = ?').get(row[k])) return null;
      return row[k];
    });
    return Number(this.db.prepare(`INSERT${orIgnore ? ' OR IGNORE' : ''} INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...values).lastInsertRowid);
  }

  private put(kind: 'page' | 'record', title: string, info: string, parentId: number | null, published: boolean, payload: unknown, userId: number | null): number {
    const res = this.db
      .prepare('INSERT INTO trash (kind, title, info, parent_id, published, payload, deleted_by, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(kind, title.slice(0, 200), info.slice(0, 300), parentId, published ? 1 : 0, JSON.stringify(payload), userId, now());
    return Number(res.lastInsertRowid);
  }

  // ---------------------------------------------------------------- Löschen (in den Papierkorb)

  /** Seite samt Unterseiten in den Papierkorb legen. Gibt die gelöschten Seiten und den Eintrag zurück. */
  deletePage(id: number, userId: number | null): { removed: PageRecord[]; trashId: number } {
    return this.db.transaction(() => {
      const root = this.pages.require(id);
      const path = this.pages.pathOf(id);
      const ids = this.pages.subtreeIds(id);
      const marks = ids.map(() => '?').join(',');
      const all = (sql: string) => this.db.prepare(sql).all(...ids) as Row[];
      const pageRows = all(`SELECT * FROM pages WHERE id IN (${marks})`);
      // Eltern vor Kindern – so lassen sie sich später in dieser Reihenfolge wieder einfügen
      const order = new Map(ids.map((x, i) => [x, i]));
      pageRows.sort((a, b) => order.get(a.id as number)! - order.get(b.id as number)!);
      const payload: PagePayload = {
        rootId: id,
        parentId: root.parentId,
        tables: {
          pages: pageRows,
          page_versions: all(`SELECT * FROM page_versions WHERE page_id IN (${marks}) ORDER BY id`),
          content_elements: all(`SELECT * FROM content_elements WHERE page_id IN (${marks}) ORDER BY id`),
          element_translations: all(`SELECT t.* FROM element_translations t JOIN content_elements e ON e.id = t.element_id WHERE e.page_id IN (${marks})`),
          page_translations: all(`SELECT * FROM page_translations WHERE page_id IN (${marks})`),
          redirects: all(`SELECT * FROM redirects WHERE to_page_id IN (${marks})`),
          comments: all(`SELECT * FROM comments WHERE page_id IN (${marks}) ORDER BY id`),
        },
      };
      const published = pageRows.some((p) => p.status === 'published');
      const info = `${path}${ids.length > 1 ? ` · mit ${ids.length - 1} ${ids.length === 2 ? 'Unterseite' : 'Unterseiten'}` : ''}`;
      const trashId = this.put('page', root.title, info, root.parentId, published, payload, userId);
      return { removed: this.pages.delete(id), trashId };
    })();
  }

  /** Datensatz in den Papierkorb legen */
  deleteRecord(id: number, userId: number | null, typeName?: string) {
    return this.db.transaction(() => {
      const item = this.records.require(id);
      const row = this.db.prepare('SELECT * FROM records WHERE id = ?').get(id) as Row;
      const versions = this.db.prepare('SELECT * FROM record_versions WHERE record_id = ? ORDER BY number').all(id) as Row[];
      const trashId = this.put('record', item.title, typeName ?? item.type, null, item.status === 'published', { row, versions }, userId);
      this.records.delete(id);
      return { item, trashId };
    })();
  }

  // ---------------------------------------------------------------- Ansehen, wiederherstellen, endgültig löschen

  private row(id: number): TrashRow {
    const row = this.db
      .prepare('SELECT t.*, u.name AS deleted_by_name FROM trash t LEFT JOIN users u ON u.id = t.deleted_by WHERE t.id = ?')
      .get(id) as TrashRow | undefined;
    if (!row) throw notFound('Dieser Eintrag liegt nicht (mehr) im Papierkorb.');
    return row;
  }

  get(id: number): TrashEntry {
    return toEntry(this.row(id));
  }

  list(): TrashEntry[] {
    this.purgeExpired();
    return (
      this.db
        .prepare('SELECT t.*, u.name AS deleted_by_name FROM trash t LEFT JOIN users u ON u.id = t.deleted_by ORDER BY t.deleted_at DESC, t.id DESC LIMIT 500')
        .all() as TrashRow[]
    ).map(toEntry);
  }

  /**
   * Wiederherstellen. `publish`: Dürfen veröffentlichte Inhalte wieder öffentlich werden? Sonst kommen sie als
   * Entwurf zurück. Gibt es die frühere übergeordnete Seite nicht mehr, landet die Seite auf oberster Ebene – als Entwurf:
   * Unter einer unveröffentlichten Seite war sie vielleicht nie öffentlich. Ist ihr Pfad inzwischen belegt, bekommt sie
   * einen neuen Slug.
   * `mounts`: Seitenbereiche des Benutzers (null = ganzer Baum). Würde die Seite außerhalb davon landen, wird abgelehnt.
   */
  restore(
    id: number,
    opts: { publish: boolean; mounts?: number[] | null },
  ): { kind: 'page' | 'record'; id: number; title: string; moved: boolean; renamed: boolean; translations: { pageId: number; lang: string; slug: string }[] } {
    const entry = this.row(id);
    return this.db.transaction(() => {
      if (entry.kind === 'record') {
        const { row, versions } = JSON.parse(entry.payload) as { row: Row; versions?: Row[] };
        if (this.db.prepare('SELECT 1 FROM records WHERE id = ?').get(row.id)) throw conflict('Dieser Datensatz existiert bereits wieder.');
        this.insert('records', opts.publish ? row : { ...row, status: 'draft', published_data: null, published_at: null });
        for (const v of versions ?? []) this.insert('record_versions', v);
        this.db.prepare('DELETE FROM trash WHERE id = ?').run(id);
        return { kind: 'record' as const, id: row.id as number, title: entry.title, moved: false, renamed: false, translations: [] };
      }

      const payload = JSON.parse(entry.payload) as PagePayload;
      const ids = payload.tables.pages.map((p) => p.id as number);
      if (this.db.prepare(`SELECT 1 FROM pages WHERE id IN (${ids.map(() => '?').join(',')})`).get(...ids)) {
        throw conflict('Diese Seite existiert bereits wieder.');
      }
      // Zurück an den alten Platz – außer es gibt ihn nicht mehr, er ist inzwischen ein Link oder der Baum würde dort
      // zu tief (der alte Elternteil kann inzwischen weit nach unten verschoben worden sein): dann auf die oberste Ebene.
      const parentOf = new Map(payload.tables.pages.map((p) => [p.id as number, p.parent_id as number | null]));
      let height = 1;
      for (const id of parentOf.keys()) {
        let levels = 1;
        for (let cursor = id; cursor !== payload.rootId && levels <= parentOf.size; levels++) cursor = parentOf.get(cursor) ?? payload.rootId;
        height = Math.max(height, levels);
      }
      const parent = payload.parentId !== null ? this.pages.get(payload.parentId) : null;
      const moved = payload.parentId !== null && (!parent || parent.kind === 'link' || this.pages.depthOf(parent.id) + height > MAX_PAGE_DEPTH);
      const parentId = moved ? null : payload.parentId;
      const publish = opts.publish && !moved;
      // Maßgeblich ist der Platz, an dem die Seite tatsächlich landet – nicht nur der frühere
      const mounts = opts.mounts ?? null;
      if (mounts !== null && (parentId === null || !this.pages.isWithin(parentId, mounts))) {
        throw conflict('Die Seite kann nicht an ihren alten Platz zurück und würde außerhalb deines Bereichs landen. Bitte jemanden, der auf alle Seiten zugreifen darf, sie wiederherzustellen.');
      }
      const hasHome = !!this.db.prepare('SELECT 1 FROM pages WHERE is_home = 1').get();

      // Seiten zuerst ohne Live-Version (die Versionen verweisen ihrerseits auf die Seiten)
      for (const page of payload.tables.pages) {
        this.insert('pages', {
          ...page,
          live_version_id: null,
          ...(page.id === payload.rootId ? { parent_id: parentId } : {}),
          ...(publish ? {} : { status: 'draft' }),
          ...(hasHome ? { is_home: 0 } : {}),
        });
      }
      for (const v of payload.tables.page_versions) this.insert('page_versions', v);
      const setLive = this.db.prepare('UPDATE pages SET live_version_id = ? WHERE id = ?');
      for (const page of payload.tables.pages) if (page.live_version_id != null) setLive.run(page.live_version_id, page.id);
      // Ein Element kann inzwischen mit seiner ID woanders zurück sein (Version einer anderen Seite wiederhergestellt) –
      // dann bekommt es hier eine neue ID, und seine Übersetzungen ziehen mit
      const newIds = new Map<number, number>();
      const taken = this.db.prepare('SELECT 1 FROM content_elements WHERE id = ?');
      for (const e of payload.tables.content_elements) {
        if (!taken.get(e.id)) this.insert('content_elements', e);
        else {
          const { id: oldId, ...rest } = e;
          newIds.set(oldId as number, this.insert('content_elements', rest));
        }
      }
      for (const t of payload.tables.element_translations) {
        const moved = newIds.get(t.element_id as number);
        this.insert('element_translations', moved === undefined ? t : { ...t, element_id: moved });
      }
      for (const t of payload.tables.page_translations) this.insert('page_translations', publish ? t : { ...t, status: 'draft' });
      for (const c of payload.tables.comments ?? []) {
        const moved = newIds.get(c.element_id as number);
        this.insert('comments', moved === undefined ? c : { ...c, element_id: moved });
      }
      // Weiterleitungen nur, wo der alte Pfad noch frei ist
      for (const r of payload.tables.redirects) this.insert('redirects', r, true);

      // Slug: in der Ebene und als Pfad eindeutig (inzwischen kann dort etwas anderes liegen)
      const base = String(payload.tables.pages[0]!.slug);
      const setSlug = this.db.prepare('UPDATE pages SET slug = ? WHERE id = ?');
      let slug = base;
      const candidate = (n: number) => (n === 1 ? this.pages.freeSlug(parentId, base, payload.rootId) : `${base}-${n}`);
      const pathsFree = (languages: boolean) => {
        try {
          this.pages.assertPathsValid(ids, { languages });
          return true;
        } catch (err) {
          if (err instanceof HttpError && err.statusCode === 409) return false;
          throw err;
        }
      };
      // 1. Zuerst nur der Slug der Seite: Passt einer in allen Sprachen, bleiben alle Übersetzungen, wie sie waren
      let found = false;
      let firstFree = 0; // erster Slug, der in der Standardsprache frei ist
      for (let n = 1; n <= 30 && !found; n++) {
        setSlug.run((slug = candidate(n)), payload.rootId);
        found = pathsFree(true);
        if (!found && !firstFree && pathsFree(false)) firstFree = n;
      }
      // 2. Übrig bleiben übersetzte Adressen, die inzwischen eine andere Seite hat: Die zurückgeholte Übersetzung weicht
      //    aus (freie Adresse, als Entwurf) – beginnend beim ersten Slug, der in der Standardsprache passt
      const translations = new Map<string, { pageId: number; lang: string; slug: string }>();
      for (let n = firstFree || 1; n <= 30 && !found; n++) {
        setSlug.run((slug = candidate(n)), payload.rootId);
        for (const t of this.makeRoom(ids)) translations.set(`${t.pageId}:${t.lang}`, t);
        found = pathsFree(true);
      }
      if (!found) this.pages.assertPathsValid(ids); // nennt den Pfad, der im Weg ist
      // Wieder an die alte Stelle der Ebene einreihen
      const siblings = this.db.prepare('SELECT id FROM pages WHERE parent_id IS ? ORDER BY sorting, id = ? DESC, id').all(parentId, payload.rootId) as { id: number }[];
      const setSorting = this.db.prepare('UPDATE pages SET sorting = ? WHERE id = ?');
      siblings.forEach((s, i) => setSorting.run(i, s.id));

      this.db.prepare('DELETE FROM trash WHERE id = ?').run(id);
      return { kind: 'page' as const, id: payload.rootId, title: entry.title, moved, renamed: slug !== base, translations: [...translations.values()] };
    })();
  }

  /** Endgültig löschen */
  purge(id: number): TrashEntry {
    const entry = this.get(id);
    this.db.prepare('DELETE FROM trash WHERE id = ?').run(id);
    return entry;
  }

  /** Was länger als TRASH_KEEP_DAYS im Papierkorb liegt, wird endgültig gelöscht */
  purgeExpired(): number {
    const limit = new Date(Date.now() - TRASH_KEEP_DAYS * 86_400_000).toISOString();
    return this.db.prepare('DELETE FROM trash WHERE deleted_at < ?').run(limit).changes;
  }
}
