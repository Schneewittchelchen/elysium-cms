import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import type { AppConfig } from '../config';
import { openDatabase } from '../db/connection';
import { HttpError } from '../lib/errors';
import { serverUrl } from '../../launcher.mjs';
import { createContext, type AppContext } from './context';
import { MESSAGES, type UpdateRunnerOptions } from './update-runner';
import { breakingNotes, keptDirOf, updatesDirOf, type Blocker, type UpdateStatus, type UpdateStep } from './updates';

/**
 * Update aus dem Terminal: `npm run cli -- update [--check | --rollback] [--yes]`.
 *
 * Zwei Schritte: Die CLI bereitet vor, `npm start` setzt ein.
 *  1. Die CLI macht dieselben Schritte wie der Update-Assistent im Backend (`UpdateRunner`: Herunterladen, Prüfen,
 *     Vorbereiten, Probelauf, Sicherung) und schreibt am Ende die Übergabe `data/updates/handover.json` – statt mit
 *     dem Neustart-Code 75 zu enden, meldet sie „Bereit“ und endet normal.
 *  2. Beim nächsten `npm start` tauscht der Wächter (`server/launcher.mjs`) die Dateien, prüft die neue Version und
 *     stellt Dateien und Datenbank zurück, wenn sie nicht hochkommt.
 *
 * Getauscht wird bewusst nie in der CLI selbst: Sie läuft aus genau den Dateien (tsx, node_modules mit nativen
 * Modulen), die getauscht würden – unter Windows sind die gesperrt –, und nur der Wächter kann prüfen, ob die neue
 * Version startet, und sonst automatisch zurückstellen. `--rollback` schreibt ebenso nur die Übergabe zur Rückkehr.
 *
 * Läuft der Server, lehnt die CLI ab (Update dann im Backend). Ein Wächter ist für die Vorbereitung keine
 * Voraussetzung – „kein Wächter“ zählt hier nicht; die übrigen Gründe gegen ein Update gelten.
 *
 * Ausgabe: kurze deutsche Zeilen, nie ein Stacktrace – Technisches steht in `<Datenordner>/update-cli.log`.
 * Rückgabe: Exit-Code, 0 = vorbereitet bzw. aktuell, 1 = abgelehnt oder fehlgeschlagen.
 */

export const CLI_MESSAGES = {
  running: 'Elysium CMS läuft gerade. Starte das Update im Backend unter Einstellungen → Update, oder beende den Server und versuche es dann erneut.',
  ready: 'Bereit: Version {0} ist vorbereitet und geprüft. Starte Elysium CMS jetzt mit npm start – dabei wird die neue Version eingesetzt und geprüft; klappt das nicht, kommt automatisch die bisherige zurück.',
  readyRollback: 'Bereit: Die Rückkehr zu Version {0} ist vorbereitet. Starte Elysium CMS jetzt mit npm start – dabei kommen die Dateien von Version {0} zurück.',
  readyRollbackBackup: 'Bereit: Die Rückkehr zu Version {0} ist vorbereitet. Starte Elysium CMS jetzt mit npm start – dabei kommen die Dateien von Version {0} zurück und die Sicherung „{1}“ wird zurückgespielt.',
  pending: 'Ein Update ist schon vorbereitet und wartet nur noch auf den Start. Starte Elysium CMS jetzt mit npm start – dann wird es abgeschlossen.',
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
  changed: 'Diese Programmdateien wurden von Hand geändert. Das Update ersetzt sie durch die neue Fassung:',
  changedKept: 'Die bisherigen Fassungen liegen danach unter {0} – aber nur bis zum nächsten Update. Willst du sie behalten, kopiere sie vorher an einen anderen Ort.',
  noManifest: 'Hinweis: Diese Installation kennt ihre Programmdateien noch nicht genau – geänderte Dateien lassen sich beim ersten Update nicht erkennen.',
  aborted: 'Abgebrochen – es wurde nichts verändert.',
  details: 'Technische Einzelheiten stehen in {0}.',
  unexpected: 'Das hat nicht geklappt: {0}',
  rollbackTo: 'Zurück zu Version {0} (installiert: {1}).',
  rollbackBackup: 'Das Update hat die Datenbank umgebaut. Zurück geht es nur zusammen mit der Sicherung „{0}“ von vor dem Update – was seitdem geändert wurde, geht dabei verloren.',
  rollbackAsk: 'Sicherung zurückspielen und zur vorherigen Version zurückkehren?',
  rollbackYes: 'Wenn das in Ordnung ist: npm run cli -- update --rollback --yes',
} as const;

/** Fortschritt als Zeile je Schritt des Update-Ablaufs */
const STEP_LINES: Record<UpdateStep, string> = {
  check: 'Prüfe den freien Speicherplatz …',
  download: 'Lade die neue Version herunter …',
  prepare: 'Bereite die neue Version vor …',
  trial: 'Starte die neue Version zur Probe …',
  backup: 'Lege eine Sicherung an …',
  handover: 'Lege alles für den Start bereit …',
};

/** Was gegen ein Update spricht – ohne „kein Wächter“: Die CLI bereitet auch ohne ihn vor */
const BLOCKERS: Record<Exclude<Blocker, 'no-launcher'>, string> = {
  docker: 'Elysium CMS läuft in einem Docker-Container. Aktualisiere stattdessen das Image (z. B. mit docker compose pull) und starte den Container neu.',
  git: 'Der Projektordner ist ein Git-Checkout. Aktualisiere stattdessen mit git pull und npm install.',
  readonly: 'Elysium CMS darf seinen Projektordner nicht beschreiben. Bitte die Schreibrechte prüfen.',
  'check-disabled': 'Das Nachsehen nach neuen Versionen ist abgeschaltet (ELYSIUM_UPDATE_CHECK=false).',
};

const fill = (template: string, ...args: string[]) => template.replace(/\{(\d+)\}/g, (all, i: string) => args[Number(i)] ?? all);

export interface UpdateCliOptions {
  config: AppConfig;
  /** Umgebung (Standard: process.env) – für PORT/HOST der Server-Erkennung */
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

/**
 * Antwortet unter `url` ein Elysium CMS? Kurze Wartezeit – ohne Server ist der Port meist sofort zu.
 * 'unknown': keine Antwort in der Wartezeit (z. B. Server überlastet) – ob er läuft, bleibt offen.
 */
async function answers(url: string): Promise<'running' | 'stopped' | 'unknown'> {
  try {
    const res = await fetch(`${url}/api/meta`, { signal: AbortSignal.timeout(1500) });
    await res.body?.cancel().catch(() => {});
    return res.ok ? 'running' : 'stopped';
  } catch (err) {
    return (err as Error)?.name === 'TimeoutError' ? 'unknown' : 'stopped';
  }
}

/** Zustand des Servers unter der eingestellten Adresse (für `restore`, das nur bei sicher gestopptem Server darf) */
export const serverState = (config: AppConfig, env: NodeJS.ProcessEnv = process.env) => answers(serverUrl(config.projectDir, env));
/** Läuft Elysium CMS gerade unter der eingestellten Adresse? */
export const serverRunning = async (config: AppConfig, env: NodeJS.ProcessEnv = process.env) => (await serverState(config, env)) === 'running';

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
  // Die CLI bereitet vor, wo sonst der Server unter dem Wächter vorbereitet – „kein Wächter“ hält sie nicht auf
  const config: AppConfig = { ...opts.config, launcher: true };
  const handoverFile = path.join(updatesDirOf(config), 'handover.json');

  if (mode !== 'check') {
    const running = await (opts.serverRunning ?? (() => serverRunning(config, opts.env)))();
    if (running) {
      say(CLI_MESSAGES.running);
      return 1;
    }
    // Schon vorbereitet (von hier oder aus dem Backend): Den Rest erledigt der Wächter beim Start
    if (fs.existsSync(handoverFile)) {
      say(CLI_MESSAGES.pending);
      return 1;
    }
  }

  let printSteps = false;
  const ctx = (opts.open ?? defaultOpen)(config, {
    // Kein Neustart: Die Übergabe liegt bereit, eingesetzt wird sie beim nächsten `npm start`
    exit: () => {},
    exitDelayMs: 0,
    // Damit setzt der Wächter die Übergabe beim nächsten Start ein, statt sie als abgebrochen zu verwerfen
    markPrepared: true,
    onStep: (step) => {
      if (printSteps) say(STEP_LINES[step]);
    },
  });
  const details = () => say(fill(CLI_MESSAGES.details, logFileOf(config)));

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

  /** Ablauf zu Ende abwarten; true, wenn die Übergabe bereitliegt (sonst ist die Meldung ausgegeben) */
  const finished = async () => {
    await ctx.updateRunner.idle();
    const error = ctx.updateRunner.progress?.error;
    if (!error) return true;
    say(error.message);
    details();
    return false;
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
    if (!status.hasManifest) say(CLI_MESSAGES.noManifest);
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
      say(fill(CLI_MESSAGES.changedKept, keptDirOf(config)));
    }
    if (!status.hasManifest) say(CLI_MESSAGES.noManifest);

    printSteps = true;
    ctx.updateRunner.start(latest.version, { acceptBreaking: true, userId: null });
    const ok = await finished();
    printSteps = false;
    if (!ok) return 1;
    say(fill(CLI_MESSAGES.ready, latest.version));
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
    if (!(await finished())) return 1;
    say(plan.backup ? fill(CLI_MESSAGES.readyRollbackBackup, plan.version, plan.backup) : fill(CLI_MESSAGES.readyRollback, plan.version));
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
