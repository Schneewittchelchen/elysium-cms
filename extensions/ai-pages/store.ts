import type { ElementSnapshot, ExtensionContext } from '@elysium/server/extension';
import type { Json } from './access';

/**
 * Verlauf der Aufträge – in einer eigenen Tabelle, damit er einen Neustart übersteht. Zu jedem Auftrag gehört ein
 * Protokoll der ausgeführten Schritte samt dem, was nötig ist, um sie zurückzunehmen.
 */

/** Ein ausgeführter Schritt mit den Angaben zum Zurücknehmen (in der Reihenfolge der Ausführung) */
export type JournalEntry =
  | { t: 'page.create'; id: number }
  | { t: 'page.update'; id: number; title: string; seoTitle: string | null; seoDescription: string | null }
  | { t: 'page.delete'; trashId: number; title: string }
  | { t: 'element.create'; id: number }
  | { t: 'element.update'; id: number; data: Json }
  /** Element exakt auf den früheren Stand zurücksetzen – auch wenn der (z. B. noch leer) heute nicht speicherbar wäre */
  | { t: 'element.reset'; snapshot: ElementSnapshot }
  | { t: 'element.delete'; snapshot: ElementSnapshot }
  | { t: 'order'; pageId: number; ids: number[] }
  | { t: 'image.create'; id: number }
  | { t: 'type.create'; key: string }
  | { t: 'record.create'; id: number };

/** Eine Zeile der Übersicht „Was geändert wurde“ */
export interface Change {
  label: string;
  note: string;
  /** Pfad im Backend, unter dem man sich das Ergebnis ansehen kann */
  to?: string;
}

export type RunStatus = 'running' | 'waiting' | 'done' | 'nothing' | 'failed' | 'cancelled' | 'undone';

export interface Run {
  id: number;
  startedAt: string;
  userId: number | null;
  userName: string;
  prompt: string;
  status: RunStatus;
  result: string;
  changes: Change[];
  journal: JournalEntry[];
}

interface Row {
  id: number;
  started_at: string;
  user_id: number | null;
  user_name: string;
  prompt: string;
  status: string;
  result: string;
  changes: string;
  journal: string;
}

const parse = <T>(json: string, fallback: T): T => {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
};
const toRun = (r: Row): Run => ({
  id: r.id,
  startedAt: r.started_at,
  userId: r.user_id,
  userName: r.user_name,
  prompt: r.prompt,
  status: r.status as RunStatus,
  result: r.result,
  changes: parse<Change[]>(r.changes, []),
  journal: parse<JournalEntry[]>(r.journal, []),
});

export const KEEP_RUNS = 50;

export function createStore(db: ExtensionContext['db']) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ext_ai_pages_runs (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      user_id    INTEGER,
      user_name  TEXT NOT NULL DEFAULT '',
      prompt     TEXT NOT NULL,
      status     TEXT NOT NULL,
      result     TEXT NOT NULL DEFAULT '',
      changes    TEXT NOT NULL DEFAULT '[]',
      journal    TEXT NOT NULL DEFAULT '[]'
    )
  `);
  // Was beim letzten Herunterfahren noch lief oder auf eine Bestätigung wartete, kann nicht mehr weiterlaufen
  db.prepare("UPDATE ext_ai_pages_runs SET status = 'failed', result = 'Der Server wurde währenddessen neu gestartet. ' || result WHERE status IN ('running', 'waiting')").run();

  return {
    create(userId: number, userName: string, prompt: string): Run {
      const res = db
        .prepare("INSERT INTO ext_ai_pages_runs (started_at, user_id, user_name, prompt, status) VALUES (?, ?, ?, ?, 'running')")
        .run(new Date().toISOString(), userId, userName, prompt);
      // Nur die letzten Aufträge aufbewahren
      db.prepare('DELETE FROM ext_ai_pages_runs WHERE id <= ?').run(Number(res.lastInsertRowid) - KEEP_RUNS);
      return this.get(Number(res.lastInsertRowid))!;
    },
    save(run: Run) {
      db.prepare('UPDATE ext_ai_pages_runs SET status = ?, result = ?, changes = ?, journal = ? WHERE id = ?').run(
        run.status,
        run.result,
        JSON.stringify(run.changes),
        JSON.stringify(run.journal),
        run.id,
      );
    },
    get(id: number): Run | null {
      const row = db.prepare('SELECT * FROM ext_ai_pages_runs WHERE id = ?').get(id) as Row | undefined;
      return row ? toRun(row) : null;
    },
    list(limit = 12): Run[] {
      return (db.prepare('SELECT * FROM ext_ai_pages_runs ORDER BY id DESC LIMIT ?').all(limit) as Row[]).map(toRun);
    },
  };
}
