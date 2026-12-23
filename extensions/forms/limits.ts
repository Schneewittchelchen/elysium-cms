import type { ExtensionContext } from '@elysium/server/extension';
import { LIMITS, LINK, LINK_MARKUP, type Form, type Entry } from './common';

/** Schutz vor Werbung und Flut: erkennen, begrenzen, Platz schaffen */
export type Limits = ReturnType<typeof createLimits>;

export function createLimits(ctx: ExtensionContext) {
  /** Sieht die Einsendung nach Werbung aus? Dann wird sie gespeichert, aber nicht gemailt (das Mail-Limit bleibt für echte) */
  const looksLikeSpam = (entries: Entry[]) => {
    const text = entries.map((e) => e.value).join('\n');
    return LINK_MARKUP.test(text) || (text.match(LINK)?.length ?? 0) >= 3;
  };
  /**
   * Höchstens LIMITS.keep Einsendungen: Zuerst gibt der vollste Tag seine ältesten ab, solange er über LIMITS.floodDay
   * liegt – eine Flut verdrängt so nicht die Tage davor. Sonst fallen die ältesten weg.
   */
  const trimFlood = () => {
    const { c } = ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE spam = 0').get() as { c: number };
    let over = c - LIMITS.keep;
    let removed = 0;
    while (over > 0) {
      const day = ctx.db
        .prepare('SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS c FROM ext_forms_submissions WHERE spam = 0 GROUP BY day HAVING c > ? ORDER BY c DESC, day LIMIT 1')
        .get(LIMITS.floodDay) as { day: string; c: number } | undefined;
      if (!day) break;
      const n = ctx.db
        .prepare('DELETE FROM ext_forms_submissions WHERE id IN (SELECT id FROM ext_forms_submissions WHERE spam = 0 AND substr(created_at, 1, 10) = ? ORDER BY id LIMIT ?)')
        .run(day.day, Math.min(over, day.c - LIMITS.floodDay)).changes;
      over -= n;
      removed += n;
    }
    return removed;
  };
  /** Die ältesten über `keep` hinaus löschen – Spamverdacht zählt getrennt (LIMITS.keepSpam) */
  const trimOne = (spam: 0 | 1, keep: number) =>
    ctx.db.prepare('DELETE FROM ext_forms_submissions WHERE id IN (SELECT id FROM ext_forms_submissions WHERE spam = ? ORDER BY id DESC LIMIT -1 OFFSET ?)').run(spam, keep).changes;
  const trim = () => trimFlood() + trimOne(0, LIMITS.keep) + trimOne(1, LIMITS.keepSpam);
  /** Meldungen an die eingestellte Adresse auch bei Spamverdacht – aber höchstens LIMITS.perFormHour in der Stunde */
  const spamFlood = () =>
    (ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE created_at >= ? AND spam = 1').get(new Date(Date.now() - 3_600_000).toISOString()) as { c: number }).c > LIMITS.perFormHour;
  /** Ist für dieses Formular (oder für alle zusammen) die Grenze dieser Stunde erreicht? Spamverdacht zählt nicht mit. */
  function flooded(elementId: number, form: Form): boolean {
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const all = ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE created_at >= ? AND spam = 0').get(since) as { c: number };
    if (all.c >= LIMITS.allHour) return true;
    const own = (
      form.id !== null
        ? ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE created_at >= ? AND spam = 0 AND form_id = ?').get(since, form.id)
        : ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_forms_submissions WHERE created_at >= ? AND spam = 0 AND form_id IS NULL AND element_id = ?').get(since, elementId)
    ) as { c: number };
    return own.c >= LIMITS.perFormHour;
  }
  /** Höchstens einmal in der Stunde ins Protokoll – eine Flut soll nicht auch noch das Protokoll füllen */
  const warnedAt = new Map<string, number>();
  const warnOnce = (key: string, msg: string) => {
    if (Date.now() - (warnedAt.get(key) ?? 0) < 3_600_000) return;
    warnedAt.set(key, Date.now());
    ctx.log.warn(msg);
  };

  return { looksLikeSpam, trim, spamFlood, flooded, warnOnce };
}
