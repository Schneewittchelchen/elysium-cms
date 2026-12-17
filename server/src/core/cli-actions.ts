import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { importContent } from '../content/transfer';
import { stripLocation } from '../lib/exif';
import { now } from '../db/connection';
import type { DB } from '../db/connection';
import { voidLinks } from '../auth/links';
import type { AppContext } from './context';

/**
 * Die Arbeit einzelner CLI-Befehle ohne Terminal-Dialog (cli.ts fragt nach und gibt aus) – so lässt sie sich testen.
 */

/** Läuft Elysium CMS im Container? (wie beim Update-Assistenten: Variable des Images oder Docker-Kennung) */
export const inDocker = () => process.env.ELYSIUM_DOCKER === '1' || fs.existsSync('/.dockerenv');

/** Darf dieser Prozess in den Ordner schreiben? */
export function writableDir(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Wohin `export` schreibt: eine angegebene Datei, wie sie ist. Ohne Angabe wie bisher `elysium-export-<datum>.json`
 * im aktuellen Ordner – außer im Container (dort gehören die Programmdateien root, beschreibbar ist nur der
 * Datenordner) oder wenn der aktuelle Ordner nicht beschreibbar ist: dann in den Datenordner.
 */
export function exportTarget(given: string | undefined, opts: { cwd: string; dataDir: string; docker: boolean; writable: (dir: string) => boolean; now?: Date }): string {
  if (given) return given;
  const name = `elysium-export-${(opts.now ?? new Date()).toISOString().slice(0, 10)}.json`;
  return opts.docker || !opts.writable(opts.cwd) ? path.join(opts.dataDir, name) : name;
}

/** `import <datei> [--replace] [--parent <id>] [--publish]` auswerten; wirft mit verständlichem Grund */
export function importOptions(args: string[]) {
  const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--parent');
  if (!file) throw new Error('Datei fehlt: npm run cli -- import export.json [--replace] [--parent <id>]');
  const at = args.indexOf('--parent');
  let parentId: number | null = null;
  if (at >= 0) {
    const raw = args[at + 1] ?? '';
    if (!/^[1-9]\d{0,9}$/.test(raw)) throw new Error('Nach --parent gehört die Nummer (ID) der Seite, unter der importiert wird, z. B. --parent 12.');
    parentId = Number(raw);
  }
  return { file, mode: args.includes('--replace') ? ('replace' as const) : ('merge' as const), parentId, keepStatus: args.includes('--publish') };
}

/**
 * Inhalte importieren. „Ersetzen“ löscht alle Seiten, Weiterleitungen und Datensätze ohne Papierkorb – deshalb legt es
 * vorher eine Sicherung an, wie im Backend. Klappt die nicht, wird nichts geändert.
 */
export async function importFromCli(ctx: AppContext, bundle: unknown, opts: ReturnType<typeof importOptions>) {
  let backup: string | null = null;
  if (opts.mode === 'replace') {
    try {
      backup = (await ctx.backups.create('auto')).name;
    } catch (err) {
      throw new Error(`Vor dem Ersetzen legt Elysium CMS eine Sicherung an – das hat nicht geklappt (${(err as Error).message}). Es wurde nichts geändert.`);
    }
  }
  const result = importContent(ctx, bundle, { mode: opts.mode, parentId: opts.parentId, userId: null, keepStatus: opts.keepStatus });
  return { ...result, backup };
}

/**
 * Neues Passwort setzen und eine Sperre nach Fehlversuchen aufheben. Ein von einer Administratorin deaktiviertes
 * Konto bleibt deaktiviert – außer `activate` ist ausdrücklich gesetzt. Gibt zurück, ob das Konto danach aktiv ist.
 */
export function setPasswordFromCli(db: DB, userId: number, hash: string, activate: boolean): { active: boolean } {
  db.prepare(`UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL, invited_at = NULL${activate ? ', is_active = 1' : ''}, updated_at = ? WHERE id = ?`).run(hash, now(), userId);
  // Offene Links (Zurücksetzen, Einladung) setzen danach nichts mehr; eine offene Einladung ist damit erledigt
  voidLinks(db, userId);
  const row = db.prepare('SELECT is_active FROM users WHERE id = ?').get(userId) as { is_active: number } | undefined;
  return { active: row?.is_active === 1 };
}

/**
 * Standort aus schon gespeicherten Bildern entfernen (vor 0.6.1 nur bei JPEG-EXIF). Jede geänderte Datei wird neu
 * geschrieben und dann ausgetauscht: Sicherungen, die sie per Hardlink enthalten, behalten ihre eigene Fassung, und
 * wer die Datei gerade abruft, bekommt sie vollständig (alt oder neu). Mehrfaches Ausführen ändert nichts mehr.
 */
export function stripLocationsFromCli(ctx: AppContext): { checked: number; cleaned: number; failed: number } {
  const rows = ctx.db.prepare("SELECT id FROM media WHERE mime IN ('image/jpeg', 'image/png', 'image/webp', 'image/avif') ORDER BY id").all() as { id: number }[];
  let cleaned = 0;
  let failed = 0;
  for (const { id } of rows) {
    const media = ctx.media.get(id);
    if (!media) continue;
    const file = ctx.media.filePath(media);
    try {
      const input = fs.readFileSync(file);
      const { buf } = stripLocation(input);
      if (buf === input) continue;
      const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, buf, { mode: 0o640, flag: 'wx' });
      fs.renameSync(tmp, file);
      ctx.db.prepare('UPDATE media SET size = ? WHERE id = ?').run(buf.length, id);
      ctx.media.clearVariants(media.filename);
      cleaned++;
    } catch {
      failed++; // fehlt, unlesbar oder zu ungewöhnlich aufgebaut – bleibt, wie es ist
    }
  }
  return { checked: rows.length, cleaned, failed };
}
