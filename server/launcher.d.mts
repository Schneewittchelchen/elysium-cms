/** Typen zu `launcher.mjs` (der Wächter selbst ist reines JavaScript ohne Abhängigkeiten) */

/** `data/updates/handover.json`: schreibt der Server, bevor er mit 75 endet */
export type Handover = {
  mode: 'update' | 'rollback';
  version: string;
  /** Absoluter Pfad zur vorbereiteten neuen Version (vollständiger Baum inkl. node_modules) – nur gültig als `data/updates/<version>/<Wurzel>` */
  staged: string;
  /** Name der Sicherung von vor dem Update */
  backup?: string;
  /** Programmdateien der laufenden Version, relativ zum Projektordner (POSIX) */
  files: string[];
  previousVersion?: string;
  /**
   * Nur von der CLI (`npm run cli -- update`) gesetzt: vorbereitet, während der Server nicht lief. Der Wächter setzt
   * so eine Übergabe beim Start ein (Tausch, Prüfung, notfalls Rückfall), wenn `staged` als Ordner in
   * `data/updates/` liegt. Ohne das Kennzeichen gilt eine Übergabe ohne Tausch beim Start als abgebrochen.
   */
  prepared?: true;
  /** Vom Wächter selbst ergänzt: wie weit ein Rückfall bzw. eine Rückkehr gekommen ist */
  launcher?: { phase: 'fallback' | 'rollback'; message?: string; database?: boolean; databaseRestored?: boolean };
};

export type SwapRecord = {
  version: string;
  previousVersion: string | null;
  state: 'swapping' | 'swapped';
  moved: string[];
  installed: string[];
  modulesOld: string[];
  modulesNew: string[];
  /** SHA-256 neu angelegter Dateien, die danach dem Nutzer gehören (`.gitignore`) – eine Rückkehr entfernt sie nur unverändert */
  owned?: Record<string, string | null>;
};

export type RunOptions = {
  /** Projektordner (Standard: Ordner über `server/`) */
  root?: string;
  /** Server-Befehl (Standard: `node --import tsx src/index.ts`) */
  command?: [string, string[]];
  /** Arbeitsordner des Servers (Standard: `<root>/server`) */
  cwd?: string;
  /** Befehl zum Zurückspielen einer Sicherung; Name und `--yes` werden angehängt (Standard: `node --import tsx src/cli.ts restore`) */
  restoreCommand?: [string, string[]];
  /** Sicherung vor einem vorbereiteten Update (Standard: `cli backup --update`) */
  backupCommand?: [string, string[]];
  env?: NodeJS.ProcessEnv;
  healthTimeoutMs?: number;
  /** Probezeit nach der ersten gesunden Antwort (Standard: `PROBATION_MS`) */
  probationMs?: number;
  /** Höchstdauer für das Zurückspielen einer Sicherung (Standard: `RESTORE_TIMEOUT_MS`) */
  restoreTimeoutMs?: number;
  /** Statt SIGINT/SIGTERM: Abbruch beendet Server und Wächter */
  signal?: AbortSignal;
  stdio?: 'inherit' | 'ignore' | 'pipe';
  log?: (line: string, isError?: boolean) => void;
  /** Ein älterer Wächter hat übergeben: Beim Start gleich die Übergabe lesen wie nach Code 75 (`--after-restart`) */
  afterRestart?: boolean;
  /** Datei des Wächters, deren Austausch eine Übergabe auslöst (Standard: diese Datei) */
  launcherFile?: string;
  /** Befehl, der den neuen Wächter startet (Standard: `node <launcherFile> --after-restart`) */
  handOffCommand?: [string, string[]];
};

export const RESTART_CODE: 75;
export const HEALTH_TIMEOUT_MS: number;
export const PROBATION_MS: number;
export const RESTORE_TIMEOUT_MS: number;
export function serverEnv(root: string, env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function serverUrl(root: string, env?: NodeJS.ProcessEnv): string;
export function dataDir(root: string, env?: NodeJS.ProcessEnv): string;
export function updatesDir(root: string, env?: NodeJS.ProcessEnv): string;
export function readSwapRecord(root: string, env?: NodeJS.ProcessEnv): SwapRecord | null;
export function swap(root: string, handover: Handover, env?: NodeJS.ProcessEnv): void;
/** Alte Dateien zurück, `previous/` bleibt liegen (wiederholbar) */
export function restoreFiles(root: string, env?: NodeJS.ProcessEnv): void;
export function restorePrevious(root: string, env?: NodeJS.ProcessEnv): void;
/** Mit `version` zählt nur eine Antwort von `/api/meta`, die genau diese Version nennt */
export function waitHealthy(url: string, timeoutMs: number, opts?: { signal?: AbortSignal; intervalMs?: number; version?: string }): Promise<boolean>;
export function run(opts?: RunOptions): Promise<number>;
