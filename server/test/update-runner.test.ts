import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp, onMysql } from './helpers';
import { ROOT_DIR } from '../src/config';
import { APP_VERSION } from '../src/lib/version';
import { BackupService } from '../src/core/backups';
import { ExtensionManager } from '../src/extensions/manager';
import { UpdateService } from '../src/core/updates';
import { MESSAGES, RELEASE_PUBLIC_KEY_FILE, type UpdateRunnerOptions } from '../src/core/update-runner';
import { allowedDownloadUrl, defaultDownload, nodeSatisfies, runTrialServer } from '../src/core/update-tools';
import { UpdateError, changedCoreFiles, readManifest } from '../src/core/update-files';
import { defineExtension, type ExtensionDefinition } from '../src/extensions/sdk';

/**
 * Update ausführen: Herunterladen (hier: aus einem im Test gebauten Release-Paket), prüfen, im Nebenordner
 * vorbereiten, Probelauf, Sicherung, Übergabe an den Wächter – und die Sperre für schreibende Anfragen.
 */
const V = APP_VERSION;
const INSTALLED = '0.0.1';
// Bis 0.9 gibt es mit MySQL kein Zurück (siehe Updates.previous)
const OLD = onMysql ? '0.10.1' : '0.0.1';

const temps: string[] = [];
const tmp = (prefix = 'elysium-runner-') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

let t: TestApp | undefined;
let receiver: http.Server | null = null;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  // Ein Update, das noch läuft (z. B. bei einem fehlgeschlagenen Test), erst ausklingen lassen
  await t?.ctx.updateRunner.idle();
  await t?.close();
  t = undefined;
  await new Promise((r) => (receiver ? receiver.close(r) : r(null)));
  receiver = null;
  vi.restoreAllMocks();
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** Wegwerf-Schlüsselpaar (Ed25519) nur für diese Tests – der echte Release-Schlüssel bleibt beim Besitzer */
const keyPair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { pub: publicKey.export({ type: 'spki', format: 'pem' }).toString(), priv: privateKey };
};
const TEST_KEY = keyPair();

// Das Release-Paket der aktuellen Version, einmal für alle Tests gebaut (ohne Oberfläche) und mit dem Testschlüssel signiert
let releaseDir = '';
beforeAll(() => {
  releaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-runner-release-'));
  execFileSync('node', [path.join(ROOT_DIR, 'scripts', 'build-release.mjs'), releaseDir], {
    cwd: ROOT_DIR,
    env: { ...process.env, ELYSIUM_SKIP_ADMIN_BUILD: '1' },
    stdio: 'pipe',
  });
  const manifest = fs.readFileSync(path.join(releaseDir, 'manifest.json'));
  fs.writeFileSync(path.join(releaseDir, 'manifest.json.sig'), `${crypto.sign(null, manifest, TEST_KEY.priv).toString('base64')}\n`);
}, 120_000);
afterAll(() => fs.rmSync(releaseDir, { recursive: true, force: true }));

/** Release, wie es die GitHub-API liefert (mit `signed: false` ohne `manifest.json.sig`) */
function feedRelease(body = `Neu in ${V}`, { signed = true } = {}) {
  const base = `https://github.com/Schneewittchelchen/elysium-cms/releases/download/v${V}`;
  const files = [`elysium-cms-${V}.tar.gz`, `elysium-cms-${V}.tar.gz.sha256`, 'manifest.json', ...(signed ? ['manifest.json.sig'] : [])];
  return {
    tag_name: `v${V}`,
    name: `Elysium CMS ${V}`,
    body,
    draft: false,
    prerelease: V.includes('-'),
    published_at: '2026-12-01T10:00:00Z',
    assets: files.map((name) => ({ name, browser_download_url: `${base}/${name}` })),
  };
}

/** Download-Attrappe: holt die Datei aus dem lokal gebauten Paket (statt von GitHub) */
const fromRelease = async (url: string, file: string) => {
  fs.copyFileSync(path.join(releaseDir, path.basename(new URL(url).pathname)), file);
};

/** Öffentliches Formular einer Extension (wie das Absenden bei „forms“) */
const formExtension: ExtensionDefinition = defineExtension({
  name: 'testform',
  version: '1.0.0',
  setup(ctx) {
    ctx.routes(async (app) => {
      app.post('/submit', async () => ({ ok: true }));
      app.get('/send', async () => {
        await ctx.post('http://127.0.0.1:9/hook', { hallo: 1 });
        return { sent: true };
      });
    });
  },
});

/** Extension, die schon in der laufenden Version nicht lädt */
const brokenExtension: ExtensionDefinition = defineExtension({
  name: 'kaputt',
  version: '1.0.0',
  setup() {
    throw new Error('heute schon kaputt');
  },
});

async function setup(
  opts: {
    runner?: Partial<UpdateRunnerOptions>;
    body?: string;
    config?: Record<string, unknown>;
    projectManifest?: Record<string, string>;
    extensions?: ExtensionDefinition[];
    releases?: unknown[];
    projectPackage?: Record<string, unknown>;
  } = {},
) {
  const project = tmp();
  // Eigene Extension (mit eigenem node_modules) neben dem Programm, dazu .env
  write(path.join(project, 'extensions/own/README.md'), 'eigene Extension\n');
  write(path.join(project, 'extensions/own/node_modules/dep/index.js'), 'module.exports = 1;\n');
  write(path.join(project, '.env'), 'LOG_LEVEL=warn\n');
  if (opts.projectPackage) write(path.join(project, 'package.json'), `${JSON.stringify(opts.projectPackage, null, 2)}\n`);
  if (opts.projectManifest) write(path.join(project, '.elysium/manifest.json'), JSON.stringify({ version: INSTALLED, createdAt: '2026-01-01T00:00:00Z', files: opts.projectManifest }));
  const exit = vi.fn();
  // Merkt sich, ob die eigene Extension während des Probelaufs im Nebenordner lag (ohne node_modules)
  const seen: { ownCopied?: boolean; ownModulesLinked?: boolean } = {};
  const trial = vi.fn(async (o: { extensionsDir: string }) => {
    seen.ownCopied = fs.existsSync(path.join(o.extensionsDir, 'own/README.md'));
    seen.ownModulesLinked = !!fs.lstatSync(path.join(o.extensionsDir, 'own/node_modules'), { throwIfNoEntry: false })?.isSymbolicLink();
    return { ok: true, extensionErrors: [] as { name: string; error: string }[] };
  });
  t = await createTestApp({
    config: { projectDir: project, launcher: true, extensionsDir: path.join(project, 'extensions'), ...opts.config },
    fetchReleases: async () => opts.releases ?? [feedRelease(opts.body)],
    installedVersion: INSTALLED,
    extensions: [formExtension, ...(opts.extensions ?? [])],
    updateRunner: { download: fromRelease, install: async () => {}, trial, exit, publicKey: TEST_KEY.pub, ...opts.runner },
  });
  // Die Test-Extension einschalten
  await t.req({ method: 'POST', url: '/api/admin/extensions/testform/enable', cookie: t.token });
  await t.ctx.updates.check(true);
  const updates = path.join(t.ctx.config.dataDir, 'updates');
  return { project, exit, trial, updates, seen };
}

const start = (payload: Record<string, unknown> = { version: V }) => t!.req({ method: 'POST', url: '/api/admin/update/start', payload, cookie: t!.token });

/** „Zurück zur vorherigen Version“ – mit der Bestätigung, die die Oberfläche mitschickt (Zielversion und Sicherung) */
const rollback = (payload: Record<string, unknown> | undefined, cookie = t!.token) => t!.req({ method: 'POST', url: '/api/admin/update/rollback', payload, cookie });

/** Wartet, bis das Update fertig ist: Fehler gesetzt oder Neustart angefordert */
async function settle(exit: ReturnType<typeof vi.fn>) {
  for (let i = 0; i < 600; i++) {
    const p = t!.ctx.updateRunner.progress;
    if (p?.error || exit.mock.calls.length) return p!;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Update wurde nicht fertig');
}

describe('Update ausführen', () => {
  it('Erfolg: Nebenordner vorbereitet, Sicherung „update“, Übergabe an den Wächter, Neustart mit 75', async () => {
    const { exit, trial, updates, project, seen } = await setup();
    const res = await start();
    expect(res.statusCode).toBe(202);
    const p = await settle(exit);
    expect(p).toMatchObject({ version: V, step: 'handover', error: null });
    expect(exit).toHaveBeenCalledWith(75);

    const handover = readJson(path.join(updates, 'handover.json'));
    const manifest = readJson(path.join(releaseDir, 'manifest.json')) as { files: Record<string, string> };
    expect(handover).toMatchObject({ mode: 'update', version: V, previousVersion: INSTALLED });
    expect(path.isAbsolute(handover.staged)).toBe(true);
    expect(handover.staged).toBe(path.join(updates, V, `elysium-cms-${V}`));
    // Ohne Manifest der Installation gelten die Dateien des neuen Manifests als Programmdateien
    expect([...handover.files].sort()).toEqual(Object.keys(manifest.files).sort());
    // Neues Manifest liegt für die nächste Version bereit
    expect(readJson(path.join(handover.staged, '.elysium/manifest.json')).version).toBe(V);
    // Die eigene Extension war im Probelauf dabei (ohne node_modules) …
    const trialOpts0 = (trial.mock.calls[0] as unknown as [{ staged: string }])[0];
    expect(trialOpts0.staged).toBe(handover.staged);
    // … kommt aber nicht mit in die Übergabe, ebenso wenig die .env: Der Wächter fasst sie so nie an
    expect(fs.existsSync(path.join(handover.staged, 'extensions/own'))).toBe(false);
    expect(fs.existsSync(path.join(handover.staged, '.env'))).toBe(false);
    // Mitgelieferte Extensions des Releases bleiben im Nebenordner
    expect(fs.existsSync(path.join(handover.staged, 'extensions/forms'))).toBe(true);
    expect(seen).toEqual({ ownCopied: true, ownModulesLinked: true });
    // node_modules der eigenen Extension bleibt, wo es ist
    expect(fs.existsSync(path.join(project, 'extensions/own/node_modules/dep/index.js'))).toBe(true);

    // Sicherung vor dem Update – von der Aufräumung ausgenommen, mit Kennzeichnung
    const backup = t!.ctx.backups.list().find((b) => b.name === handover.backup);
    expect(backup).toMatchObject({ kind: 'update', label: `vor Update auf ${V}` });

    // Probelauf mit Kopie der Datenbank im Probeordner und eigenem Extension-Ordner
    expect(trial).toHaveBeenCalledTimes(1);
    const trialOpts = (trial.mock.calls[0] as unknown as [{ staged: string; dataDir: string; extensionsDir: string }])[0];
    expect(trialOpts.staged).toBe(handover.staged);
    expect(trialOpts.dataDir).toBe(path.join(updates, 'trial'));
    expect(trialOpts.extensionsDir).toBe(path.join(handover.staged, 'extensions'));
    // Probeordner ist danach weg
    expect(fs.existsSync(path.join(updates, 'trial'))).toBe(false);

    const audit = t!.ctx.db.prepare("SELECT action, summary FROM audit_log WHERE action LIKE 'system.update%'").all() as { action: string; summary: string }[];
    expect(audit.some((a) => a.summary.includes(V))).toBe(true);
  }, 60_000);

  it('mit Manifest der Installation: Programmdateien der laufenden Version kommen aus .elysium/manifest.json', async () => {
    const hash = 'a'.repeat(64);
    const { exit, updates } = await setup({ projectManifest: { 'package.json': hash, 'server/src/alt.ts': hash } });
    expect((await start()).statusCode).toBe(202);
    await settle(exit);
    expect(readJson(path.join(updates, 'handover.json')).files.sort()).toEqual(['package.json', 'server/src/alt.ts']);
  }, 60_000);

  it('eigene Extension mit dem Ordnernamen einer neu mitgelieferten → Update abgelehnt, nichts überschrieben', async () => {
    const hash = 'a'.repeat(64);
    // Die laufende Version bringt „forms“ nicht mit – der Ordner gehört also der Website selbst
    const { exit, updates, project, trial } = await setup({ projectManifest: { 'package.json': hash } });
    write(path.join(project, 'extensions/forms/index.ts'), 'EIGENE EXTENSION\n');
    expect((await start()).statusCode).toBe(202);
    const p = await settle(exit);
    expect(p.error).toMatchObject({ code: 'extension', args: ['forms', V] });
    expect(p.error?.message).toContain('„forms“');
    expect(p.error?.message).toContain('Es wurde nichts verändert');
    // Vor dem Probelauf abgebrochen, keine Übergabe, die eigene Datei unangetastet
    expect(trial).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    expect(fs.existsSync(path.join(updates, V))).toBe(false);
    expect(fs.readFileSync(path.join(project, 'extensions/forms/index.ts'), 'utf8')).toBe('EIGENE EXTENSION\n');
    expect(t!.ctx.updateRunner.locked).toBe(false);
  }, 60_000);

  it('… ein Ordner, der genau der neu mitgelieferten Extension entspricht, hält das Update nicht auf', async () => {
    const hash = 'a'.repeat(64);
    const { exit, project } = await setup({ projectManifest: { 'package.json': hash } });
    // Gleicher Inhalt wie im neuen Release (z. B. von Hand vorab entpackt) – nichts ginge verloren
    write(path.join(project, 'extensions/forms/index.ts'), fs.readFileSync(path.join(ROOT_DIR, 'extensions/forms/index.ts'), 'utf8'));
    expect((await start()).statusCode).toBe(202);
    expect((await settle(exit)).error).toBeNull();
  }, 60_000);

  it('… eine zusätzliche eigene Datei darin blockiert dagegen weiterhin', async () => {
    const hash = 'a'.repeat(64);
    const { exit, project } = await setup({ projectManifest: { 'package.json': hash } });
    write(path.join(project, 'extensions/forms/index.ts'), fs.readFileSync(path.join(ROOT_DIR, 'extensions/forms/index.ts'), 'utf8'));
    write(path.join(project, 'extensions/forms/eigene-hilfe.ts'), 'export const x = 1;\n');
    expect((await start()).statusCode).toBe(202);
    expect((await settle(exit)).error).toMatchObject({ code: 'extension', args: ['forms', V] });
  }, 60_000);

  it('… eine schon mitgelieferte Extension (im Manifest der Installation) hält das Update nicht auf', async () => {
    const hash = 'a'.repeat(64);
    const { exit, project } = await setup({ projectManifest: { 'package.json': hash, 'extensions/forms/index.ts': hash } });
    write(path.join(project, 'extensions/forms/index.ts'), 'alte mitgelieferte Fassung\n');
    expect((await start()).statusCode).toBe(202);
    expect((await settle(exit)).error).toBeNull();
  }, 60_000);

  it('behält den Namen der Installation in package.json und package-lock.json (der Installer setzt den Ordnernamen)', async () => {
    const { exit, updates } = await setup({ projectPackage: { name: 'meine-website', version: INSTALLED, private: true } });
    expect((await start()).statusCode).toBe(202);
    expect((await settle(exit)).error).toBeNull();
    const staged = readJson(path.join(updates, 'handover.json')).staged as string;
    const pkg = readJson(path.join(staged, 'package.json'));
    expect(pkg.name).toBe('meine-website');
    expect(pkg.version).toBe(V);
    // Nur der Name ist anders: gegen das Manifest der neuen Version gilt die Datei als unverändert
    expect(Object.keys(pkg)[0]).toBe('name');
    const manifest = readManifest(path.join(staged, '.elysium/manifest.json'));
    expect(await changedCoreFiles(staged, manifest)).toEqual([]);
    if (fs.existsSync(path.join(staged, 'package-lock.json'))) {
      const lock = readJson(path.join(staged, 'package-lock.json'));
      expect(lock.name).toBe('meine-website');
      expect(lock.packages[''].name).toBe('meine-website');
    }
  }, 60_000);

  it('ohne NODE_ENV=test/development: nur von GitHub herunterladen (eine fremde Adresse wird abgelehnt, ohne Anfrage)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const foreign = { ...feedRelease(), assets: feedRelease().assets.map((a) => ({ ...a, browser_download_url: `https://example.com/${a.name}` })) };
    // download: undefined → der eingebaute Download mit seinen Regeln
    const { exit, updates } = await setup({ config: { updateTesting: false }, releases: [foreign], runner: { download: undefined } });
    expect((await start()).statusCode).toBe(202);
    const p = await settle(exit);
    expect(p.error?.code).toBe('download');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
  }, 60_000);

  it('Sicherung scheitert → backup, Sperre wieder aus, keine Übergabe', async () => {
    const { exit, updates } = await setup();
    vi.spyOn(t!.ctx.backups, 'create').mockRejectedValue(new Error('Platte kaputt'));
    expect((await start()).statusCode).toBe(202);
    const p = await settle(exit);
    expect(p.error?.code).toBe('backup');
    expect(t!.ctx.updateRunner.locked).toBe(false);
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    expect(exit).not.toHaveBeenCalled();
    // Speichern geht wieder
    const form = await t!.app.inject({ method: 'POST', url: '/api/ext/testform/submit', payload: { name: 'x' } });
    expect(form.statusCode).toBe(200);
  }, 60_000);

  it('Fehler beim Aufräumen nach einem Fehler → Sperre trotzdem aus, Fehler gemeldet, kein Absturz', async () => {
    const { exit, updates } = await setup();
    // Nach der Übergabe scheitert das Protokoll des Ablaufs (last-run.json ist ein Ordner) …
    write(path.join(updates, 'last-run.json', 'im-weg'), 'x');
    // … und auch das Entfernen der Übergabe
    const rmSync = fs.rmSync;
    vi.spyOn(fs, 'rmSync').mockImplementation((file, options) => {
      if (String(file).endsWith('handover.json')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      return rmSync(file, options);
    });
    expect((await start()).statusCode).toBe(202);
    const p = await settle(exit);
    await t!.ctx.updateRunner.idle();
    expect(p.error).not.toBeNull();
    // Das Entfernen der Übergabe ist wirklich gescheitert (sonst prüfte der Test nichts)
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(true);
    expect(t!.ctx.updateRunner.locked).toBe(false);
    expect(exit).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    fs.rmSync(path.join(updates, 'handover.json'));
    expect((await t!.app.inject({ method: 'POST', url: '/api/ext/testform/submit', payload: { name: 'x' } })).statusCode).toBe(200);
  }, 60_000);

  it('läuft gerade eine andere Sicherung, wird erst gewartet – Speichern bleibt so lange erlaubt', async () => {
    const { exit } = await setup();
    const backups = t!.ctx.backups as unknown as { running: boolean };
    backups.running = true;
    cleanups.push(() => (backups.running = false));
    expect((await start()).statusCode).toBe(202);
    for (let i = 0; i < 400 && t!.ctx.updateRunner.progress?.step !== 'backup'; i++) await new Promise((r) => setTimeout(r, 25));
    expect(t!.ctx.updateRunner.progress?.step).toBe('backup');
    await new Promise((r) => setTimeout(r, 300));
    expect(t!.ctx.updateRunner.locked).toBe(false);
    expect((await t!.app.inject({ method: 'POST', url: '/api/ext/testform/submit', payload: { name: 'x' } })).statusCode).toBe(200);
    backups.running = false;
    const p = await settle(exit);
    expect(p.error).toBeNull();
    expect(t!.ctx.updateRunner.locked).toBe(true);
  }, 60_000);

  it('falsche Prüfsumme → checksum, Download-Ordner weg, keine Übergabe', async () => {
    const download = async (url: string, file: string) => {
      if (file.endsWith('.sha256')) fs.writeFileSync(file, `${'0'.repeat(64)}  elysium-cms-${V}.tar.gz\n`);
      else await fromRelease(url, file);
    };
    const { exit, updates } = await setup({ runner: { download } });
    expect((await start()).statusCode).toBe(202);
    const p = await settle(exit);
    expect(p.error?.code).toBe('checksum');
    expect(p.error?.message).toMatch(/beschädigt/);
    expect(fs.existsSync(path.join(updates, V))).toBe(false);
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    expect(t!.ctx.updateRunner.locked).toBe(false);
    expect(exit).not.toHaveBeenCalled();
    // Fehler steht auch im Stand für die Oberfläche
    expect((await t!.req({ method: 'GET', url: '/api/admin/update', cookie: t!.token })).json().progress.error.code).toBe('checksum');
  }, 60_000);

  describe('Signatur', () => {
    /** Erwartet den Abbruch wegen der Signatur – nichts vorbereitet, keine Übergabe, Sperre aus */
    async function expectRejected(exit: ReturnType<typeof vi.fn>, updates: string) {
      const p = await settle(exit);
      expect(p.error?.code).toBe('signature');
      expect(p.error?.message).toBe(MESSAGES.signature);
      expect(fs.existsSync(path.join(updates, V))).toBe(false);
      expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
      expect(t!.ctx.updateRunner.locked).toBe(false);
      expect(exit).not.toHaveBeenCalled();
    }
    const tarballCalls = (download: ReturnType<typeof vi.fn>) => download.mock.calls.filter(([url]) => String(url).endsWith('.tar.gz'));

    it('der öffentliche Schlüssel liegt an fester Stelle im Programm', () => {
      expect(RELEASE_PUBLIC_KEY_FILE).toBe(path.join(ROOT_DIR, 'server', 'release-signing-key.pub'));
    });

    it('Installation ohne öffentlichen Schlüssel → kein Update (fail closed), nichts heruntergeladen', async () => {
      const download = vi.fn(fromRelease);
      const { exit, updates } = await setup({ runner: { download, publicKey: null } });
      expect((await start()).statusCode).toBe(202);
      await expectRejected(exit, updates);
      expect(download).not.toHaveBeenCalled();
    }, 60_000);

    it('Release ohne Signatur → abgelehnt, das Archiv wird gar nicht erst geladen', async () => {
      const download = vi.fn(fromRelease);
      const { exit, updates } = await setup({ runner: { download }, releases: [feedRelease(undefined, { signed: false })] });
      await start();
      await expectRejected(exit, updates);
      expect(tarballCalls(download)).toEqual([]);
    }, 60_000);

    it('Signatur von einem fremden Schlüssel → abgelehnt, bevor das Archiv geladen und entpackt wird', async () => {
      const download = vi.fn(fromRelease);
      const { exit, updates } = await setup({ runner: { download, publicKey: keyPair().pub } });
      await start();
      await expectRejected(exit, updates);
      expect(tarballCalls(download)).toEqual([]);
    }, 60_000);

    it('verändertes Manifest (Signatur passt nicht mehr) → abgelehnt', async () => {
      const download = vi.fn(async (url: string, file: string) => {
        await fromRelease(url, file);
        if (file.endsWith('manifest.json')) fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"files"', '"files" '));
      });
      const { exit, updates } = await setup({ runner: { download } });
      await start();
      await expectRejected(exit, updates);
    }, 60_000);

    it('anderes Archiv mit passender .sha256-Datei, aber nicht das signierte → abgelehnt vor dem Entpacken', async () => {
      // Wer Archiv und Prüfsummen-Datei austauschen kann, kommt trotzdem nicht am signierten Manifest vorbei
      const fake = tmp('elysium-runner-fake-');
      write(path.join(fake, `elysium-cms-${V}`, 'server/src/index.ts'), 'eingeschleust\n');
      execFileSync('tar', ['-czf', 'fake.tar.gz', `elysium-cms-${V}`], { cwd: fake, env: { ...process.env, COPYFILE_DISABLE: '1' } });
      const fakeHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(fake, 'fake.tar.gz'))).digest('hex');
      const download = vi.fn(async (url: string, file: string) => {
        if (file.endsWith('.tar.gz')) fs.copyFileSync(path.join(fake, 'fake.tar.gz'), file);
        else if (file.endsWith('.sha256')) fs.writeFileSync(file, `${fakeHash}  elysium-cms-${V}.tar.gz\n`);
        else await fromRelease(url, file);
      });
      const { exit, updates } = await setup({ runner: { download } });
      await start();
      await expectRejected(exit, updates);
    }, 60_000);

    it('Release-Angaben aus einer Prüfung vor 0.9 (ohne Signatur-Adresse) → die Signatur wird neben dem Manifest geholt', async () => {
      const download = vi.fn(fromRelease);
      const { exit } = await setup({ runner: { download } });
      const cache = t!.ctx.settings.get<{ releases: { assets: Record<string, unknown> }[] }>('updates.cache', { releases: [] });
      for (const r of cache.releases) delete r.assets.signature;
      t!.ctx.settings.set('updates.cache', cache);
      await start();
      const p = await settle(exit);
      expect(p.error).toBeNull();
      expect(download.mock.calls.some(([url]) => String(url).endsWith(`/v${V}/manifest.json.sig`))).toBe(true);
    }, 60_000);
  });

  it('Probelauf meldet eine kaputte Extension → trial mit Namen, alles aufgeräumt', async () => {
    const trial = async () => ({ ok: false, extensionErrors: [{ name: 'newsletter', error: 'boom' }] });
    const { exit, updates, project } = await setup({ runner: { trial } });
    expect((await start()).statusCode).toBe(202);
    const p = await settle(exit);
    expect(p.error?.code).toBe('trial');
    expect(p.error?.message).toContain('newsletter');
    expect(p.error?.message).toBe(`Die Extension „newsletter“ startet mit Version ${V} nicht: boom`);
    expect(p.error).toMatchObject({ template: 'Die Extension „{0}“ startet mit Version {1} nicht: {2}', args: ['newsletter', V, 'boom'] });
    expect(fs.existsSync(path.join(updates, V))).toBe(false);
    expect(fs.existsSync(path.join(updates, 'trial'))).toBe(false);
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    expect(t!.ctx.backups.list().some((b) => b.kind === 'update')).toBe(false);
    const audit = t!.ctx.db.prepare("SELECT summary FROM audit_log WHERE action = 'system.update.failed'").all() as { summary: string }[];
    expect(audit).toHaveLength(1);
    // Beim Aufräumen wurde nur die Verknüpfung entfernt – das node_modules der eigenen Extension ist unversehrt
    expect(fs.readFileSync(path.join(project, 'extensions/own/node_modules/dep/index.js'), 'utf8')).toBe('module.exports = 1;\n');
    // Danach lässt sich sofort neu starten
    expect(t!.ctx.updateRunner.locked).toBe(false);
    expect((await start()).statusCode).toBe(202);
    await settle(exit);
  }, 60_000);

  it('eine heute schon kaputte Extension hält das Update nicht auf', async () => {
    const trial = async () => ({ ok: false, navigationOk: true, extensionErrors: [{ name: 'kaputt', error: 'immer noch kaputt' }] });
    const { exit } = await setup({ runner: { trial }, extensions: [brokenExtension] });
    expect(t!.ctx.extensions.list().find((e) => e.name === 'kaputt')?.error).toBe('heute schon kaputt');
    expect((await start()).statusCode).toBe(202);
    const p = await settle(exit);
    expect(p.error).toBeNull();
    expect(exit).toHaveBeenCalledWith(75);
  }, 60_000);

  it('… aber eine heute kaputte Extension macht eine Version, die nicht läuft, nicht gesund', async () => {
    const trial = async () => ({ ok: false, navigationOk: false, extensionErrors: [{ name: 'kaputt', error: 'immer noch kaputt' }] });
    const { exit } = await setup({ runner: { trial }, extensions: [brokenExtension] });
    await start();
    const p = await settle(exit);
    expect(p.error).toMatchObject({ code: 'trial', message: 'Die neue Version ließ sich zur Probe nicht starten. Es wurde nichts verändert.' });
  }, 60_000);

  it('Probelauf ohne Antwort → trial mit allgemeiner Meldung', async () => {
    const { exit } = await setup({ runner: { trial: async () => ({ ok: false, extensionErrors: [] }) } });
    await start();
    const p = await settle(exit);
    expect(p.error).toMatchObject({ code: 'trial', message: 'Die neue Version ließ sich zur Probe nicht starten. Es wurde nichts verändert.' });
  }, 60_000);

  it('Installation der Bausteine scheitert → install, ohne Technik-Details in der Meldung', async () => {
    const install = async () => {
      throw new Error('npm ERR! code ENOENT exit code 1');
    };
    const { exit, updates } = await setup({ runner: { install } });
    await start();
    const p = await settle(exit);
    expect(p.error?.code).toBe('install');
    expect(p.error?.message).not.toMatch(/npm|ENOENT|exit code/);
    expect(fs.existsSync(path.join(updates, V))).toBe(false);
  }, 60_000);

  it('zu wenig Speicherplatz → space, nichts heruntergeladen', async () => {
    const download = vi.fn(fromRelease);
    const { exit, updates } = await setup({ runner: { freeBytes: () => 0, download } });
    await start();
    const p = await settle(exit);
    expect(p.error?.code).toBe('space');
    expect(p.error?.message).toMatch(/Speicherplatz/);
    expect(download).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(updates, V))).toBe(false);
  }, 60_000);

  it('zu alte Node-Version → node', async () => {
    const { exit } = await setup({ runner: { nodeVersion: '18.0.0' } });
    await start();
    const p = await settle(exit);
    expect(p.error?.code).toBe('node');
    expect(p.error?.message).toContain('18.0.0');
  }, 60_000);

  it('zweiter Start während des ersten → 409 busy', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const download = async (url: string, file: string) => {
      await gate;
      await fromRelease(url, file);
    };
    const { exit } = await setup({ runner: { download } });
    cleanups.push(release); // auch wenn eine Erwartung scheitert: Download freigeben, damit das Update endet
    expect((await start()).statusCode).toBe(202);
    const second = await start();
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe('busy');
    for (let i = 0; i < 200 && t!.ctx.updateRunner.progress?.step !== 'download'; i++) await new Promise((r) => setTimeout(r, 10));
    expect(t!.ctx.updateRunner.progress?.step).toBe('download');
    expect((await start()).statusCode).toBe(409);
    // Auch direkt am Ablauf (nicht nur in der Route): nur einer zur Zeit
    expect(() => t!.ctx.updateRunner.start(V, { acceptBreaking: false, userId: 1 })).toThrow();
    expect((await t!.req({ method: 'POST', url: '/api/admin/update/rollback', cookie: t!.token })).statusCode).toBe(409);
    release();
    expect((await settle(exit)).error).toBeNull();
  }, 60_000);

  it('Breaking Changes ohne Bestätigung → 422, mit Bestätigung → 202', async () => {
    const { exit } = await setup({ body: '### Breaking changes\n- Alles neu' });
    const res = await start({ version: V });
    expect(res.statusCode).toBe(422);
    expect(t!.ctx.updateRunner.progress).toBeNull();
    expect((await start({ version: V, acceptBreaking: true })).statusCode).toBe(202);
    await settle(exit);
  }, 60_000);

  it('Gründe gegen ein Ein-Klick-Update → 409 not-allowed; unbekannte Version → 404', async () => {
    await setup({ config: { launcher: false } });
    const res = await start();
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('not-allowed');
    await t!.close();
    t = undefined;
    await setup();
    expect((await start({ version: '9.9.9' })).statusCode).toBe(404);
  }, 60_000);

  it('nur mit settings.manage', async () => {
    await setup();
    expect((await t!.req({ method: 'POST', url: '/api/admin/update/start', payload: { version: V } })).statusCode).toBe(401);
  }, 60_000);
});

describe('Sperre während des Updates', () => {
  it('schreibende Anfragen → 503 UPDATING; Lesen, Anmeldung und Abmelden gehen weiter', async () => {
    const { exit } = await setup();
    await start();
    await settle(exit);
    expect(t!.ctx.updateRunner.locked).toBe(true);

    const put = await t!.req({ method: 'PUT', url: '/api/admin/pages/1', payload: { title: 'x' }, cookie: t!.token });
    expect(put.statusCode).toBe(503);
    expect(put.headers['retry-after']).toBe('30');
    expect(put.json()).toEqual({ error: 'UPDATING', message: 'Elysium CMS wird gerade aktualisiert – bitte versuche es in einer Minute noch einmal.' });

    // Öffentliches Formular-Absenden (Extension-Route, ohne Anmeldung)
    const form = await t!.app.inject({ method: 'POST', url: '/api/ext/testform/submit', payload: { name: 'x' } });
    expect(form.statusCode).toBe(503);
    expect(form.json().error).toBe('UPDATING');

    expect((await t!.req({ method: 'GET', url: '/api/admin/update', cookie: t!.token })).statusCode).toBe(200);
    expect((await t!.app.inject({ method: 'HEAD', url: '/api/meta' })).statusCode).not.toBe(503);
    // Anmelden (auch per Passkey) geht weiter …
    const login = await t!.req({ method: 'POST', url: '/api/auth/login', payload: { email: 'nobody@example.com', password: 'falsch-falsch' } });
    expect(login.statusCode).not.toBe(503);
    expect((await t!.req({ method: 'POST', url: '/api/auth/passkey-login/options', payload: {} })).statusCode).not.toBe(503);
    expect((await t!.req({ method: 'POST', url: '/api/auth/passkey-login', payload: {} })).statusCode).not.toBe(503);
    // … einen Link aus einer Mail (Einladung, Passwort zurücksetzen) öffnen auch – das war bis 0.8 ein GET
    expect((await t!.req({ method: 'POST', url: '/api/auth/link/info', payload: { token: 'x'.repeat(43) } })).statusCode).not.toBe(503);
    // … Änderungen am eigenen Konto nicht: Sie gingen bei einem Rückfall still verloren
    const blocked = [
      // Das neue Passwort über den Link setzen – war auch bis 0.8 während der Sperre gesperrt
      { method: 'POST', url: '/api/auth/link', payload: { token: 'x'.repeat(43), password: 'ein-neues-passwort' } },
      { method: 'POST', url: '/api/auth/password', payload: { current: 'x', next: 'y' } },
      { method: 'PATCH', url: '/api/auth/me', payload: { name: 'Neu' } },
      { method: 'POST', url: '/api/auth/totp/setup', payload: {} },
      { method: 'POST', url: '/api/auth/totp/enable', payload: {} },
      { method: 'POST', url: '/api/auth/totp/disable', payload: {} },
      { method: 'POST', url: '/api/auth/totp/recovery-codes', payload: {} },
      { method: 'POST', url: '/api/auth/passkeys/options', payload: {} },
      { method: 'POST', url: '/api/auth/passkeys', payload: {} },
      { method: 'DELETE', url: '/api/auth/passkeys/1' },
    ] as const;
    for (const r of blocked) {
      const res = await t!.req({ ...r, cookie: t!.token });
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(503);
    }
    expect((await t!.req({ method: 'POST', url: '/api/auth/logout', cookie: t!.token })).statusCode).not.toBe(503);
  }, 60_000);

  it('ohne Update keine Sperre', async () => {
    await setup();
    expect(t!.ctx.updateRunner.locked).toBe(false);
    const form = await t!.app.inject({ method: 'POST', url: '/api/ext/testform/submit', payload: { name: 'x' } });
    expect(form.statusCode).toBe(200);
  }, 60_000);
});

describe('Zurück zur vorherigen Version', () => {
  const keepPrevious = (updates: string, version = OLD) => {
    write(path.join(updates, 'previous/.version'), version);
    write(path.join(updates, 'previous/.swap.json'), JSON.stringify({ version: V, previousVersion: version, state: 'swapped', moved: [], installed: [], modulesOld: [], modulesNew: [] }));
  };

  it('ohne aufbewahrte Version → 409 not-allowed', async () => {
    await setup();
    const res = await t!.req({ method: 'POST', url: '/api/admin/update/rollback', cookie: t!.token });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('not-allowed');
  }, 60_000);

  it('mit aufbewahrter Version → Übergabe „rollback“ und Neustart; Datenbank nur zurück, wenn sich ihr Aufbau geändert hat', async () => {
    const { exit, updates } = await setup();
    keepPrevious(updates);
    // Das Update hat die Datenbank umgebaut: Stand bei der Sicherung war älter
    const backup = await t!.ctx.backups.create('update', `vor Update auf ${INSTALLED}`);
    write(path.join(updates, 'last-run.json'), JSON.stringify({ mode: 'update', version: INSTALLED, previousVersion: '0.0.0', backup: backup.name, schema: 0, userId: 1, at: '2026-12-01T10:00:00Z' }));
    expect(t!.ctx.updates.installed).toBe(INSTALLED);
    const status = (await t!.req({ method: 'GET', url: '/api/admin/update', cookie: t!.token })).json();
    expect(status.previous).toBe(OLD);

    // Ohne (oder mit veralteter) Bestätigung passiert nichts – die Datenbank käme zurück
    expect((await rollback(undefined)).statusCode).toBe(400);
    expect((await rollback({ version: OLD, backup: null })).statusCode).toBe(400);
    expect((await rollback({ version: '0.0.2', backup: backup.name })).statusCode).toBe(400);
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    // Einstellungen ändern reicht dafür nicht: Wer die Datenbank zurückspielt, muss alle Rechte haben
    const roleId = ((await t!.req({ method: 'POST', url: '/api/admin/roles', cookie: t!.token, payload: { name: 'Technik', permissions: ['settings.manage'], pageMounts: [] } })).json() as { id: number }).id;
    await t!.req({ method: 'POST', url: '/api/admin/users', cookie: t!.token, payload: { name: 'Tina', email: 'tina@example.com', password: 'auch-geheim-456', roleIds: [roleId] } });
    const tina = await t!.login('tina@example.com', 'auch-geheim-456');
    expect((await rollback({ version: OLD, backup: backup.name }, tina)).statusCode).toBe(403);
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);

    const res = await rollback({ version: OLD, backup: backup.name });
    expect(res.statusCode).toBe(202);
    await settle(exit);
    expect(exit).toHaveBeenCalledWith(75);
    const handover = readJson(path.join(updates, 'handover.json'));
    expect(handover).toMatchObject({ mode: 'rollback', version: OLD, files: [], backup: backup.name, previousVersion: INSTALLED });
    expect(t!.ctx.updateRunner.locked).toBe(true);
    expect(readJson(path.join(updates, 'last-run.json'))).toMatchObject({ mode: 'rollback', version: OLD, userId: 1 });
  }, 60_000);

  it('müsste die Datenbank zurück, aber die Sicherung fehlt → 409, nichts angestoßen', async () => {
    const { updates } = await setup();
    keepPrevious(updates);
    write(path.join(updates, 'last-run.json'), JSON.stringify({ mode: 'update', version: INSTALLED, previousVersion: '0.0.0', backup: 'elysium-20261201-100000', schema: 0, userId: 1, at: '2026-12-01T10:00:00Z' }));
    const res = await t!.req({ method: 'POST', url: '/api/admin/update/rollback', cookie: t!.token });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('not-allowed');
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    expect(t!.ctx.updateRunner.locked).toBe(false);
  }, 60_000);

  it('ohne Umbau der Datenbank bleibt sie, wie sie ist (keine Sicherung in der Übergabe)', async () => {
    const { exit, updates } = await setup();
    keepPrevious(updates);
    const schema = (t!.ctx.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v;
    write(path.join(updates, 'last-run.json'), JSON.stringify({ mode: 'update', version: INSTALLED, previousVersion: '0.0.0', backup: 'elysium-20261201-100000', schema, userId: 1, at: '2026-12-01T10:00:00Z' }));
    // Auch hier nur mit Bestätigung der Zielversion; dafür reicht „Einstellungen ändern“
    expect((await rollback(undefined)).statusCode).toBe(400);
    expect((await rollback({ version: OLD, backup: null })).statusCode).toBe(202);
    await settle(exit);
    expect(readJson(path.join(updates, 'handover.json')).backup).toBeUndefined();
  }, 60_000);
});

describe('Ergebnis nach dem Neustart', () => {
  it('liest result.json, schreibt genau einmal ins Protokoll', async () => {
    const { updates } = await setup();
    write(path.join(updates, 'last-run.json'), JSON.stringify({ mode: 'update', version: '0.6.0', previousVersion: '0.5.0', backup: 'elysium-20261201-100000', schema: 1, userId: 1, at: '2026-12-01T10:00:00Z' }));
    write(path.join(updates, 'result.json'), JSON.stringify({ ok: false, version: '0.6.0', message: 'Die neue Version hat sich beim Start sofort wieder beendet.', at: '2026-12-01T10:01:00Z' }));
    const s1 = await t!.ctx.updates.status();
    expect(s1.lastResult).toEqual({ ok: false, version: '0.6.0', message: 'Die neue Version hat sich beim Start sofort wieder beendet.', at: '2026-12-01T10:01:00Z' });
    await t!.ctx.updates.status();
    const rows = t!.ctx.db.prepare("SELECT user_id, summary FROM audit_log WHERE action LIKE 'system.update%'").all() as { user_id: number; summary: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.summary).toContain('0.6.0');
    expect(rows[0]!.summary).toContain('sofort wieder beendet');
    expect(rows[0]!.user_id).toBe(1);

    // Erfolg eines späteren Updates: wieder genau ein Eintrag
    write(path.join(updates, 'result.json'), JSON.stringify({ ok: true, version: '0.6.1', at: '2026-12-02T10:01:00Z' }));
    const s2 = await t!.ctx.updates.status();
    expect(s2.lastResult).toMatchObject({ ok: true, version: '0.6.1', message: '' });
    await t!.ctx.updates.status();
    expect((t!.ctx.db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action LIKE 'system.update%'").get() as { c: number }).c).toBe(2);
  }, 60_000);
});

describe('Probelauf-Modus (ELYSIUM_TRIAL=1)', () => {
  it('keine geplanten Aufgaben, keine Sicherungen, keine Webhooks, kein ctx.post; Gesundheit unter /api/trial/health', async () => {
    const backupStart = vi.spyOn(BackupService.prototype, 'start');
    const updatesStart = vi.spyOn(UpdateService.prototype, 'start');
    const scheduler = vi.spyOn(ExtensionManager.prototype, 'startScheduler');
    t = await createTestApp({ demo: true, config: { trial: true, projectDir: tmp() }, extensions: [formExtension] });
    expect(backupStart).not.toHaveBeenCalled();
    expect(updatesStart).not.toHaveBeenCalled();
    expect(scheduler).not.toHaveBeenCalled();

    // Webhook auf einen Empfänger: im Probelauf geht nichts raus
    const got: string[] = [];
    receiver = http.createServer((req, res) => {
      got.push(req.url ?? '');
      res.end('ok');
    });
    await new Promise<void>((r) => receiver!.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
    const api = (method: 'GET' | 'POST' | 'PUT', u: string, payload?: unknown) => t!.req({ method, url: u, payload: payload as object, cookie: t!.token });
    expect((await api('POST', '/api/admin/webhooks', { name: 'Build', url, events: ['page:afterPublish'] })).statusCode).toBe(200);
    const page = ((await api('GET', '/api/admin/pages')).json() as { id: number }[])[0]!;
    expect((await api('POST', `/api/admin/pages/${page.id}/publish`, {})).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 150));
    expect(got).toEqual([]);

    // Extensions können nichts verschicken
    await api('POST', '/api/admin/extensions/testform/enable');
    const send = await api('GET', '/api/ext/testform/send');
    expect(send.statusCode).toBe(500);
    expect(got).toEqual([]);

    const health = await t!.app.inject({ method: 'GET', url: '/api/trial/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true, navigationOk: true, extensionErrors: [] });
  }, 60_000);

  it('Gesundheit meldet Navigation und kaputte Extensions getrennt', async () => {
    t = await createTestApp({ demo: true, config: { trial: true, projectDir: tmp() }, extensions: [brokenExtension] });
    t.ctx.extensions.setEnabled('kaputt', true);
    const health = await t.app.inject({ method: 'GET', url: '/api/trial/health' });
    expect(health.json()).toEqual({ ok: false, navigationOk: true, extensionErrors: [{ name: 'kaputt', error: 'heute schon kaputt' }] });
  }, 60_000);

  it('ohne Probelauf-Modus gibt es /api/trial/health nicht', async () => {
    t = await createTestApp({ config: { projectDir: tmp() } });
    expect((await t.app.inject({ method: 'GET', url: '/api/trial/health' })).statusCode).toBe(404);
  });
});

describe('Probelauf mit echtem Server', () => {
  it('startet die vorbereitete Version an einer Kopie der Datenbank, prüft sie und beendet sie wieder', async () => {
    // „npm ci“ ersetzt: Die Abhängigkeiten des Repos werden verknüpft statt installiert
    const install = async (dir: string) => {
      fs.symlinkSync(path.join(ROOT_DIR, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
    };
    const trial = vi.fn(runTrialServer);
    const { exit, updates } = await setup({ runner: { install, trial } });
    // Der Probelauf darf nie an die echte MySQL-Datenbank – hier zeigt sie ins Leere, der Probelauf liefe damit nicht an
    vi.stubEnv('ELYSIUM_DATABASE_URL', 'mysql://niemand:nichts@127.0.0.1:1/echt');
    cleanups.push(() => void vi.unstubAllEnvs());
    expect((await start()).statusCode).toBe(202);
    const p = await settle(exit);
    expect(p.error).toBeNull();
    expect(exit).toHaveBeenCalledWith(75);
    // Der echte Server des Probelaufs lief mit eigenem Datenordner und eigenem Extension-Ordner
    const opts = trial.mock.calls[0]![0];
    expect(opts.env).toMatchObject({ NODE_ENV: 'production', ELYSIUM_TRIAL: '1', ELYSIUM_DATA_DIR: path.join(updates, 'trial'), ELYSIUM_SKIP_ENV_FILE: '1', ELYSIUM_UPDATE_CHECK: 'false' });
    expect(opts.env.ELYSIUM_LAUNCHER).toBeUndefined();
    expect(await trial.mock.results[0]!.value).toEqual({ ok: true, navigationOk: true, extensionErrors: [] });
    expect(fs.existsSync(path.join(updates, 'trial'))).toBe(false);
    // Verknüpfung zum node_modules der eigenen Extension ist nach dem Probelauf wieder weg
    const staged = readJson(path.join(updates, 'handover.json')).staged as string;
    expect(fs.lstatSync(path.join(staged, 'extensions/own/node_modules'), { throwIfNoEntry: false })).toBeUndefined();
    expect(opts.env.ELYSIUM_DATABASE_URL).toBeUndefined();
    expect(fs.readdirSync(path.join(t!.ctx.config.dataDir)).filter((f) => f.endsWith('.bak.sqlite'))).toEqual([]);
  }, 120_000);
});

describe('Sicherungen vor Updates', () => {
  it('die der letzten beiden Updates bleiben, auch über die eingestellte Anzahl hinaus', async () => {
    t = await createTestApp({ config: { projectDir: tmp() } });
    t.ctx.backups.setSettings({ auto: true, keep: 1 });
    // Jede Sicherung zu ihrer eigenen Zeit (der Name ist der Zeitpunkt)
    vi.useFakeTimers({ toFake: ['Date'] });
    cleanups.push(() => vi.useRealTimers());
    let at = Date.parse('2026-12-01T10:00:00Z');
    const create = (kind: 'update' | 'manual', label?: string) => {
      vi.setSystemTime((at += 60_000));
      return t!.ctx.backups.create(kind, label);
    };
    const u1 = await create('update', 'vor Update auf 0.6.0');
    const u2 = await create('update', 'vor Update auf 0.7.0');
    const m1 = await create('manual');
    const u3 = await create('update', 'vor Update auf 0.8.0');
    const m2 = await create('manual');
    const names = t.ctx.backups.list().map((b) => b.name);
    expect(names).toContain(u2.name);
    expect(names).toContain(u3.name);
    expect(names).toContain(m2.name);
    expect(names).not.toContain(u1.name);
    expect(names).not.toContain(m1.name);
    expect(t.ctx.backups.list().find((b) => b.name === u3.name)).toMatchObject({ kind: 'update', label: 'vor Update auf 0.8.0' });
  });
});

describe('Herunterladen', () => {
  it('nur https, im Produktivbetrieb nur von den Releases auf GitHub', async () => {
    const file = path.join(tmp(), 'x');
    const signal = new AbortController().signal;
    const fails = async (strict: boolean, url: string) => {
      const err = await defaultDownload(strict)(url, file, signal).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(UpdateError);
      expect((err as UpdateError).code).toBe('download');
    };
    await fails(true, 'https://example.com/elysium-cms-1.0.0.tar.gz');
    await fails(true, 'https://github.com/someone-else/elysium-cms/releases/download/v1.0.0/x.tar.gz');
    await fails(true, `file://${file}`);
    await fails(false, `file://${file}`);
    await fails(false, 'http://127.0.0.1:9/x');
    // Punkt-Segmente und kodierte Zeichen: geprüft wird die Adresse, die fetch tatsächlich aufrufen würde
    const prefix = 'https://github.com/Schneewittchelchen/elysium-cms/releases/download/';
    await fails(true, `${prefix}../../../../evil/repo/releases/download/v1/x.tar.gz`);
    await fails(true, `${prefix}%2e%2e/%2E%2E/%2e%2e/%2e%2e/evil/repo/releases/download/v1/x.tar.gz`);
    await fails(true, `${prefix}v1%2f..%2f..%2fx.tar.gz`);
    await fails(true, `https://github.com@evil.example/Schneewittchelchen/elysium-cms/releases/download/v1/x.tar.gz`);
    await fails(true, `https://user:pw@github.com/Schneewittchelchen/elysium-cms/releases/download/v1/x.tar.gz`);
    await fails(true, `https://github.com.evil.example/Schneewittchelchen/elysium-cms/releases/download/v1/x.tar.gz`);
    expect(fs.existsSync(file)).toBe(false);
    // Die echten Adressen gehen durch (normalisiert)
    expect(allowedDownloadUrl(`${prefix}v0.6.0-beta/elysium-cms-0.6.0-beta.tar.gz`, true)?.href).toBe(`${prefix}v0.6.0-beta/elysium-cms-0.6.0-beta.tar.gz`);
    expect(allowedDownloadUrl(`${prefix}v0.6.0/./manifest.json`, true)?.href).toBe(`${prefix}v0.6.0/manifest.json`);
    expect(allowedDownloadUrl(`${prefix}../../../../evil/repo/releases/download/v1/x.tar.gz`, true)).toBeNull();
    // Nur mit NODE_ENV=test/development (eigener Feed): jede https-Adresse
    expect(allowedDownloadUrl('https://example.com/elysium-cms-1.0.0.tar.gz', false)?.href).toBe('https://example.com/elysium-cms-1.0.0.tar.gz');
  });
});

describe('Node-Version', () => {
  it('prüft gängige Angaben aus engines.node', () => {
    expect(nodeSatisfies('>=22', '22.1.0')).toBe(true);
    expect(nodeSatisfies('>=22', '20.11.1')).toBe(false);
    expect(nodeSatisfies('>=22.12.0', '22.11.0')).toBe(false);
    expect(nodeSatisfies('^22 || >=24', '23.0.0')).toBe(false);
    expect(nodeSatisfies('^22 || >=24', '24.1.0')).toBe(true);
    expect(nodeSatisfies('>=20 <23', '22.0.0')).toBe(true);
    expect(nodeSatisfies('>=20 <23', '23.0.0')).toBe(false);
    expect(nodeSatisfies('~22.3', '22.3.9')).toBe(true);
    expect(nodeSatisfies('22.x', '22.5.0')).toBe(true);
    expect(nodeSatisfies('', '22.5.0')).toBe(true);
    expect(nodeSatisfies('etwas Unbekanntes', '22.5.0')).toBe(true);
  });
});

describe('Rückkehr nach einem abgebrochenen weiteren Update', () => {
  it('ein weiteres, abgebrochenes Update verdeckt nicht, dass für den Rückweg die Datenbank zurück muss', async () => {
    const { exit, updates } = await setup();
    write(path.join(updates, 'previous/.version'), OLD);
    write(path.join(updates, 'previous/.swap.json'), JSON.stringify({ version: INSTALLED, previousVersion: OLD, state: 'swapped', moved: [], installed: [], modulesOld: [], modulesNew: [] }));
    const backup = await t!.ctx.backups.create('update', `vor Update auf ${INSTALLED}`);
    write(path.join(updates, 'last-run.json'), JSON.stringify({ mode: 'update', version: INSTALLED, previousVersion: OLD, backup: backup.name, schema: 0, userId: 1, at: '2026-12-01T10:00:00Z' }));
    expect(t!.ctx.updateRunner.rollbackPlan()).toEqual({ version: OLD, backup: backup.name });

    // Das nächste Update kommt bis zur Übergabe, dann geht der Rechner aus; der Wächter verwirft sie beim Start
    expect((await start()).statusCode).toBe(202);
    await settle(exit);
    fs.rmSync(path.join(updates, 'handover.json'));
    expect(t!.ctx.updateRunner.rollbackPlan()).toEqual({ version: OLD, backup: backup.name });
  }, 60_000);
});
