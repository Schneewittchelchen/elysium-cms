import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, type AppConfig } from '../src/config';
import { openDatabase } from '../src/db/connection';
import { createContext, type AppContext } from '../src/core/context';
import { updateCommand, type UpdateCliOptions } from '../src/core/update-cli';
import type { UpdateRunnerOptions } from '../src/core/update-runner';

/**
 * CLI: `update`, `update --check`, `update --rollback`. Die echten Befehle laufen als eigener Prozess (Server-Erkennung,
 * „aktuell“); der Ablauf mit Tauschen und Zurückkehren direkt über das Modul – mit einem im Test gebauten Release-Paket.
 */
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TSX = pathToFileURL(path.join(REPO, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const RUNNING = 'Elysium CMS läuft gerade. Starte das Update im Backend unter Einstellungen → Update, oder beende den Server und versuche es dann erneut.';
const DONE = 'Fertig – starte Elysium CMS jetzt mit npm start.';
const INSTALLED = '0.0.1';
const NEXT = '9.9.9';

const temps: string[] = [];
const tmp = (prefix = 'elysium-update-cli-') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const read = (file: string) => fs.readFileSync(file, 'utf8');
const readJson = (file: string) => JSON.parse(read(file));
const sha = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');

const freePort = () =>
  new Promise<number>((resolve) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });

/** Attrappe eines laufenden Servers: antwortet auf /api/meta */
async function fakeServer(port: number) {
  const srv = http.createServer((req, res) => {
    res.writeHead(req.url === '/api/meta' ? 200 : 404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((resolve) => srv.listen(port, '127.0.0.1', resolve));
  cleanups.push(() => new Promise((r) => srv.close(r)));
}

/** Die echte CLI als eigener Prozess – wird in jedem Fall beendet */
function cli(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, ['--import', TSX, 'src/cli.ts', ...args], {
      cwd: path.join(REPO, 'server'),
      env: { ...process.env, ELYSIUM_SKIP_ENV_FILE: '1', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    cleanups.push(() => child.exitCode === null && child.kill('SIGKILL'));
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

describe('CLI-Befehle (eigener Prozess)', () => {
  async function env() {
    const data = tmp();
    const feed = path.join(data, 'feed.json');
    write(feed, '[]');
    return { ELYSIUM_DATA_DIR: data, ELYSIUM_UPDATE_FEED: feed, PORT: String(await freePort()), HOST: '127.0.0.1', NODE_ENV: 'test' };
  }

  it('update --check ohne neuere Version: „aktuell“, Exit 0', async () => {
    const res = await cli(['update', '--check'], await env());
    expect(res.out).toContain('aktuell');
    expect(res.code).toBe(0);
  }, 40_000);

  it('Server läuft (antwortet auf /api/meta): update und update --rollback lehnen ab, Exit 1', async () => {
    const e = await env();
    await fakeServer(Number(e.PORT));
    const update = await cli(['update'], e);
    expect(update.out).toContain(RUNNING);
    expect(update.code).toBe(1);
    const rollback = await cli(['update', '--rollback'], e);
    expect(rollback.out).toContain(RUNNING);
    expect(rollback.code).toBe(1);
  }, 60_000);

  it('Hilfe nennt die neuen Befehle', async () => {
    const res = await cli(['help'], await env());
    expect(res.out).toContain('update --check');
    expect(res.out).toContain('update --rollback');
    expect(res.out).toContain('update --yes');
  }, 40_000);
});

// ---------------------------------------------------------------------------------------------------------------
// Ablauf über das Modul

/** Release-Paket wie von scripts/build-release.mjs: Archiv mit einem Wurzelordner, Prüfsumme, Manifest */
function buildRelease(version: string, files: Record<string, string>) {
  const dir = tmp('elysium-update-cli-release-');
  const rootName = `elysium-cms-${version}`;
  for (const [rel, content] of Object.entries(files)) write(path.join(dir, rootName, rel), content);
  const tarball = `${rootName}.tar.gz`;
  execFileSync('tar', ['-czf', tarball, rootName], { cwd: dir, env: { ...process.env, COPYFILE_DISABLE: '1' } });
  write(path.join(dir, `${tarball}.sha256`), `${sha(fs.readFileSync(path.join(dir, tarball)))}  ${tarball}\n`);
  const manifest = { version, createdAt: '2026-12-01T10:00:00Z', files: Object.fromEntries(Object.entries(files).map(([rel, c]) => [rel, sha(c)])) };
  write(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}

function feedRelease(version: string, body: string) {
  const base = `https://github.com/Schneewittchelchen/elysium-cms/releases/download/v${version}`;
  const names = [`elysium-cms-${version}.tar.gz`, `elysium-cms-${version}.tar.gz.sha256`, 'manifest.json'];
  return {
    tag_name: `v${version}`,
    name: `Elysium CMS ${version}`,
    body,
    draft: false,
    prerelease: false,
    published_at: '2026-12-01T10:00:00Z',
    assets: names.map((name) => ({ name, browser_download_url: `${base}/${name}` })),
  };
}

const OLD = {
  'package.json': JSON.stringify({ name: 'elysium-cms', version: INSTALLED }),
  'server/src/index.ts': 'alter Start\n',
  'server/src/alt.ts': 'nur in der alten Version\n',
};
const NEW = {
  'package.json': JSON.stringify({ name: 'elysium-cms', version: NEXT, engines: { node: '>=22' } }),
  'server/src/index.ts': 'neuer Start\n',
  'server/src/neu.ts': 'nur in der neuen Version\n',
};

/**
 * Installation in einem Projektordner (Datenordner darin, eigene Extension, .env, Manifest der Installation) und
 * ein Release `NEXT`. `run()` ruft die CLI wie `npm run cli -- update …` auf, mit einem frischen Kontext je Aufruf.
 */
function setup(opts: { body?: string; runner?: Partial<UpdateRunnerOptions>; fetchReleases?: () => Promise<unknown[]> } = {}) {
  const project = tmp();
  for (const [rel, content] of Object.entries(OLD)) write(path.join(project, rel), content);
  // Eine Kerndatei wurde von Hand geändert (Manifest kennt einen anderen Inhalt)
  const manifestFiles = Object.fromEntries(Object.entries(OLD).map(([rel, c]) => [rel, sha(c)]));
  manifestFiles['server/src/alt.ts'] = sha('Original\n');
  write(path.join(project, '.elysium/manifest.json'), JSON.stringify({ version: INSTALLED, createdAt: '2026-01-01T00:00:00Z', files: manifestFiles }));
  write(path.join(project, 'extensions/own/README.md'), 'eigene Extension\n');
  write(path.join(project, '.env'), 'LOG_LEVEL=warn\n');
  const release = buildRelease(NEXT, NEW);
  const dataDir = path.join(project, 'data');
  // Ohne Wächter (wie bei der CLI üblich): Das darf das Update aus dem Terminal nicht aufhalten
  const config: AppConfig = loadConfig({
    projectDir: project,
    dataDir,
    dbFile: path.join(dataDir, 'elysium.sqlite'),
    uploadsDir: path.join(dataDir, 'uploads'),
    extensionsDir: path.join(project, 'extensions'),
    launcher: false,
    updateCheck: true,
    logLevel: 'silent',
  });
  const state = { installed: INSTALLED, configs: [] as AppConfig[] };
  const download = async (url: string, file: string) => {
    fs.copyFileSync(path.join(release, path.basename(new URL(url).pathname)), file);
  };
  const open: UpdateCliOptions['open'] = (cfg, runner) => {
    state.configs.push(cfg);
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    return createContext(openDatabase(cfg.dbFile), cfg, Fastify({ logger: { level: 'silent' } }).log, {
      installed: state.installed,
      fetchReleases: opts.fetchReleases ?? (async () => [feedRelease(NEXT, opts.body ?? `Neu in ${NEXT}`)]),
      updateRunner: { download, install: async () => {}, trial: async () => ({ ok: true, navigationOk: true, extensionErrors: [] }), freeBytes: () => 1e12, ...opts.runner, ...runner },
    });
  };
  const run = async (args: string[], extra: Partial<UpdateCliOptions> = {}) => {
    const lines: string[] = [];
    const code = await updateCommand(args, {
      config,
      env: { ...process.env, ELYSIUM_SKIP_ENV_FILE: '1' },
      say: (line) => lines.push(line),
      confirm: null,
      serverRunning: async () => false,
      open,
      ...extra,
    });
    return { code, out: lines.join('\n') };
  };
  /** Kontext für Nachprüfungen (wird nach dem Test geschlossen) */
  const inspect = (): AppContext => {
    const ctx = createContext(openDatabase(config.dbFile), config, Fastify({ logger: { level: 'silent' } }).log, { installed: state.installed });
    cleanups.push(() => ctx.db.open && ctx.db.close());
    return ctx;
  };
  const updates = path.join(dataDir, 'updates');
  return { project, dataDir, updates, config, state, run, inspect };
}

describe('update (Ablauf)', () => {
  it('Erfolg: Fortschritt als Zeilen, Dateien getauscht, eigene Daten unberührt, Ergebnis festgehalten', async () => {
    const s = setup();
    const res = await s.run([]);
    expect(res.out).toContain(`${NEXT}`);
    // Fortschritt je Schritt
    for (const line of ['herunter', 'vor', 'Probe', 'Sicherung', 'Tausche']) expect(res.out).toContain(line);
    // Geänderte Kerndatei wird genannt
    expect(res.out).toContain('server/src/alt.ts');
    expect(res.out.trim().split('\n').at(-1)).toBe(DONE);
    expect(res.code).toBe(0);
    // Die CLI übernimmt die Rolle des Wächters
    expect(s.state.configs[0]!.launcher).toBe(true);

    expect(read(path.join(s.project, 'server/src/index.ts'))).toBe(NEW['server/src/index.ts']);
    expect(read(path.join(s.project, 'server/src/neu.ts'))).toBe(NEW['server/src/neu.ts']);
    expect(fs.existsSync(path.join(s.project, 'server/src/alt.ts'))).toBe(false);
    expect(readJson(path.join(s.project, '.elysium/manifest.json')).version).toBe(NEXT);
    // Eigene Extension, .env und Daten bleiben
    expect(read(path.join(s.project, 'extensions/own/README.md'))).toBe('eigene Extension\n');
    expect(read(path.join(s.project, '.env'))).toBe('LOG_LEVEL=warn\n');
    expect(fs.existsSync(path.join(s.dataDir, 'elysium.sqlite'))).toBe(true);
    // Vorherige Version aufbewahrt, Übergabe erledigt, Nebenordner aufgeräumt
    expect(read(path.join(s.updates, 'previous/.version'))).toBe(INSTALLED);
    expect(read(path.join(s.updates, 'previous/server/src/alt.ts'))).toBe(OLD['server/src/alt.ts']);
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
    expect(fs.existsSync(path.join(s.updates, NEXT))).toBe(false);
    expect(readJson(path.join(s.updates, 'result.json'))).toMatchObject({ ok: true, version: NEXT });
    // Sicherung vor dem Update
    expect(s.inspect().backups.list().some((b) => b.kind === 'update')).toBe(true);
  }, 60_000);

  it('größere Änderungen: zeigt die Hinweise und verlangt --yes', async () => {
    const s = setup({ body: `Neu.\n\n### Breaking changes\n- Alle Vorlagen neu anlegen\n\n### Sonstiges\n- egal` });
    const res = await s.run([]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('Alle Vorlagen neu anlegen');
    expect(res.out).not.toContain('egal');
    expect(res.out).toContain('npm run cli -- update --yes');
    // Nichts angefasst: keine Sicherung, keine Übergabe, alte Dateien
    expect(s.inspect().backups.list()).toEqual([]);
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
    expect(read(path.join(s.project, 'server/src/index.ts'))).toBe(OLD['server/src/index.ts']);

    // Mit Bestätigung im Terminal (Rückfrage) bzw. --yes geht es
    const asked: string[] = [];
    const confirmed = await s.run([], { confirm: async (q) => (asked.push(q), false) });
    expect(confirmed.code).toBe(1);
    expect(asked).toHaveLength(1);
    const yes = await s.run(['--yes']);
    expect(yes.out).toContain(DONE);
    expect(yes.code).toBe(0);
  }, 60_000);

  it('Server läuft: lehnt ab, ohne etwas zu öffnen', async () => {
    const s = setup();
    const res = await s.run([], { serverRunning: async () => true });
    expect(res).toEqual({ code: 1, out: RUNNING });
    expect(s.state.configs).toHaveLength(0);
  });

  it('update --check: neuere Version wird genannt (Exit 0), sonst „aktuell“; ohne Netz Exit 1', async () => {
    const s = setup();
    const res = await s.run(['--check']);
    expect(res.out).toContain(NEXT);
    expect(res.out).toContain('npm run cli -- update');
    expect(res.code).toBe(0);
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);

    s.state.installed = NEXT;
    const current = await s.run(['--check']);
    expect(current.out).toContain('aktuell');
    expect(current.code).toBe(0);

    const offline = setup({ fetchReleases: async () => Promise.reject(new Error('kein Netz')) });
    const failed = await offline.run(['--check']);
    expect(failed.code).toBe(1);
    expect(failed.out).toContain('Internetverbindung');
  });

  it('Git-Checkout: kein Update, verständlicher Grund (Wächter fehlt zählt nicht)', async () => {
    const s = setup();
    fs.mkdirSync(path.join(s.project, '.git'));
    const res = await s.run([]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('git pull');
    expect(res.out).not.toMatch(/Wächter|npm start/);
    expect(read(path.join(s.project, 'server/src/index.ts'))).toBe(OLD['server/src/index.ts']);
  });

  it('Download beschädigt: Meldung des Update-Ablaufs, nichts verändert', async () => {
    const s = setup({
      runner: {
        download: async (_url, file) => {
          fs.writeFileSync(file, file.endsWith('.sha256') ? `${'0'.repeat(64)}  x\n` : 'kaputt');
        },
      },
    });
    const res = await s.run([]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('unvollständig oder beschädigt');
    expect(res.out).not.toMatch(/at .+:\d+:\d+/); // kein Stacktrace
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
    expect(read(path.join(s.project, 'server/src/index.ts'))).toBe(OLD['server/src/index.ts']);
  });

  it('Tauschen scheitert: vorherige Version bleibt, Ergebnis „nicht geklappt“, aufgeräumt', async () => {
    const s = setup();
    // Ein Ordner steht dort, wo die neue Version eine Datei hinlegen will
    write(path.join(s.project, 'server/src/neu.ts/eigenes.txt'), 'meins\n');
    const res = await s.run([]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('ließen sich nicht einsetzen');
    expect(res.out).not.toContain(DONE);
    expect(read(path.join(s.project, 'server/src/index.ts'))).toBe(OLD['server/src/index.ts']);
    expect(read(path.join(s.project, 'server/src/alt.ts'))).toBe(OLD['server/src/alt.ts']);
    expect(read(path.join(s.project, 'server/src/neu.ts/eigenes.txt'))).toBe('meins\n');
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
    expect(fs.existsSync(path.join(s.updates, NEXT))).toBe(false);
    expect(readJson(path.join(s.updates, 'result.json'))).toMatchObject({ ok: false, version: NEXT });
  });

  it('liegt noch eine Übergabe: verweist auf npm start statt „läuft schon“', async () => {
    const s = setup();
    write(path.join(s.updates, 'handover.json'), JSON.stringify({ mode: 'update', version: NEXT, staged: '/x', files: [] }));
    const res = await s.run([]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('npm start');
  });
});

describe('update --rollback', () => {
  it('ohne aufbewahrte Version: verständliche Meldung, Exit 1', async () => {
    const s = setup();
    const res = await s.run(['--rollback']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('keine vorherige Version');
  });

  it('nach einem Update: alte Dateien zurück, aufbewahrte Version weg, Ergebnis festgehalten', async () => {
    const s = setup();
    expect((await s.run([])).code).toBe(0);
    s.state.installed = NEXT;
    const res = await s.run(['--rollback']);
    expect(res.out).toContain(INSTALLED);
    expect(res.out.trim().split('\n').at(-1)).toBe(DONE);
    expect(res.code).toBe(0);
    expect(read(path.join(s.project, 'server/src/index.ts'))).toBe(OLD['server/src/index.ts']);
    expect(read(path.join(s.project, 'server/src/alt.ts'))).toBe(OLD['server/src/alt.ts']);
    expect(fs.existsSync(path.join(s.project, 'server/src/neu.ts'))).toBe(false);
    expect(read(path.join(s.project, 'extensions/own/README.md'))).toBe('eigene Extension\n');
    expect(fs.existsSync(path.join(s.updates, 'previous'))).toBe(false);
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
    expect(readJson(path.join(s.updates, 'result.json'))).toMatchObject({ ok: true, version: INSTALLED });
  }, 60_000);

  it('Datenbank umgebaut: nennt die Sicherung, verlangt --yes und spielt sie dann zurück', async () => {
    const s = setup();
    expect((await s.run([])).code).toBe(0);
    s.state.installed = NEXT;
    // Als hätte die neue Version beim Start die Datenbank umgebaut
    const lastRun = path.join(s.updates, 'last-run.json');
    write(lastRun, JSON.stringify({ ...readJson(lastRun), schema: 0 }));
    const backup = readJson(lastRun).backup as string;
    const ctx = s.inspect();
    ctx.settings.set('nach-dem-update', true);
    ctx.db.close();

    const refused = await s.run(['--rollback']);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain(backup);
    expect(refused.out).toContain('npm run cli -- update --rollback --yes');
    expect(read(path.join(s.project, 'server/src/index.ts'))).toBe(NEW['server/src/index.ts']);
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);

    const res = await s.run(['--rollback', '--yes']);
    expect(res.out).toContain(backup);
    expect(res.code).toBe(0);
    expect(read(path.join(s.project, 'server/src/index.ts'))).toBe(OLD['server/src/index.ts']);
    // Inhalte auf dem Stand der Sicherung
    expect(s.inspect().settings.get('nach-dem-update', null)).toBe(null);
    expect(readJson(path.join(s.updates, 'result.json'))).toMatchObject({ ok: true, version: INSTALLED });
  }, 60_000);
});
