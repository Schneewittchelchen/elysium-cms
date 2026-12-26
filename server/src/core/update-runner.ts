import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import { ROOT_DIR, type AppConfig } from '../config';
import type { DB } from '../db/connection';
import { HttpError, notFound } from '../lib/errors';
import type { ExtensionManager } from '../extensions/manager';
import { RESTART_CODE, type Handover } from '../../launcher.mjs';
import type { BackupService } from './backups';
import { UpdateError, extractArchive, readManifest, readPublicKey, sha256File, verifyArchive, verifyManifestSignature, verifyTree, type Manifest, type UpdateErrorCode } from './update-files';
import { readLastRun, updatesDirOf, type LastRun, type ReleaseInfo, type UpdateProgress, type UpdateService, type UpdateStep } from './updates';
import { within, writeJson, formatBytes, nodeSatisfies, treeSize, defaultDownload, defaultInstall, runTrialServer, unlinkQuietly, type TrialOptions, type TrialResult } from './update-tools';

/**
 * Update ausführen – vom Klick bis zur Übergabe an den Wächter (`server/launcher.mjs`):
 *
 *  1. Vorprüfen: genug freier Platz (Daumenregel 3× Projektgröße ohne Datenordner).
 *  2. Herunterladen nach `data/updates/<version>/`: erst Manifest und Signatur – die Signatur muss zum öffentlichen
 *     Schlüssel dieser Version passen (`server/release-signing-key.pub`, fehlt er: kein Update) –, dann das Archiv,
 *     das zur Prüfsumme im signierten Manifest passen muss. Erst danach wird irgendetwas entpackt.
 *  3. Vorbereiten im Nebenordner (`data/updates/<version>/elysium-cms-<version>/`): entpacken, jede Datei prüfen,
 *     Node-Version gegen `engines.node`, eigene Extensions und `.env` hineinkopieren, `npm ci --omit=dev`.
 *  4. Probelauf: die neue Version startet an einer frischen Kopie der Datenbank (`data/updates/trial/`) auf einem
 *     freien Port, ohne Seiteneffekte (ELYSIUM_TRIAL=1), und muss gesund antworten.
 *  5. Sperre an (schreibende Anfragen → 503), Sicherung „vor Update auf <version>“.
 *  6. `data/updates/handover.json` schreiben, protokollieren, mit dem Neustart-Code 75 beenden – den Tausch macht der
 *     Wächter, wenn der Server beendet ist.
 *
 * Bis Schritt 5 läuft die Website ganz normal weiter; schlägt irgendetwas fehl, wird alles Vorbereitete gelöscht und
 * am laufenden System hat sich nichts geändert. Meldungen für die Oberfläche sind deutsch und ohne Technik – was genau
 * schiefging (Ausgabe von tar, npm, dem Probelauf), steht nur im Server-Log.
 */

/** So lange darf die neue Version im Probelauf brauchen, bis sie antwortet */
const TRIAL_TIMEOUT_MS = 60_000;
/** Läuft gerade eine andere Sicherung, so lange auf sie warten */
const BACKUP_WAIT_MS = 2 * 60_000;
/**
 * Öffentlicher Schlüssel (Ed25519), mit dem jedes Update signiert sein muss. Liegt im Programm, nicht im Projekt- oder
 * Datenordner, und kommt mit jeder Version neu – so prüft jede Version das nächste Update mit ihrem eigenen Schlüssel.
 */
export const RELEASE_PUBLIC_KEY_FILE = path.join(ROOT_DIR, 'server', 'release-signing-key.pub');
/** Was in `data/updates/` liegen bleiben darf, wenn kein Update läuft */
const KEEP_IN_UPDATES = new Set(['previous', 'handover.json', 'result.json', 'last-run.json']);

/** Texte für die Oberfläche (auch in admin/src/locales/<sprache>.server.json) */
export const MESSAGES = {
  locked: 'Elysium CMS wird gerade aktualisiert – bitte versuche es in einer Minute noch einmal.',
  busy: 'Es läuft gerade schon ein Update.',
  notAllowed: 'Ein Update mit einem Klick ist auf diesem Server nicht möglich.',
  unknownVersion: 'Diese Version gibt es nicht (mehr). Bitte sieh zuerst nach neuen Versionen.',
  breaking: 'Diese Version bringt größere Änderungen mit. Bitte lies die Hinweise und bestätige, dass du sie gelesen hast.',
  noPrevious: 'Es ist keine vorherige Version aufbewahrt.',
  noBackup: 'Die Sicherung von vor dem Update gibt es nicht mehr. Ohne sie lässt sich die vorherige Version nicht sicher zurückholen.',
  checksum: 'Das heruntergeladene Update ist unvollständig oder beschädigt. Es wurde nichts verändert – bitte versuche es später noch einmal.',
  signature: 'Das Update ließ sich nicht als echtes Update von Elysium CMS bestätigen und wird deshalb nicht eingesetzt. Es wurde nichts verändert.',
  download: 'Das Update ließ sich nicht herunterladen. Es wurde nichts verändert – bitte versuche es später noch einmal.',
  space: 'Auf dem Server ist nicht genug Speicherplatz frei. Es wurde nichts verändert.',
  spaceNumbers: 'Auf dem Server ist nicht genug Speicherplatz frei: Für das Update werden etwa {0} gebraucht, frei sind {1}. Es wurde nichts verändert.',
  node: 'Version {0} braucht eine neuere Node.js-Version ({1}), auf dem Server läuft {2}. Bitte zuerst Node.js aktualisieren – es wurde nichts verändert.',
  install: 'Die neue Version ließ sich nicht fertig einrichten. Es wurde nichts verändert – bitte versuche es später noch einmal.',
  trial: 'Die neue Version ließ sich zur Probe nicht starten. Es wurde nichts verändert.',
  trialExtension: 'Die Extension „{0}“ startet mit Version {1} nicht: {2}',
  backup: 'Vor dem Update ließ sich keine Sicherung anlegen. Es wurde nichts verändert.',
  ownExtension:
    'Deine eigene Extension „{0}“ hat denselben Ordnernamen wie eine Extension, die Version {1} neu mitbringt. Das Update würde deine Extension überschreiben. Bitte gib deiner Extension einen anderen Namen (Ordner und Name in der Extension) und versuche es dann noch einmal. Es wurde nichts verändert.',
} as const;

const FRIENDLY: Record<UpdateErrorCode, string> = {
  checksum: MESSAGES.checksum,
  signature: MESSAGES.signature,
  download: MESSAGES.download,
  space: MESSAGES.space,
  node: MESSAGES.install,
  install: MESSAGES.install,
  trial: MESSAGES.trial,
  backup: MESSAGES.backup,
  busy: MESSAGES.busy,
  'not-allowed': MESSAGES.notAllowed,
  // Kommt immer mit Namen (Explained) – das hier ist nur die Rückfallebene
  extension: MESSAGES.install,
};

/** Fehler, dessen Meldung eingesetzte Werte hat (Vorlage + Werte, damit die Oberfläche übersetzen kann) */
class Explained extends UpdateError {
  constructor(
    code: UpdateErrorCode,
    readonly template: string,
    readonly args: string[],
    detail?: string,
  ) {
    super(code, detail);
  }
}

const fill = (template: string, args: string[]) => template.replace(/\{(\d+)\}/g, (all, i: string) => args[Number(i)] ?? all);

/** Alles, was ein Test (oder später die CLI) austauschen kann */
export interface UpdateRunnerOptions {
  /** Lädt eine Datei des Release-Pakets nach `file` */
  download: (url: string, file: string, signal: AbortSignal) => Promise<void>;
  /** Installiert die Abhängigkeiten im Nebenordner (Standard: `npm ci --omit=dev`, sonst `npm install --omit=dev`) */
  install: (dir: string, signal: AbortSignal) => Promise<void>;
  /** Startet die neue Version zur Probe und sagt, ob sie gesund ist */
  trial: (opts: TrialOptions) => Promise<TrialResult>;
  /** Beendet den Server mit dem Neustart-Code (Standard: process.exit) */
  exit: (code: number) => void;
  /** Freier Platz auf dem Laufwerk des Datenordners in Bytes */
  freeBytes: (dir: string) => number;
  /** Node-Version des Servers (Standard: die laufende) */
  nodeVersion: string;
  /** Pause zwischen Übergabe und Beenden – Zeit für die Antwort an den Browser */
  exitDelayMs: number;
  /** Meldet jeden neuen Schritt (für die Fortschrittszeilen der CLI) */
  onStep: (step: UpdateStep) => void;
  /**
   * Übergabe als „vorbereitet“ kennzeichnen (`prepared: true`, nur die CLI): Der Server endet danach nicht mit 75,
   * eingesetzt wird beim nächsten Start des Wächters. Ohne Kennzeichen verwirft der Wächter beim Start eine Übergabe
   * ohne Tausch als abgebrochen.
   */
  markPrepared: boolean;
  /** Öffentlicher Schlüssel (PEM) zum Prüfen der Signatur; null: keiner da – dann wird kein Update eingesetzt */
  publicKey: string | null;
}

export interface UpdateRunnerDeps {
  config: AppConfig;
  log: FastifyBaseLogger;
  db: DB;
  backups: BackupService;
  updates: UpdateService;
  extensions: ExtensionManager;
  audit: (userId: number | null, action: string, summary: string) => void;
}

// ---------------------------------------------------------------------------------------------------------------
// Ablauf

export class UpdateRunner {
  private readonly opts: UpdateRunnerOptions;
  private current: UpdateProgress | null = null;
  /** Ein Update/eine Rückkehr läuft – nach erfolgreicher Übergabe bis zum Ende des Prozesses */
  private active = false;
  private lock = false;
  private task: Promise<void> | null = null;
  private readonly abort = new AbortController();

  constructor(
    private readonly deps: UpdateRunnerDeps,
    options: Partial<UpdateRunnerOptions> = {},
  ) {
    this.opts = {
      // Von beliebigen https-Adressen nur ausdrücklich zum Testen/Entwickeln – sonst (auch in der CLI ohne NODE_ENV) nur von GitHub
      download: options.download ?? defaultDownload(!deps.config.updateTesting),
      install: options.install ?? ((dir, signal) => defaultInstall(dir, signal, deps.log)),
      trial: options.trial ?? runTrialServer,
      exit: options.exit ?? ((code) => process.exit(code)),
      freeBytes:
        options.freeBytes ??
        ((dir) => {
          const s = fs.statfsSync(dir);
          return Number(s.bavail) * Number(s.bsize);
        }),
      nodeVersion: options.nodeVersion ?? process.versions.node,
      exitDelayMs: options.exitDelayMs ?? 300,
      onStep: options.onStep ?? (() => {}),
      markPrepared: options.markPrepared ?? false,
      publicKey: options.publicKey !== undefined ? options.publicKey : readPublicKey(RELEASE_PUBLIC_KEY_FILE),
    };
  }

  /** Sind Schreibzugriffe gesperrt? (von der Sicherung bis zum Neustart) */
  get locked(): boolean {
    return this.lock;
  }

  /** Fortschritt des laufenden oder zuletzt abgebrochenen Updates (Kopie) */
  get progress(): UpdateProgress | null {
    return this.current ? { ...this.current, error: this.current.error ? { ...this.current.error } : null } : null;
  }

  /** Wartet, bis kein Ablauf mehr arbeitet (für Tests und beim Beenden) */
  async idle(): Promise<void> {
    await this.task;
  }

  /** Server wird beendet: laufenden Download/Installation/Probelauf abbrechen */
  close(): void {
    this.abort.abort();
  }

  private get dir() {
    return updatesDirOf(this.deps.config);
  }

  private assertIdle() {
    // Liegt noch eine Übergabe, ist der Wächter mit dem letzten Update nicht fertig
    if (this.active || fs.existsSync(path.join(this.dir, 'handover.json'))) throw new HttpError(409, 'busy', MESSAGES.busy);
  }

  /** Update auf `version` anstoßen – prüft synchron und läuft dann im Hintergrund (Fortschritt: `progress`) */
  start(version: string, opts: { acceptBreaking: boolean; userId: number | null }): void {
    this.assertIdle();
    if (this.deps.updates.blockers().length) throw new HttpError(409, 'not-allowed', MESSAGES.notAllowed);
    const release = this.deps.updates.release(version);
    if (!release?.assets) throw notFound(MESSAGES.unknownVersion);
    if (release.breaking && !opts.acceptBreaking) throw new HttpError(422, 'breaking', MESSAGES.breaking);
    this.begin(release.version, 'check');
    this.task = this.guard(this.runUpdate(release, opts.userId), release.version);
  }

  /**
   * Wohin führt „Zurück zur vorherigen Version“? `version`: aufbewahrte Version (oder null); `backup`: Sicherung, die
   * dabei zurückgespielt wird (null: Datenbank bleibt, wie sie ist; false: müsste zurück, aber die Sicherung fehlt).
   */
  rollbackPlan(): { version: string | null; backup: string | null | false } {
    const version = this.keptVersion();
    return { version, backup: version ? this.rollbackBackup() : null };
  }

  /** Zurück zur aufbewahrten vorherigen Version (den Tausch macht wieder der Wächter) */
  rollback(userId: number | null): void {
    this.assertIdle();
    // Für die Rückkehr wird nichts heruntergeladen – nur der Wächter und Schreibrechte zählen
    if (this.deps.updates.blockers().some((b) => b !== 'check-disabled')) throw new HttpError(409, 'not-allowed', MESSAGES.notAllowed);
    const target = this.keptVersion();
    if (!target) throw new HttpError(409, 'not-allowed', MESSAGES.noPrevious);
    const backup = this.rollbackBackup();
    if (backup === false) throw new HttpError(409, 'not-allowed', MESSAGES.noBackup);
    this.begin(target, 'handover');
    this.task = this.guard(this.runRollback(target, backup, userId), target);
  }

  /**
   * Räumt Reste abgebrochener Updates aus `data/updates/` weg (Nebenordner, Probeordner) – nie, solange eine Übergabe
   * liegt oder ein Update läuft. Wirft nie.
   */
  async cleanup(): Promise<void> {
    if (this.active || fs.existsSync(path.join(this.dir, 'handover.json'))) return;
    await this.removeLeftovers();
  }

  private async removeLeftovers() {
    let entries: string[];
    try {
      entries = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (KEEP_IN_UPDATES.has(name)) continue;
      await this.removeDir(path.join(this.dir, name));
    }
  }

  /** Ordner löschen; vorher Verknüpfungen aus einem unterbrochenen Probelauf entfernen (nie ihr Ziel anfassen) */
  private async removeDir(dir: string) {
    try {
      for (const link of this.trialLinksUnder(dir)) unlinkQuietly(link, this.deps.log);
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch (err) {
      this.deps.log.warn({ err, dir }, 'Update: Ordner ließ sich nicht aufräumen');
    }
  }

  /** Verknüpfte `node_modules` eigener Extensions in den Nebenordnern unter `dir` (`<dir>/<Wurzel>/extensions/<name>/node_modules`) */
  private trialLinksUnder(dir: string): string[] {
    const rel = this.ownExtensionsRel();
    if (!rel) return [];
    const out: string[] = [];
    const list = (d: string) => fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name));
    try {
      for (const root of list(dir)) {
        const exts = path.join(root, rel);
        if (!fs.existsSync(exts)) continue;
        for (const ext of list(exts)) {
          const link = path.join(ext, 'node_modules');
          if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) out.push(link);
        }
      }
    } catch {
      // nicht lesbar – dann gibt es dort auch nichts zu lösen
    }
    return out;
  }

  /**
   * Letztes Netz um einen Ablauf: Wirft er trotz allem (etwa ein Fehler beim Aufräumen nach einem Fehler), bleiben
   * Sperre und „läuft“ nicht für immer hängen – und die Ablehnung bleibt nicht unbehandelt (das beendete Node 22 samt
   * Server, und mit ihm den Wächter).
   */
  private guard(task: Promise<void>, version: string): Promise<void> {
    return task
      .catch((err: unknown) => {
        try {
          this.deps.log.error({ err, version }, 'Update: unerwarteter Fehler im Ablauf');
        } catch {
          // nicht einmal das Log geht – Sperre trotzdem lösen
        }
        this.lock = false;
        this.active = false;
        if (this.current && !this.current.error) this.current.error = { code: 'install', message: MESSAGES.install };
      })
      .finally(() => {
        this.task = null;
      });
  }

  private begin(version: string, step: UpdateStep) {
    this.active = true;
    this.current = { version, step, startedAt: new Date().toISOString(), error: null };
    this.opts.onStep(step);
  }

  private step(step: UpdateStep) {
    if (this.current) this.current.step = step;
    this.opts.onStep(step);
    if (this.abort.signal.aborted) throw new UpdateError('install', 'Server wird beendet');
  }

  private safeAudit(userId: number | null, action: string, summary: string) {
    try {
      this.deps.audit(userId, action, summary);
    } catch (err) {
      this.deps.log.warn({ err }, 'Update: Protokolleintrag ließ sich nicht schreiben');
    }
  }

  /** Höchste angewandte Migration – so lässt sich später sagen, ob das Update die Datenbank umgebaut hat */
  private schemaVersion(): number {
    try {
      return (this.deps.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null }).v ?? 0;
    } catch {
      return 0;
    }
  }

  /** Neustart anfordern – kurz verzögert, damit die Antwort an den Browser noch rausgeht */
  private restart() {
    setTimeout(() => this.opts.exit(RESTART_CODE), this.opts.exitDelayMs);
  }

  private async runUpdate(release: ReleaseInfo, userId: number | null) {
    const { version } = release;
    const workDir = path.join(this.dir, version);
    const trialDir = path.join(this.dir, 'trial');
    const handoverFile = path.join(this.dir, 'handover.json');
    const links: string[] = [];
    let handoverWritten = false;
    const dropLinks = () => {
      for (const link of links.splice(0)) unlinkQuietly(link, this.deps.log);
    };
    try {
      // 1. Vorprüfen – ohne öffentlichen Schlüssel lässt sich kein Update als echt bestätigen (kein Download)
      if (!this.opts.publicKey) throw new UpdateError('signature', `Öffentlicher Schlüssel für Updates fehlt: ${RELEASE_PUBLIC_KEY_FILE}`);
      const assets = release.assets!;
      // Angaben aus einer Prüfung vor 0.9 kennen die Signatur noch nicht: Sie liegt beim Manifest desselben Releases
      const signatureUrl = assets.signature === undefined ? `${assets.manifest}.sig` : assets.signature;
      if (!signatureUrl) throw new UpdateError('signature', 'Das Release hat keine Signatur (manifest.json.sig)');
      await this.removeLeftovers();
      await this.checkSpace();

      // 2. Herunterladen und prüfen: erst Manifest und Signatur, dann das Archiv – entpackt wird nur, was signiert ist
      this.step('download');
      fs.mkdirSync(workDir, { recursive: true });
      const files = {
        sha256: path.join(workDir, `elysium-cms-${version}.tar.gz.sha256`),
        manifest: path.join(workDir, 'manifest.json'),
        signature: path.join(workDir, 'manifest.json.sig'),
        tarball: path.join(workDir, `elysium-cms-${version}.tar.gz`),
      };
      const urls = { sha256: assets.sha256, manifest: assets.manifest, signature: signatureUrl, tarball: assets.tarball };
      const fetchFile = async (key: keyof typeof files) => {
        try {
          await this.opts.download(urls[key], files[key], this.abort.signal);
        } catch (err) {
          // Lässt sich die Signatur nicht laden, ist das Release nicht signiert (oder nicht erreichbar) – nie ohne einsetzen
          if (key === 'signature' && err instanceof UpdateError && err.code === 'download') throw new UpdateError('signature', err.detail);
          throw err;
        }
        if (!fs.statSync(files[key], { throwIfNoEntry: false })?.isFile()) throw new UpdateError(key === 'signature' ? 'signature' : 'download', `${key} fehlt`);
      };
      for (const key of ['sha256', 'manifest', 'signature'] as const) await fetchFile(key);
      verifyManifestSignature(fs.readFileSync(files.manifest), fs.readFileSync(files.signature, 'utf8'), this.opts.publicKey);
      const manifest = readManifest(files.manifest);
      if (!manifest || manifest.version !== version) throw new UpdateError('checksum', 'Manifest fehlt oder gehört zu einer anderen Version');
      if (!manifest.archive) throw new UpdateError('signature', 'Das signierte Manifest nennt keine Prüfsumme des Archivs');
      await fetchFile('tarball');
      await verifyArchive(files.tarball, fs.readFileSync(files.sha256, 'utf8'));
      // Das Archiv muss genau das sein, dessen Prüfsumme im signierten Manifest steht
      if ((await sha256File(files.tarball)) !== manifest.archive.sha256) throw new UpdateError('signature', 'Archiv passt nicht zum signierten Manifest');
      await this.checkOwnExtensions(manifest, version);

      // 3. Vorbereiten im Nebenordner
      this.step('prepare');
      const staged = await extractArchive(files.tarball, workDir);
      await verifyTree(staged, manifest);
      this.checkNode(staged, version);
      // Das neue Manifest gehört nach dem Tausch zur Installation (Grundlage für „geänderte Kerndateien“)
      fs.mkdirSync(path.join(staged, '.elysium'), { recursive: true });
      fs.copyFileSync(files.manifest, path.join(staged, '.elysium', 'manifest.json'));
      this.keepProjectName(staged);
      const own = this.copyOwnExtensions(staged, manifest);
      const envFile = path.join(this.deps.config.projectDir, '.env');
      if (fs.existsSync(envFile)) fs.copyFileSync(envFile, path.join(staged, '.env'));
      try {
        await this.opts.install(staged, this.abort.signal);
      } catch (err) {
        throw err instanceof UpdateError ? err : new UpdateError('install', (err as Error)?.message);
      }

      // 4. Probelauf an einer frischen Kopie der Datenbank
      this.step('trial');
      fs.rmSync(trialDir, { recursive: true, force: true });
      fs.mkdirSync(trialDir, { recursive: true, mode: 0o700 });
      await this.deps.db.backup(path.join(trialDir, 'elysium.sqlite'));
      // node_modules eigener Extensions nur für die Dauer des Probelaufs verknüpfen – getauscht werden sie nie
      for (const { from, to } of own.modules) {
        fs.symlinkSync(from, to, 'junction');
        links.push(to);
      }
      const result = await this.opts.trial({
        staged,
        dataDir: trialDir,
        extensionsDir: own.trialDir,
        env: this.trialEnv(trialDir, own.trialDir),
        timeoutMs: TRIAL_TIMEOUT_MS,
        signal: this.abort.signal,
        log: this.deps.log,
      });
      dropLinks();
      this.judgeTrial(result, version);
      // Kopien eigener Extensions und der .env haben ihren Zweck erfüllt: Sie kommen nicht mit in die Übergabe. Der
      // Wächter würde sonst eine inzwischen geänderte eigene Extension mit dieser älteren Kopie überschreiben.
      for (const dir of own.copies) await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 });
      fs.rmSync(path.join(staged, '.env'), { force: true });

      // 5. Sperre und Sicherung – ab hier nur noch Sekunden bis zum Neustart. Läuft gerade eine andere Sicherung (z. B.
      // die tägliche), erst auf sie warten: So lange darf noch gespeichert werden.
      this.step('backup');
      const deadline = Date.now() + BACKUP_WAIT_MS;
      await this.waitForBackups(deadline);
      this.lock = true;
      const backup = await this.createBackup(version, deadline);

      // 6. Übergabe an den Wächter
      this.step('handover');
      const handover: Handover = {
        mode: 'update',
        version,
        staged,
        backup: backup.name,
        files: this.programFiles(manifest),
        previousVersion: this.deps.updates.installed,
        ...(this.opts.markPrepared ? { prepared: true as const } : {}),
      };
      writeJson(handoverFile, handover);
      handoverWritten = true;
      const kept = this.updateToInstalled();
      writeJson(path.join(this.dir, 'last-run.json'), {
        mode: 'update',
        version,
        previousVersion: this.deps.updates.installed,
        backup: backup.name,
        schema: this.schemaVersion(),
        userId,
        at: new Date().toISOString(),
        kept,
      } satisfies LastRun);
      this.safeAudit(userId, 'system.update.start', `Update auf Version ${version} vorbereitet und zur Probe gestartet – Elysium CMS startet neu`);
      this.restart();
    } catch (err) {
      const failure = this.explain(err);
      // Aufräumen darf selbst scheitern (Rechte, Datei gesperrt) – die Sperre wird trotzdem gelöst
      try {
        this.deps.log.error({ err, version, step: this.current?.step }, 'Update abgebrochen');
        dropLinks();
        if (handoverWritten) fs.rmSync(handoverFile, { force: true });
      } catch (cleanupErr) {
        this.deps.log.error({ err: cleanupErr, version }, 'Update: Aufräumen nach dem Abbruch hat nicht ganz geklappt');
      } finally {
        this.lock = false;
      }
      // Erst aufräumen, dann den Fehler zeigen – wer ihn sieht, kann sofort neu starten (removeDir wirft nie)
      await this.removeDir(workDir);
      await this.removeDir(trialDir);
      this.safeAudit(userId, 'system.update.failed', `Update auf Version ${version} abgebrochen: ${failure.message}`);
      if (this.current) this.current.error = failure;
      this.active = false;
    } finally {
      try {
        dropLinks();
      } catch (err) {
        this.deps.log.error({ err }, 'Update: Verknüpfungen ließen sich nicht entfernen');
      }
      await this.removeDir(trialDir);
    }
  }

  private async runRollback(target: string, backup: string | null, userId: number | null) {
    const handoverFile = path.join(this.dir, 'handover.json');
    try {
      this.lock = true;
      const installed = this.deps.updates.installed;
      const handover: Handover = {
        mode: 'rollback',
        version: target,
        // Für die Rückkehr gibt es keinen Nebenordner: Der Wächter holt die Dateien aus data/updates/previous/
        staged: '',
        files: [],
        ...(backup ? { backup } : {}),
        previousVersion: installed,
      };
      writeJson(handoverFile, handover);
      try {
        writeJson(path.join(this.dir, 'last-run.json'), {
          mode: 'rollback',
          version: target,
          previousVersion: installed,
          backup,
          schema: this.schemaVersion(),
          userId,
          at: new Date().toISOString(),
        } satisfies LastRun);
      } catch (err) {
        fs.rmSync(handoverFile, { force: true });
        throw err;
      }
      this.safeAudit(userId, 'system.rollback.start', `Zurück zu Version ${target}${backup ? ` (Inhalte aus der Sicherung ${backup})` : ''} – Elysium CMS startet neu`);
      this.restart();
    } catch (err) {
      this.deps.log.error({ err }, 'Rückkehr zur vorherigen Version ließ sich nicht anstoßen');
      if (this.current) this.current.error = { code: 'install', message: MESSAGES.install };
      this.lock = false;
      this.active = false;
    }
  }

  /** Version in `previous/` – nur, wenn der Wächter den Tausch vollständig aufgezeichnet hat */
  private keptVersion(): string | null {
    const version = this.deps.updates.previous();
    if (!version) return null;
    try {
      const record = JSON.parse(fs.readFileSync(path.join(this.dir, 'previous', '.swap.json'), 'utf8')) as { state?: string };
      return record.state === 'swapped' ? version : null;
    } catch {
      return null;
    }
  }

  /** Das Update auf die laufende Version: Sicherung und Stand davor – auch, wenn danach ein weiteres abgebrochen ist */
  private updateToInstalled(): { version: string; backup: string | null; schema: number } | null {
    const run = readLastRun(this.deps.config);
    if (!run || run.mode !== 'update') return null;
    const found = [run, run.kept].find((r) => r?.version === this.deps.updates.installed);
    return found ? { version: found.version, backup: found.backup, schema: found.schema } : null;
  }

  /**
   * Muss die Datenbank für die Rückkehr zurück? Nur, wenn das Update sie umgebaut hat (neuere Migrationen als beim
   * Anlegen der Sicherung) – dann gehen Inhalte seit dem Update verloren. `null`: bleibt, wie sie ist;
   * `false`: müsste zurück, aber die Sicherung fehlt.
   */
  private rollbackBackup(): string | null | false {
    const run = this.updateToInstalled();
    if (!run) return null;
    if (this.schemaVersion() <= run.schema) return null;
    if (!run.backup || !this.deps.backups.list().some((b) => b.name === run.backup)) return false;
    return run.backup;
  }

  private async checkSpace() {
    const { projectDir, dataDir } = this.deps.config;
    let free: number;
    try {
      free = this.opts.freeBytes(dataDir);
    } catch (err) {
      // Lässt sich nicht ermitteln (exotisches Dateisystem): nicht aufhalten – fehlt Platz, scheitert das Entpacken
      this.deps.log.warn({ err }, 'Update: freier Speicherplatz ließ sich nicht ermitteln');
      return;
    }
    // Projektgröße: alle Dateien im Projektordner (mit node_modules), ohne Datenordner und Git. Näherung – eigene
    // Dateien zählen mit, und node_modules der neuen Version ist meist etwas kleiner (ohne Entwicklungswerkzeuge).
    const skip = new Set([path.resolve(dataDir), path.join(projectDir, 'data'), path.join(projectDir, '.git')]);
    const size = await treeSize(projectDir, (full) => skip.has(full));
    const needed = 3 * size;
    if (free < needed) throw new Explained('space', MESSAGES.spaceNumbers, [formatBytes(needed), formatBytes(free)], `frei ${free}, nötig ${needed}`);
  }

  private checkNode(staged: string, version: string) {
    let range: unknown;
    try {
      range = (JSON.parse(fs.readFileSync(path.join(staged, 'package.json'), 'utf8')) as { engines?: { node?: unknown } }).engines?.node;
    } catch {
      return;
    }
    if (typeof range !== 'string' || nodeSatisfies(range, this.opts.nodeVersion)) return;
    throw new Explained('node', MESSAGES.node, [version, range, this.opts.nodeVersion], `engines.node ${range}`);
  }

  /** Ordner der eigenen Extensions relativ zum Projekt – oder null, wenn er außerhalb liegt (oder im Datenordner) */
  private ownExtensionsRel(): string | null {
    const { projectDir, extensionsDir, dataDir } = this.deps.config;
    const rel = path.relative(projectDir, extensionsDir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || within(path.resolve(extensionsDir), path.resolve(dataDir))) return null;
    return rel;
  }

  /**
   * Bringt die neue Version eine Extension mit, deren Ordner es hier schon als eigene Extension gibt (nicht im
   * Manifest der Installation, aber im neuen), würde der Tausch die eigenen Dateien überschreiben – und der Schalter
   * „eingeschaltet“ (nach Name gespeichert) gälte plötzlich der mitgelieferten. Dann lieber gar nicht updaten.
   * Ohne Manifest der Installation lässt sich „eigen“ und „mitgeliefert“ nicht unterscheiden: dann keine Prüfung.
   * Ein Ordner, der genau der neuen mitgelieferten Extension entspricht (jede Datei mit gleichem Inhalt im neuen
   * Manifest, wie `sameContent` im Wächter), stört nicht: Der Tausch verlöre dabei nichts.
   */
  private async checkOwnExtensions(next: Manifest, version: string) {
    const { projectDir, extensionsDir } = this.deps.config;
    const rel = this.ownExtensionsRel();
    const installed = readManifest(path.join(projectDir, '.elysium', 'manifest.json'));
    if (!rel || !installed || !fs.existsSync(extensionsDir)) return;
    const relPosix = rel.split(path.sep).join('/');
    const names = (m: Manifest) =>
      new Set(
        Object.keys(m.files)
          .filter((f) => f.startsWith(`${relPosix}/`))
          .map((f) => f.slice(relPosix.length + 1).split('/')[0]!),
      );
    const before = names(installed);
    const after = names(next);
    const candidates = fs
      .readdirSync(extensionsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && after.has(e.name) && !before.has(e.name))
      .map((e) => e.name)
      .sort();
    const clashes: string[] = [];
    for (const name of candidates) if (!(await this.sameAsShipped(path.join(extensionsDir, name), `${relPosix}/${name}`, next))) clashes.push(name);
    if (clashes.length) throw new Explained('extension', MESSAGES.ownExtension, [clashes.join('“, „'), version], `eigene Extension im Weg: ${clashes.join(', ')}`);
  }

  /** Hat der Ordner `dir` (im Manifest: `prefix/…`) nur Dateien, die das neue Manifest mit genau diesem Inhalt nennt? (ohne node_modules) */
  private async sameAsShipped(dir: string, prefix: string, next: Manifest): Promise<boolean> {
    const walk = async (abs: string, relDir: string): Promise<boolean> => {
      for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name === 'node_modules') continue;
        const rel = `${relDir}/${entry.name}`;
        const full = path.join(abs, entry.name);
        if (entry.isDirectory()) {
          if (!(await walk(full, rel))) return false;
        } else if (!entry.isFile() || next.files[rel] !== (await sha256File(full))) return false;
      }
      return true;
    };
    try {
      return await walk(dir, prefix);
    } catch {
      return false; // nicht lesbar: lieber als eigene Extension behandeln
    }
  }

  /**
   * Eigene Extensions in den Nebenordner kopieren: alle Ordner in `extensionsDir`, die das neue Release dort nicht
   * selbst mitbringt (laut Manifest), ohne ihr `node_modules` – das bleibt im Projekt liegen und wird nie getauscht.
   * Die Kopien dienen nur dem Probelauf und werden danach, vor der Übergabe, wieder gelöscht (`copies`): So fasst der
   * Wächter eigene Extensions nie an, auch wenn jemand sie in der Zwischenzeit geändert hat.
   *
   * Liegt `extensionsDir` außerhalb des Projektordners (ELYSIUM_EXTENSIONS_DIR), wird nichts kopiert: Der Probelauf
   * lädt dann den echten Extension-Ordner, und nach dem Tausch nutzt der Server ihn ohnehin weiter.
   */
  private copyOwnExtensions(staged: string, manifest: Manifest): { trialDir: string; copies: string[]; modules: { from: string; to: string }[] } {
    const { extensionsDir } = this.deps.config;
    const rel = this.ownExtensionsRel();
    if (!rel) return { trialDir: extensionsDir, copies: [], modules: [] };
    const relPosix = rel.split(path.sep).join('/');
    const target = path.join(staged, rel);
    const inRelease = (name: string) => Object.keys(manifest.files).some((f) => f.startsWith(`${relPosix}/${name}/`));
    const modules: { from: string; to: string }[] = [];
    const copies: string[] = [];
    const entries = fs.existsSync(extensionsDir) ? fs.readdirSync(extensionsDir, { withFileTypes: true }) : [];
    for (const entry of entries) {
      if (!entry.isDirectory() || inRelease(entry.name)) continue;
      const from = path.join(extensionsDir, entry.name);
      const to = path.join(target, entry.name);
      fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, filter: (src) => path.basename(src) !== 'node_modules' });
      copies.push(to);
      if (fs.lstatSync(path.join(from, 'node_modules'), { throwIfNoEntry: false })?.isDirectory()) {
        modules.push({ from: path.join(from, 'node_modules'), to: path.join(to, 'node_modules') });
      }
    }
    return { trialDir: target, copies, modules };
  }

  /**
   * Umgebung des Probelaufs: wie die des laufenden Servers (der die .env schon geladen hat), aber mit eigenem
   * Datenordner, nie mit der echten MySQL-Datenbank (die Kopie ist immer SQLite), ohne .env (die würde sonst den echten Datenordner nennen), ohne Wächter und ohne Update-Prüfung.
   */
  private trialEnv(dataDir: string, extensionsDir: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      // Wie unter dem Wächter: im Produktivbetrieb (die CLI läuft oft ohne NODE_ENV)
      NODE_ENV: 'production',
      ELYSIUM_TRIAL: '1',
      ELYSIUM_DATA_DIR: dataDir,
      ELYSIUM_EXTENSIONS_DIR: extensionsDir,
      ELYSIUM_SKIP_ENV_FILE: '1',
      ELYSIUM_UPDATE_CHECK: 'false',
    };
    for (const key of Object.keys(env)) {
      if (/^(ELYSIUM|MEDIEND)_(LAUNCHER|LAUNCHER_VERSION|UPDATE_FEED|DATABASE_URL|DATABASE_SSL|DATABASE_CA)$/.test(key) || /^MEDIEND_(DATA_DIR|EXTENSIONS_DIR|TRIAL|SKIP_ENV_FILE|UPDATE_CHECK)$/.test(key)) delete env[key];
    }
    return env;
  }

  /** Probelauf auswerten: Fehler von Extensions, die schon heute nicht laden, zählen nicht gegen das Update */
  private judgeTrial(result: TrialResult, version: string) {
    const brokenToday = new Set(this.deps.extensions.list().filter((e) => e.error).map((e) => e.name));
    const errors = result.extensionErrors.filter((e) => !brokenToday.has(e.name));
    const first = errors[0];
    if (first) throw new Explained('trial', MESSAGES.trialExtension, [first.name, version, first.error.slice(0, 300)], `${first.name}: ${first.error}`);
    // `ok` ist auch dann falsch, wenn nur heute schon kaputte Extensions fehlen – entscheidend ist, ob die Version läuft
    const running = result.navigationOk ?? (result.ok || result.extensionErrors.length > 0);
    if (!running) throw new UpdateError('trial', 'Probelauf nicht gesund');
  }

  /** Bis `deadline` warten, bis keine andere Sicherung mehr läuft (danach versucht es `createBackup` trotzdem) */
  private async waitForBackups(deadline: number) {
    while (this.deps.backups.busy && Date.now() < deadline) await sleep(500, undefined, { signal: this.abort.signal });
  }

  private async createBackup(version: string, end: number) {
    for (;;) {
      try {
        return await this.deps.backups.create('update', `vor Update auf ${version}`);
      } catch (err) {
        // Läuft gerade eine andere Sicherung (z. B. die tägliche), auf sie warten
        if (err instanceof HttpError && err.statusCode === 409 && Date.now() < end) {
          await sleep(1000, undefined, { signal: this.abort.signal });
          continue;
        }
        throw new UpdateError((err as NodeJS.ErrnoException)?.code === 'ENOSPC' ? 'space' : 'backup', (err as Error)?.message);
      }
    }
  }

  /**
   * Der Installer setzt den Ordnernamen als `name` in die package.json; das Release-Paket heißt „elysium-cms“. Damit
   * ein Update den Namen nicht zurücksetzt, bekommt die neue Version den Namen der Installation – in package.json und
   * package-lock.json (vor `npm ci`, damit beide zusammenpassen). Für „geänderte Programmdateien“ zählt `name` nicht.
   */
  private keepProjectName(staged: string) {
    let name: unknown;
    try {
      name = (JSON.parse(fs.readFileSync(path.join(this.deps.config.projectDir, 'package.json'), 'utf8')) as { name?: unknown }).name;
    } catch {
      return; // keine oder unlesbare package.json: Name des Release-Pakets bleibt
    }
    if (typeof name !== 'string' || !name.trim()) return;
    /** Datei nur neu schreiben, wenn sich etwas ändert (Format wie npm und das Release-Paket: 2 Leerzeichen) */
    const rewrite = (file: string, change: (data: Record<string, unknown>) => boolean) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      } catch {
        return;
      }
      if (data && typeof data === 'object' && change(data)) fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
    };
    rewrite(path.join(staged, 'package.json'), (pkg) => {
      if (pkg.name === name) return false;
      pkg.name = name; // bleibt an seiner Stelle
      return true;
    });
    rewrite(path.join(staged, 'package-lock.json'), (lock) => {
      const root = (lock.packages as Record<string, Record<string, unknown>> | undefined)?.[''];
      if (lock.name === name && (!root || root.name === name)) return false;
      lock.name = name;
      if (root && typeof root === 'object') root.name = name;
      return true;
    });
  }

  /** Programmdateien der laufenden Version: laut Manifest der Installation – ohne dieses die des neuen Manifests */
  private programFiles(next: Manifest): string[] {
    const installed = readManifest(path.join(this.deps.config.projectDir, '.elysium', 'manifest.json'));
    return Object.keys((installed ?? next).files);
  }

  /** Jeder Fehler → Code und verständliche Meldung (Technisches steht nur im Log) */
  private explain(err: unknown): NonNullable<UpdateProgress['error']> {
    if (err instanceof Explained) return { code: err.code, message: fill(err.template, err.args), template: err.template, args: err.args };
    let code: UpdateErrorCode;
    if (err instanceof UpdateError) code = err.code;
    else if ((err as NodeJS.ErrnoException)?.code === 'ENOSPC') code = 'space';
    else {
      const byStep: Record<UpdateStep, UpdateErrorCode> = { check: 'install', download: 'download', prepare: 'install', trial: 'trial', backup: 'backup', handover: 'install' };
      code = byStep[this.current?.step ?? 'check'];
    }
    return { code, message: FRIENDLY[code] };
  }
}
