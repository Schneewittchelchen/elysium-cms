import type { AppConfig } from '../config';
import { restoreBackup } from './backups';
import { serverState } from './update-cli';

/**
 * Sicherung zurückspielen aus dem Terminal: `npm run cli -- restore <name> [--yes] [--force]`.
 *
 * Nur bei gestopptem Server: Läuft er, schreibt er weiter in die Datenbank, die gerade ersetzt wird – das kann sie
 * beschädigen. Erkannt wird der laufende Server wie beim Update (antwortet `<Adresse>/api/meta`?). `--yes` spart nur
 * die Rückfrage; über die Erkennung hinweg hilft allein `--force` (z. B. wenn ein anderes Programm den Port belegt).
 *
 * Rückgabe: Exit-Code, 0 = zurückgespielt, 1 = abgelehnt, abgebrochen oder fehlgeschlagen.
 */
export const RESTORE_MESSAGES = {
  usage: 'Name fehlt: npm run cli -- restore <name>  (Liste: npm run cli -- backups)',
  running: 'Elysium CMS läuft gerade. Beende zuerst den Server (im Fenster, in dem er läuft, mit Strg+C) und spiele die Sicherung dann zurück – sonst kann die Datenbank beschädigt werden.',
  forceHint: 'Läuft Elysium CMS sicher nicht (und ein anderes Programm belegt den Port), geht es mit: npm run cli -- restore {0} --force',
  forced: 'Achtung: Unter der eingestellten Adresse antwortet ein Elysium CMS – zurückgespielt wird trotzdem (--force).',
  unknown: 'Unter der eingestellten Adresse kam keine rechtzeitige Antwort – ob Elysium CMS läuft, ist unklar. Bitte beende den Server sicher und versuche es dann erneut.',
  forcedUnknown: 'Achtung: Ob Elysium CMS läuft, ist unklar – zurückgespielt wird trotzdem (--force).',
  ask: 'Sicherung {0} zurückspielen? Der jetzige Stand der Datenbank bleibt als Datei daneben erhalten.',
  needYes: 'Ohne Rückfrage zurückspielen: npm run cli -- restore {0} --yes',
  aborted: 'Abgebrochen.',
  done: 'Zurückgespielt: {0} Seiten, {1} fehlende Dateien wiederhergestellt.',
  previous: 'Bisheriger Stand: {0}',
  signedOut:
    'Alle Anmeldungen wurden beendet – bitte neu anmelden. Konten, Passwörter und API-Tokens sind jetzt auf dem Stand der Sicherung: Wurde seitdem ein Passwort geändert oder ein Token gelöscht, bitte das noch einmal tun.',
  restart: 'Jetzt den Server wieder starten.',
  failed: 'Fehler: {0}',
} as const;

const fill = (template: string, ...args: (string | number)[]) => template.replace(/\{(\d+)\}/g, (all, i: string) => String(args[Number(i)] ?? all));

export interface RestoreCliOptions {
  config: AppConfig;
  /** Umgebung (Standard: process.env) – für PORT/HOST der Server-Erkennung */
  env?: NodeJS.ProcessEnv;
  /** Gibt eine Zeile aus (Standard: console.log) */
  say?: (line: string) => void;
  /** Rückfrage im Terminal; null: keine möglich (dann nur mit --yes) */
  confirm?: ((question: string) => Promise<boolean>) | null;
  /** Läuft der Server? (Standard: antwortet `<Adresse>/api/meta`; 'unknown' = keine Antwort in der Wartezeit) */
  serverRunning?: () => Promise<boolean | 'unknown'>;
}

export async function restoreCommand(args: string[], opts: RestoreCliOptions): Promise<number> {
  const say = opts.say ?? ((line: string) => console.log(line));
  const name = args.find((a) => !a.startsWith('--'));
  if (!name) {
    say(RESTORE_MESSAGES.usage);
    return 1;
  }
  const force = args.includes('--force');
  const probe = opts.serverRunning ?? (async () => ({ running: true, stopped: false, unknown: 'unknown' as const })[await serverState(opts.config, opts.env)]);
  /** true = weiter; sonst ist der Grund schon ausgegeben */
  const serverStopped = async () => {
    const state = await probe();
    if (state === false) return true;
    if (!force) {
      say(state === 'unknown' ? RESTORE_MESSAGES.unknown : RESTORE_MESSAGES.running);
      say(fill(RESTORE_MESSAGES.forceHint, name));
      return false;
    }
    say(state === 'unknown' ? RESTORE_MESSAGES.forcedUnknown : RESTORE_MESSAGES.forced);
    return true;
  };
  if (!(await serverStopped())) return 1;
  if (!args.includes('--yes')) {
    if (!opts.confirm) {
      say(fill(RESTORE_MESSAGES.needYes, name));
      return 1;
    }
    if (!(await opts.confirm(fill(RESTORE_MESSAGES.ask, name)))) {
      say(RESTORE_MESSAGES.aborted);
      return 1;
    }
    // Während der Rückfrage kann der Server gestartet worden sein
    if (!force && !(await serverStopped())) return 1;
  }
  try {
    const res = restoreBackup(opts.config, name);
    say(fill(RESTORE_MESSAGES.done, res.pages, res.filesRestored));
    if (res.previous) say(fill(RESTORE_MESSAGES.previous, res.previous));
    say(RESTORE_MESSAGES.signedOut);
    say(RESTORE_MESSAGES.restart);
    return 0;
  } catch (err) {
    say(fill(RESTORE_MESSAGES.failed, (err as Error).message));
    return 1;
  }
}
