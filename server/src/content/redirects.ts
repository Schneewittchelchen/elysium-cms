import type { DB } from '../db/connection';
import { now } from '../db/connection';
import { badRequest, conflict, notFound } from '../lib/errors';
import { isSafeUrl } from '../lib/text';
import { normalizePath } from './delivery';

export interface RedirectRecord {
  id: number;
  fromPath: string;
  toPageId: number | null;
  toLang: string;
  toUrl: string | null;
  statusCode: 301 | 302;
  auto: boolean;
  hits: number;
  lastHitAt: string | null;
  createdAt: string;
}

interface Row {
  id: number;
  from_path: string;
  to_page_id: number | null;
  to_lang: string;
  to_url: string | null;
  status_code: number;
  auto: number;
  hits: number;
  last_hit_at: string | null;
  created_at: string;
}

const toRecord = (r: Row): RedirectRecord => ({
  id: r.id,
  fromPath: r.from_path,
  toPageId: r.to_page_id,
  toLang: r.to_lang,
  toUrl: r.to_url,
  statusCode: r.status_code === 302 ? 302 : 301,
  auto: !!r.auto,
  hits: r.hits,
  lastHitAt: r.last_hit_at,
  createdAt: r.created_at,
});

/**
 * Weiterleitungen. Automatische zeigen auf eine Seiten-ID (nicht auf einen Pfad),
 * damit nach mehrfachem Verschieben keine Ketten entstehen.
 */
export class RedirectService {
  constructor(private readonly db: DB) {}

  list(): RedirectRecord[] {
    return (this.db.prepare('SELECT * FROM redirects ORDER BY created_at DESC, id DESC').all() as Row[]).map(toRecord);
  }

  find(path: string): RedirectRecord | null {
    const row = this.db.prepare('SELECT * FROM redirects WHERE from_path = ?').get(normalizePath(path)) as Row | undefined;
    return row ? toRecord(row) : null;
  }

  hit(id: number) {
    this.db.prepare('UPDATE redirects SET hits = hits + 1, last_hit_at = ? WHERE id = ?').run(now(), id);
  }

  create(input: { fromPath: string; toPageId?: number | null; toLang?: string; toUrl?: string | null; statusCode?: number }, auto = false) {
    const from = normalizePath(input.fromPath);
    if (from === '/') throw badRequest('Die Startseite kann nicht weitergeleitet werden.');
    if (!input.toPageId && !input.toUrl) throw badRequest('Ziel fehlt.');
    // Beides zugleich wäre mehrdeutig (die Adresse gewänne) und ließe eine fremde Adresse hinter einer Seite verschwinden
    if (input.toPageId && input.toUrl) throw badRequest('Bitte entweder eine Seite oder eine Adresse als Ziel wählen, nicht beides.');
    if (input.toUrl) {
      // Nur echte Adressen bzw. Pfade – „mailto:“ & Co. ergeben keine Weiterleitung
      if (!isSafeUrl(input.toUrl) || !/^(https?:\/\/|\/)/i.test(input.toUrl.trim())) throw badRequest('Ziel-URL muss mit http(s):// oder / beginnen.');
      if (input.toUrl.trim().startsWith('/') && normalizePath(input.toUrl) === from) throw badRequest('Eine Weiterleitung kann nicht auf sich selbst zeigen.');
    }
    if (!auto && this.find(from)) throw conflict(`Für „${from}“ gibt es schon eine Weiterleitung.`);
    // Automatische Weiterleitungen (durch Umbenennen/Verschieben) überschreiben nie eine von Hand angelegte
    if (auto && this.db.prepare('SELECT 1 FROM redirects WHERE from_path = ? AND auto = 0').get(from)) return this.find(from)!;
    this.db
      .prepare(
        `INSERT INTO redirects (from_path, to_page_id, to_lang, to_url, status_code, auto, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(from_path) DO UPDATE SET to_page_id = excluded.to_page_id, to_lang = excluded.to_lang, to_url = excluded.to_url,
           status_code = excluded.status_code, auto = excluded.auto`,
      )
      .run(from, input.toPageId ?? null, input.toLang ?? '', input.toUrl ?? null, input.statusCode === 302 ? 302 : 301, auto ? 1 : 0, now());
    return this.find(from)!;
  }


  delete(id: number) {
    if (this.db.prepare('DELETE FROM redirects WHERE id = ?').run(id).changes === 0) throw notFound('Weiterleitung nicht gefunden.');
  }

  /**
   * Vergleicht Pfade vor/nach einer Änderung (pro Sprache) und legt für jeden
   * geänderten Pfad eine 301 auf die Seite an. Weiterleitungen, deren Quelle
   * jetzt wieder eine öffentliche Seite ist, werden entfernt (`visible`) – ein Entwurf nimmt Besuchern nichts weg.
   */
  recordChanges(before: Map<string, Map<number, string>>, after: Map<string, Map<number, string>>, visible: Map<string, Map<number, string>>) {
    let created = 0;
    // Startseiten der eingerichteten Sprachen („/en“) – andere kurze Adressen wie „/tv“ sind gewöhnliche Seiten
    const homes = new Set([...before.keys()].map((lang) => `/${lang}`));
    this.db.transaction(() => {
      for (const [lang, oldPaths] of before) {
        const newPaths = after.get(lang);
        if (!newPaths) continue;
        for (const [id, oldPath] of oldPaths) {
          const newPath = newPaths.get(id);
          if (!newPath || newPath === oldPath || oldPath === '/' || homes.has(oldPath)) continue;
          this.create({ fromPath: oldPath, toPageId: id, toLang: lang }, true);
          created++;
        }
      }
      const current = new Set<string>();
      for (const paths of visible.values()) for (const p of paths.values()) current.add(p);
      // Nur automatische aufräumen: Von Hand angelegte bleiben (sie greifen ohnehin nur, solange dort keine sichtbare Seite liegt)
      const del = this.db.prepare('DELETE FROM redirects WHERE from_path = ? AND auto = 1');
      for (const p of current) del.run(p);
    })();
    return created;
  }
}
