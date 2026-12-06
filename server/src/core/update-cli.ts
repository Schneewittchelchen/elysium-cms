import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import type { AppConfig } from '../config';
import { openDatabase } from '../db/connection';
import { HttpError } from '../lib/errors';
import { previousDir, readSwapRecord, restoreFiles, restorePrevious, saveResult, serverUrl, swap, type Handover } from '../../launcher.mjs';
import { restoreBackup } from './backups';
import { createContext, type AppContext } from './context';
import { MESSAGES, type UpdateRunnerOptions } from './update-runner';
import { breakingNotes, updatesDirOf, type Blocker, type UpdateStatus, type UpdateStep } from './updates';

/**
 * Update aus dem Terminal: `npm run cli -- update [--check | --rollback] [--yes]`.
 *
 * Gleiche Schritte wie der Update-Assistent im Backend (`UpdateRunner`: Herunterladen, Prüfen, Vorbereiten,
 * Probelauf, Sicherung). Am Ende übernimmt die CLI die Rolle des Wächters (`server/launcher.mjs`): Statt mit dem
 * Neustart-Code 75 zu enden, tauscht sie die Dateien selbst (`swap`) – der Server läuft ja nicht. Läuft er doch,
 * lehnt die CLI ab: Unter einem laufenden Server werden keine Dateien getauscht.
 *
 * Gestartet wird die neue Version danach mit `npm start`. Die Datenbank baut erst sie beim Start um – scheitert das
 * Tauschen, muss also nur die Dateien zurück, nie die Sicherung (wie beim Wächter). Ein Wächter ist für die CLI
 * deshalb keine Voraussetzung (sie ist die Alternative zu ihm); die übrigen Gründe gegen ein Update gelten.
 *
 * Ausgabe: kurze deutsche Zeilen, nie ein Stacktrace – Technisches steht in `<Datenordner>/update-cli.log`.
 * Rückgabe: Exit-Code, 0 = erledigt bzw. aktuell, 1 = abgelehnt oder fehlgeschlagen.
 */

export const CLI_MESSAGES = {
  running: 'Elysium CMS läuft gerade. Starte das Update im Backend unter Einstellungen → Update, oder beende den Server und versuche es dann erneut.',
  done: 'Fertig – starte Elysium CMS jetzt mit npm start.',
  pending: 'Ein früheres Update ist noch nicht abgeschlossen. Starte Elysium CMS einmal mit npm start – das bringt es zu Ende. Danach kannst du es erneut versuchen.',
  checking: 'Sehe nach neuen Versionen …',
  checkFailed: 'Es ließ sich nicht nach neuen Versionen sehen. Bitte prüfe die Internetverbindung und versuche es später noch einmal.',
  current: 'Elysium CMS {0} ist aktuell.',
  available: 'Version {0} ist da (installiert: {1}).',
  howTo: 'Aktualisieren (Server vorher beenden): npm run cli -- update',
  breakingHint: 'Sie bringt größere Änderungen mit – bitte lies vor dem Update die Hinweise.',
  notPossible: 'Ein Update ist hier nicht möglich:',
  rollbackNotPossible: 'Zurück zur vorherigen Version geht hier nicht:',
  breaking: 'Diese Version bringt größere Änderungen mit. Bitte lies die Hinweise:',
  breakingAsk: 'Hast du die Hinweise gelesen und willst jetzt aktualisieren?',
  breakingYes: 'Wenn du die Hinweise gelesen hast, starte das Update mit: npm run cli -- update --yes',
  changed: 'Diese Programmdateien wurden von Hand geändert. Das Update ersetzt sie, die bisherigen Fassungen bleiben aufbewahrt:',
  aborted: 'Abgebrochen – es wurde nichts verändert.',
  swapFailed: 'Die Dateien der neuen Version ließen sich nicht einsetzen. Die bisherige Version ist unverändert geblieben.',
  swapFailedPartly: 'Die Dateien der neuen Version ließen sich nicht einsetzen, und die bisherige Version ließ sich nicht vollständig wiederherstellen. Ihre Dateien liegen in {0}.',
  updated: 'Version {0} ist eingespielt.',
  details: 'Technische Einzelheiten stehen in {0}.',
  unexpected: 'Das hat nicht geklappt: {0}',
  rollbackTo: 'Zurück zu Version {0} (installiert: {1}).',
  rollbackBackup: 'Das Update hat die Datenbank umgebaut. Zurück geht es nur zusammen mit der Sicherung „{0}“ von vor dem Update – was seitdem geändert wurde, geht dabei verloren.',
  rollbackAsk: 'Sicherung zurückspielen und zur vorherigen Version zurückkehren?',
  rollbackYes: 'Wenn das in Ordnung ist: npm run cli -- update --rollback --yes',
  rollbackFiles: 'Hole die Dateien von Version {0} zurück …',
  rollbackRestore: 'Spiele die Sicherung {0} zurück …',
  // Wie beim Wächter (launcher.mjs), damit Protokoll und Backend dasselbe zeigen
  rollbackFilesFailed: 'Die vorherige Version ließ sich nicht vollständig wiederherstellen.',
  rollbackDbFailed: 'Die Inhalte ließen sich nicht auf den Stand vor dem Update zurücksetzen. Bitte die Sicherung von Hand zurückspielen: npm run cli -- restore {0}',
  rolledBack: 'Version {0} ist wiederhergestellt.',
} as const;

/** Fortschritt als Zeile je Schritt des Update-Ablaufs */
const STEP_LINES: Record<UpdateStep, string> = {
  check: 'Prüfe den freien Speicherplatz …',
  download: 'Lade die neue Version herunter …',
  prepare: 'Bereite die neue Version vor …',
  trial: 'Starte die neue Version zur Probe …',
  backup: 'Lege eine Sicherung an …',
  handover: 'Tausche die Programmdateien …',
};

/** Was gegen ein Update spricht – ohne „kein Wächter“: Die CLI ist die Alternative zum Wächter */
const BLOCKERS: Record<Exclude<Blocker, 'no-launcher'>, string> = {
  docker: 'Elysium CMS läuft in einem Docker-Container. Aktualisiere stattdessen das Image (z. B. mit docker compose pull) und starte den Container neu.',
  git: 'Der Projektordner ist ein Git-Checkout. Aktualisiere stattdessen mit git pull und npm install.',
  readonly: 'Elysium CMS darf seinen Projektordner nicht beschreiben. Bitte die Schreibrechte prüfen.',
  'check-disabled': 'Das Nachsehen nach neuen Versionen ist abgeschaltet (ELYSIUM_UPDATE_CHECK=false).',
};

const fill = (template: string, ...args: string[]) => template.replace(/\{(\d+)\}/g, (all, i: string) => args[Number(i)] ?? all);

export interface UpdateCliOptions {
  config: AppConfig;
  /** Umgebung (Standard: process.env) – für PORT/HOST der Server-Erkennung und die Regeln des Wächters */
  env?: NodeJS.ProcessEnv;
  /** Gibt eine Zeile aus (Standard: console.log) */
  say?: (line: string) => void;
  /** Rückfrage im Terminal; null: keine möglich (dann nur mit --yes) */
  confirm?: ((question: string) => Promise<boolean>) | null;
  /** Läuft der Server? (Standard: antwortet `<serverUrl>/api/meta` mit 200) */
  serverRunning?: () => Promise<boolean>;
  /** Kontext öffnen (Standard: Datenbank aus der Konfiguration, Log in `<Datenordner>/update-cli.log`) */
  open?: (config: AppConfig, runner: Partial<UpdateRunnerOptions>) => AppContext;
}

/** Antwortet unter `url` ein Elysium CMS? Kurze Wartezeit – ohne Server ist der Port meist sofort zu. */
async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/meta`, { signal: AbortSignal.timeout(1500) });
    await res.body?.cancel().catch(() => {});
    return res.ok;
  } catch {
    return false;
  }
}

const logFileOf = (config: AppConfig) => path.join(config.dataDir, 'update-cli.log');

function defaultOpen(config: AppConfig, runner: Partial<UpdateRunnerOptions>): AppContext {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const log = Fastify({ logger: { level: 'info', file: logFileOf(config) } }).log;
  return createContext(openDatabase(config.dbFile), config, log, { updateRunner: runner });
}

export async function updateCommand(args: string[], opts: UpdateCliOptions): Promise<number> {
  const say = opts.say ?? ((line: string) => console.log(line));
  const mode = args.includes('--rollback') ? 'rollback' : args.includes('--check') ? 'check' : 'update';
  const yes = args.includes('--yes');
  // Die CLI übernimmt die Rolle des Wächters – „kein Wächter“ hält sie nicht auf
  const config: AppConfig = { ...opts.config, launcher: true };
  const root = config.projectDir;
  const baseEnv = opts.env ?? process.env;
  // Für Tauschen und Zurückholen: derselbe Datenordner wie in der Konfiguration (nie anfassen!)
  const env: NodeJS.ProcessEnv = { ...baseEnv, ELYSIUM_DATA_DIR: config.dataDir };
  const updates = updatesDirOf(config);
  const handoverFile = path.join(updates, 'handover.json');

  if (mode !== 'check') {
    const running = await (opts.serverRunning ?? (() => answers(serverUrl(root, baseEnv))))();
    if (running) {
      say(CLI_MESSAGES.running);
      return 1;
    }
    // Eine liegengebliebene Übergabe bringt der Wächter zu Ende (er kann die neue Version auch prüfen)
    if (fs.existsSync(handoverFile)) {
      say(CLI_MESSAGES.pending);
      return 1;
    }
  }

  let printSteps = false;
  const ctx = (opts.open ?? defaultOpen)(config, {
    // Kein Neustart: Den Tausch macht die CLI selbst, sobald der Ablauf fertig ist
    exit: () => {},
    exitDelayMs: 0,
    onStep: (step) => {
      if (printSteps) say(STEP_LINES[step]);
    },
  });
  const details = () => say(fill(CLI_MESSAGES.details, logFileOf(config)));
  const dropHandover = () => fs.rmSync(handoverFile, { force: true });

  /** Gründe gegen ein Update ausgeben; true, wenn es welche gibt */
  const blocked = (blockers: Blocker[], heading: string = CLI_MESSAGES.notPossible) => {
    const list = blockers.filter((b): b is Exclude<Blocker, 'no-launcher'> => b !== 'no-launcher');
    if (!list.length) return false;
    say(heading);
    for (const b of list) say(`  – ${BLOCKERS[b]}`);
    return true;
  };

  /** Rückfrage – mit --yes ohne; ohne Terminal nur mit --yes (dann der Hinweis `hint`) */
  const confirmed = async (question: string, hint: string) => {
    if (yes) return true;
    if (!opts.confirm) {
      say(hint);
      return false;
    }
    if (await opts.confirm(question)) return true;
    say(CLI_MESSAGES.aborted);
    return false;
  };

  /** Jetzt nachsehen; null (mit Meldung), wenn das nicht geklappt hat */
  const freshStatus = async (): Promise<UpdateStatus | null> => {
    say(CLI_MESSAGES.checking);
    const before = Date.now();
    await ctx.updates.check(true);
    const status = await ctx.updates.status();
    if (!status.checkedAt || Date.parse(status.checkedAt) < before) {
      say(CLI_MESSAGES.checkFailed);
      return null;
    }
    return status;
  };

  const check = async (): Promise<number> => {
    if (blocked(config.updateCheck ? [] : ['check-disabled'])) return 1;
    const status = await freshStatus();
    if (!status) return 1;
    if (!status.latest) {
      say(fill(CLI_MESSAGES.current, status.installed));
      return 0;
    }
    say(fill(CLI_MESSAGES.available, status.latest.version, status.installed));
    if (status.newer.some((r) => r.breaking)) say(CLI_MESSAGES.breakingHint);
    if (!blocked(status.blockers)) say(CLI_MESSAGES.howTo);
    return 0;
  };

  const update = async (): Promise<number> => {
    if (blocked(config.updateCheck ? [] : ['check-disabled'])) return 1;
    const status = await freshStatus();
    if (!status) return 1;
    const latest = status.latest;
    if (!latest) {
      say(fill(CLI_MESSAGES.current, status.installed));
      return 0;
    }
    say(fill(CLI_MESSAGES.available, latest.version, status.installed));
    if (blocked(status.blockers)) return 1;

    // Größere Änderungen – auch die übersprungener Versionen – zeigen und bestätigen lassen
    const breaking = status.newer.filter((r) => r.breaking);
    if (breaking.length) {
      say(CLI_MESSAGES.breaking);
      for (const r of breaking) {
        say(`Version ${r.version}:`);
        for (const line of breakingNotes(r.notes).split('\n')) say(`  ${line}`);
      }
      if (!(await confirmed(CLI_MESSAGES.breakingAsk, CLI_MESSAGES.breakingYes))) return 1;
    }
    if (status.changedFiles.length) {
      say(CLI_MESSAGES.changed);
      for (const file of status.changedFiles) say(`  – ${file}`);
    }

    printSteps = true;
    ctx.updateRunner.start(latest.version, { acceptBreaking: true, userId: null });
    await ctx.updateRunner.idle();
    printSteps = false;
    const error = ctx.updateRunner.progress?.error;
    if (error) {
      say(error.message);
      details();
      return 1;
    }

    // Was der Wächter nach dem Neustart-Code täte: Dateien tauschen – oder zurückstellen
    const handover = JSON.parse(fs.readFileSync(handoverFile, 'utf8')) as Handover;
    const workDir = path.join(updates, latest.version);
    try {
      swap(root, handover, env);
    } catch (err) {
      ctx.log.error({ err }, 'CLI-Update: Tauschen fehlgeschlagen');
      let message: string = CLI_MESSAGES.swapFailed;
      // Nur den eigenen Tausch zurückdrehen – nie eine ältere aufbewahrte Version
      if (readSwapRecord(root, env)?.version === handover.version) {
        try {
          restorePrevious(root, env);
        } catch (restoreErr) {
          ctx.log.error({ err: restoreErr }, 'CLI-Update: Zurückstellen fehlgeschlagen');
          message = fill(CLI_MESSAGES.swapFailedPartly, previousDir(root, env));
        }
      }
      saveResult(root, { ok: false, version: handover.version, message }, env);
      dropHandover();
      fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3 });
      say(message);
      details();
      return 1;
    }
    saveResult(root, { ok: true, version: handover.version }, env);
    dropHandover();
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3 });
    say(fill(CLI_MESSAGES.updated, handover.version));
    say(CLI_MESSAGES.done);
    return 0;
  };

  const rollback = async (): Promise<number> => {
    // Für die Rückkehr wird nichts heruntergeladen – das Nachsehen nach Versionen darf abgeschaltet sein
    if (blocked(ctx.updates.blockers().filter((b) => b !== 'check-disabled'), CLI_MESSAGES.rollbackNotPossible)) return 1;
    const plan = ctx.updateRunner.rollbackPlan();
    if (!plan.version) {
      say(MESSAGES.noPrevious);
      return 1;
    }
    if (plan.backup === false) {
      say(MESSAGES.noBackup);
      return 1;
    }
    say(fill(CLI_MESSAGES.rollbackTo, plan.version, ctx.updates.installed));
    if (plan.backup) {
      say(fill(CLI_MESSAGES.rollbackBackup, plan.backup));
      if (!(await confirmed(CLI_MESSAGES.rollbackAsk, CLI_MESSAGES.rollbackYes))) return 1;
    }
    ctx.updateRunner.rollback(null);
    await ctx.updateRunner.idle();
    const error = ctx.updateRunner.progress?.error;
    if (error) {
      say(error.message);
      details();
      return 1;
    }

    // Was der Wächter für eine Rückkehr täte: Dateien zurück, Datenbank (falls nötig) zurück, aufbewahrte Version weg
    const handover = JSON.parse(fs.readFileSync(handoverFile, 'utf8')) as Handover;
    say(fill(CLI_MESSAGES.rollbackFiles, handover.version));
    try {
      restoreFiles(root, env);
    } catch (err) {
      ctx.log.error({ err }, 'CLI-Update: Zurückkehren fehlgeschlagen');
      saveResult(root, { ok: false, version: handover.version, message: CLI_MESSAGES.rollbackFilesFailed }, env);
      dropHandover();
      say(CLI_MESSAGES.rollbackFilesFailed);
      details();
      return 1;
    }
    if (handover.backup) {
      say(fill(CLI_MESSAGES.rollbackRestore, handover.backup));
      // Die Datei wird ersetzt – vorher die eigene Verbindung schließen
      ctx.db.close();
      try {
        restoreBackup(config, handover.backup);
      } catch (err) {
        ctx.log.error({ err }, 'CLI-Update: Sicherung ließ sich nicht zurückspielen');
        const message = fill(CLI_MESSAGES.rollbackDbFailed, handover.backup);
        saveResult(root, { ok: false, version: handover.version, message }, env);
        fs.rmSync(previousDir(root, env), { recursive: true, force: true, maxRetries: 3 });
        dropHandover();
        say(message);
        details();
        return 1;
      }
    }
    fs.rmSync(previousDir(root, env), { recursive: true, force: true, maxRetries: 3 });
    saveResult(root, { ok: true, version: handover.version }, env);
    dropHandover();
    say(fill(CLI_MESSAGES.rolledBack, handover.version));
    say(CLI_MESSAGES.done);
    return 0;
  };

  try {
    return await (mode === 'check' ? check() : mode === 'rollback' ? rollback() : update());
  } catch (err) {
    // Abgelehnt vom Update-Ablauf (z. B. „läuft schon“) oder unerwartet: eine Zeile, Einzelheiten ins Log
    ctx.log.error({ err }, 'CLI-Update fehlgeschlagen');
    say(err instanceof HttpError ? err.message : fill(CLI_MESSAGES.unexpected, (err as Error)?.message ?? String(err)));
    if (!(err instanceof HttpError)) details();
    return 1;
  } finally {
    if (ctx.db.open) ctx.db.close();
  }
}
