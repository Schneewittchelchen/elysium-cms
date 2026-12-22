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
import { run as runLauncher, type Handover } from '../launcher.mjs';

/**
 * CLI: `update`, `update --check`, `update --rollback`. Die echten Befehle laufen als eigener Prozess (Server-Erkennung,
 * „aktuell“); der Ablauf direkt über das Modul – mit einem im Test gebauten Release-Paket. Die CLI bereitet nur vor
 * (Übergabe in `data/updates/handover.json`); einsetzen, prüfen und notfalls zurückstellen tut der Wächter (`npm start`).
 */
/** Sicherung, die der Wächter unmittelbar vor dem Einsetzen anlegt (Attrappe) */
const FRESH = 'elysium-20990101-120000';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TSX = pathToFileURL(path.join(REPO, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const RUNNING = 'Elysium CMS läuft gerade. Starte das Update im Backend unter Einstellungen → Update, oder beende den Server und versuche es dann erneut.';
const READY = (v: string) =>
  `Bereit: Version ${v} ist vorbereitet und geprüft. Starte Elysium CMS jetzt mit npm start – dabei wird die neue Version eingesetzt und geprüft; klappt das nicht, kommt automatisch die bisherige zurück.`;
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
/** Wegwerf-Schlüsselpaar (Ed25519) nur für diese Tests */
const TEST_KEY = (() => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { pub: publicKey.export({ type: 'spki', format: 'pem' }).toString(), priv: privateKey };
})();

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

/** Release-Paket wie von scripts/build-release.mjs: Archiv mit einem Wurzelordner, Prüfsumme, Manifest – signiert mit dem Testschlüssel */
function buildRelease(version: string, files: Record<string, string>) {
  const dir = tmp('elysium-update-cli-release-');
  const rootName = `elysium-cms-${version}`;
  for (const [rel, content] of Object.entries(files)) write(path.join(dir, rootName, rel), content);
  const tarball = `${rootName}.tar.gz`;
  execFileSync('tar', ['-czf', tarball, rootName], { cwd: dir, env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const archiveHash = sha(fs.readFileSync(path.join(dir, tarball)));
  write(path.join(dir, `${tarball}.sha256`), `${archiveHash}  ${tarball}\n`);
  const manifest = {
    version,
    createdAt: '2026-12-01T10:00:00Z',
    archive: { name: tarball, sha256: archiveHash },
    files: Object.fromEntries(Object.entries(files).map(([rel, c]) => [rel, sha(c)])),
  };
  write(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  write(path.join(dir, 'manifest.json.sig'), `${crypto.sign(null, fs.readFileSync(path.join(dir, 'manifest.json')), TEST_KEY.priv).toString('base64')}\n`);
  return dir;
}

function feedRelease(version: string, body: string) {
  const base = `https://github.com/Schneewittchelchen/elysium-cms/releases/download/v${version}`;
  const names = [`elysium-cms-${version}.tar.gz`, `elysium-cms-${version}.tar.gz.sha256`, 'manifest.json', 'manifest.json.sig'];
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

/** Attrappe des Servers für den echten Wächter: antwortet unter /api/meta mit seiner Version */
const serverScript = (version: string) => `import http from 'node:http';
const version = ${JSON.stringify(version)};
http.createServer((req, res) => {
  if (req.url === '/api/meta') return res.end(JSON.stringify({ version }));
  res.statusCode = 404;
  res.end();
}).listen(Number(process.env.PORT), '127.0.0.1');
process.on('SIGTERM', () => process.exit(0));
`;

const OLD = {
  'package.json': JSON.stringify({ name: 'elysium-cms', version: INSTALLED }),
  'server/package.json': JSON.stringify({ name: '@elysium/server', type: 'module' }),
  'server/src/index.ts': serverScript(INSTALLED),
  'server/src/alt.ts': 'nur in der alten Version\n',
};
const NEW = {
  'package.json': JSON.stringify({ name: 'elysium-cms', version: NEXT, engines: { node: '>=22' } }),
  'server/package.json': JSON.stringify({ name: '@elysium/server', type: 'module' }),
  'server/src/index.ts': serverScript(NEXT),
  'server/src/neu.ts': 'nur in der neuen Version\n',
};
/** Neue Version, die beim Start sofort abbricht (der Probelauf ist im Test eine Attrappe und merkt das nicht) */
const BROKEN_INDEX = "throw new Error('kaputt');\n";

async function waitFor<T>(fn: () => T | Promise<T>, timeoutMs = 20_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      // noch nicht so weit
    }
    if (Date.now() > end) throw new Error('Zeitlimit beim Warten');
    await new Promise((r) => setTimeout(r, 100));
  }
}
const metaVersion = async (url: string) => ((await (await fetch(`${url}/api/meta`)).json()) as { version: string }).version;

/**
 * Installation in einem Projektordner (Datenordner darin, eigene Extension, .env, Manifest der Installation) und
 * ein Release `NEXT`. `run()` ruft die CLI wie `npm run cli -- update …` auf, mit einem frischen Kontext je Aufruf.
 */
function setup(opts: { body?: string; brokenNext?: boolean; runner?: Partial<UpdateRunnerOptions>; fetchReleases?: () => Promise<unknown[]> } = {}) {
  const project = tmp();
  for (const [rel, content] of Object.entries(OLD)) write(path.join(project, rel), content);
  // Eine Kerndatei wurde von Hand geändert (Manifest kennt einen anderen Inhalt)
  const manifestFiles = Object.fromEntries(Object.entries(OLD).map(([rel, c]) => [rel, sha(c)]));
  manifestFiles['server/src/alt.ts'] = sha('Original\n');
  write(path.join(project, '.elysium/manifest.json'), JSON.stringify({ version: INSTALLED, createdAt: '2026-01-01T00:00:00Z', files: manifestFiles }));
  write(path.join(project, 'extensions/own/README.md'), 'eigene Extension\n');
  write(path.join(project, '.env'), 'LOG_LEVEL=warn\n');
  const release = buildRelease(NEXT, opts.brokenNext ? { ...NEW, 'server/src/index.ts': BROKEN_INDEX } : NEW);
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
      updateRunner: {
        download,
        install: async () => {},
        trial: async () => ({ ok: true, navigationOk: true, extensionErrors: [] }),
        freeBytes: () => 1e12,
        publicKey: TEST_KEY.pub,
        ...opts.runner,
        ...runner,
      },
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
  // Attrappe für `npm run cli -- restore <name> --yes`, die der Wächter beim Zurückstellen aufruft
  const restoreScript = path.join(tmp('elysium-update-cli-tools-'), 'restore.mjs');
  write(restoreScript, `import fs from 'node:fs';\nfs.writeFileSync('../data/restore.json', JSON.stringify({ args: process.argv.slice(2) }));\n`);
  const backupScript = path.join(path.dirname(restoreScript), 'backup.mjs');
  write(backupScript, `import fs from 'node:fs';\nfs.mkdirSync('../data/backups/${FRESH}', { recursive: true });\nfs.writeFileSync('../data/backups/${FRESH}/backup.json', '{}');\n`);
  /**
   * `npm start`: der echte Wächter (`run()` aus launcher.mjs) auf diesem Projekt – er findet beim Start die Übergabe
   * der CLI vor. Wartet auf `result.json` und gibt Ergebnis und Adresse zurück; `stop()` beendet Wächter und Server.
   */
  const npmStart = async () => {
    fs.rmSync(path.join(updates, 'result.json'), { force: true });
    const port = await freePort();
    const ac = new AbortController();
    const done = runLauncher({
      root: project,
      command: [process.execPath, ['--import', TSX, 'src/index.ts']],
      restoreCommand: [process.execPath, [restoreScript]],
      backupCommand: [process.execPath, [backupScript]],
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ELYSIUM_SKIP_ENV_FILE: '1', ELYSIUM_DATA_DIR: dataDir },
      healthTimeoutMs: 15_000,
      probationMs: 500,
      signal: ac.signal,
      stdio: 'ignore',
      log: () => {},
    });
    const stop = async () => {
      ac.abort();
      await done;
    };
    cleanups.push(stop);
    const result = await waitFor(() => readJson(path.join(updates, 'result.json')) as { ok: boolean; version: string; message?: string });
    return { url: `http://127.0.0.1:${port}`, result, stop };
  };
  /** Update per CLI vorbereiten und mit `npm start` einsetzen; danach ist der Wächter wieder beendet */
  const updateAndStart = async () => {
    expect((await run([])).code).toBe(0);
    const started = await npmStart();
    expect(started.result).toMatchObject({ ok: true, version: NEXT });
    await started.stop();
    state.installed = NEXT;
  };
  return { project, dataDir, updates, config, state, run, inspect, npmStart, updateAndStart, download };
}

describe('update (Ablauf)', () => {
  it('Erfolg: Fortschritt als Zeilen, Übergabe für den Wächter, im Projekt noch nichts getauscht', async () => {
    const s = setup();
    const res = await s.run([]);
    expect(res.out).toContain(`${NEXT}`);
    // Fortschritt je Schritt
    for (const line of ['herunter', 'vor', 'Probe', 'Sicherung']) expect(res.out).toContain(line);
    // Geänderte Kerndatei wird genannt – samt Ort und Dauer der Aufbewahrung (nur bis zum nächsten Update)
    expect(res.out).toContain('server/src/alt.ts');
    expect(res.out).not.toMatch(/bleiben aufbewahrt/);
    expect(res.out).toContain('Die bisherigen Fassungen liegen danach unter data/updates/previous/ – aber nur bis zum nächsten Update.');
    expect(res.out.trim().split('\n').at(-1)).toBe(READY(NEXT));
    expect(res.code).toBe(0);
    // Die CLI übernimmt die Rolle des Wächters beim Vorbereiten („kein Wächter“ hält sie nicht auf)
    expect(s.state.configs[0]!.launcher).toBe(true);

    // Übergabe wie beim Update aus dem Backend – getauscht wird erst beim Start durch den Wächter
    const handover = readJson(path.join(s.updates, 'handover.json')) as Handover;
    expect(handover).toMatchObject({ mode: 'update', version: NEXT, previousVersion: INSTALLED, prepared: true });
    expect(path.isAbsolute(handover.staged)).toBe(true);
    expect(handover.staged).toBe(path.join(s.updates, NEXT, `elysium-cms-${NEXT}`));
    expect(read(path.join(handover.staged, 'server/src/index.ts'))).toBe(NEW['server/src/index.ts']);
    expect(Array.isArray(handover.files)).toBe(true);
    expect([...handover.files].sort()).toEqual(Object.keys(OLD).sort());
    expect(typeof handover.backup).toBe('string');
    expect(s.inspect().backups.list().find((b) => b.name === handover.backup)).toMatchObject({ kind: 'update' });
    expect(readJson(path.join(s.updates, 'last-run.json'))).toMatchObject({ mode: 'update', version: NEXT, userId: null });

    // Im Projekt hat die CLI nichts getauscht, eigene Dateien und Daten sind unberührt
    for (const [rel, content] of Object.entries(OLD)) expect(read(path.join(s.project, rel))).toBe(content);
    expect(fs.existsSync(path.join(s.project, 'server/src/neu.ts'))).toBe(false);
    expect(read(path.join(s.project, 'extensions/own/README.md'))).toBe('eigene Extension\n');
    expect(read(path.join(s.project, '.env'))).toBe('LOG_LEVEL=warn\n');
    expect(fs.existsSync(path.join(s.updates, 'previous'))).toBe(false);
    expect(fs.existsSync(path.join(s.updates, 'result.json'))).toBe(false);
    expect(fs.existsSync(path.join(s.updates, 'trial'))).toBe(false);
  }, 60_000);

  it('liegt die Übergabe schon: sagt, dass nur noch npm start fehlt – für update und --rollback', async () => {
    const s = setup();
    expect((await s.run([])).code).toBe(0);
    const before = read(path.join(s.updates, 'handover.json'));
    for (const args of [[], ['--rollback']]) {
      const res = await s.run(args);
      expect(res.code).toBe(1);
      expect(res.out).toContain('vorbereitet');
      expect(res.out).toContain('npm start');
      expect(res.out).not.toContain('läuft schon');
    }
    expect(read(path.join(s.updates, 'handover.json'))).toBe(before);
  }, 60_000);

  it('größere Änderungen: zeigt die Hinweise und verlangt --yes', async () => {
    const s = setup({ body: `Neu.\n\n### Breaking changes\n- Alle Vorlagen neu anlegen\n\n### Sonstiges\n- egal` });
    const res = await s.run([]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('Alle Vorlagen neu anlegen');
    expect(res.out).not.toContain('egal');
    expect(res.out).toContain('npm run cli -- update --yes');
    // Nichts angefasst: keine Sicherung, keine Übergabe
    expect(s.inspect().backups.list()).toEqual([]);
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);

    // Mit Bestätigung im Terminal (Rückfrage) bzw. --yes geht es
    const asked: string[] = [];
    const confirmed = await s.run([], { confirm: async (q) => (asked.push(q), false) });
    expect(confirmed.code).toBe(1);
    expect(asked).toHaveLength(1);
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
    const yes = await s.run(['--yes']);
    expect(yes.out).toContain(READY(NEXT));
    expect(yes.code).toBe(0);
    expect(readJson(path.join(s.updates, 'handover.json'))).toMatchObject({ mode: 'update', version: NEXT });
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
    // Mit Manifest der Installation kein Hinweis darauf …
    expect(res.out).not.toContain('kennt ihre Programmdateien');
    // … ohne (z. B. vor dem Update-Assistenten installiert) ein ruhiger Hinweis
    fs.rmSync(path.join(s.project, '.elysium'), { recursive: true });
    const unknown = await s.run(['--check']);
    expect(unknown.code).toBe(0);
    expect(unknown.out).toContain('Hinweis: Diese Installation kennt ihre Programmdateien noch nicht genau – geänderte Dateien lassen sich beim ersten Update nicht erkennen.');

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
    fs.mkdirSync(path.join(s.project, 'packages', 'create-elysium-cms'), { recursive: true });
    fs.writeFileSync(path.join(s.project, 'packages', 'create-elysium-cms', 'package.json'), '{}');
    const res = await s.run([]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('git pull');
    expect(res.out).not.toMatch(/Wächter|npm start/);
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
  });

  it('Download beschädigt: Meldung des Update-Ablaufs, nichts vorbereitet, nichts liegen geblieben', async () => {
    // Manifest und Signatur kommen an, das Archiv nicht vollständig
    let real: ReturnType<typeof setup>['download'] | null = null;
    const s = setup({
      runner: {
        download: async (url, file) => {
          if (file.endsWith('.tar.gz') || file.endsWith('.sha256')) fs.writeFileSync(file, file.endsWith('.sha256') ? `${'0'.repeat(64)}  x\n` : 'kaputt');
          else await real!(url, file);
        },
      },
    });
    real = s.download;
    const res = await s.run([]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('unvollständig oder beschädigt');
    expect(res.out).not.toMatch(/at .+:\d+:\d+/); // kein Stacktrace
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
    expect(fs.existsSync(path.join(s.updates, NEXT))).toBe(false);
    expect(s.inspect().backups.list()).toEqual([]);
  });

  it('Signatur passt nicht: verständliche Meldung, nichts vorbereitet', async () => {
    const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const s = setup({ runner: { publicKey: other } });
    const res = await s.run([]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('nicht als echtes Update von Elysium CMS bestätigen');
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
    expect(fs.existsSync(path.join(s.updates, NEXT))).toBe(false);
  });

  it('Sicherung scheitert: keine halbe Übergabe, Nebenordner aufgeräumt', async () => {
    const s = setup();
    // Ein Ordner, wo die Sicherungen hin sollen, lässt sich nicht anlegen: eine Datei steht im Weg
    write(path.join(s.dataDir, 'backups'), 'keine Sicherungen hier\n');
    const res = await s.run([]);
    expect(res.code).toBe(1);
    expect(res.out).toContain('Vor dem Update ließ sich keine Sicherung anlegen.');
    expect(res.out).not.toContain('Bereit:');
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
    expect(fs.existsSync(path.join(s.updates, 'last-run.json'))).toBe(false);
    expect(fs.existsSync(path.join(s.updates, NEXT))).toBe(false);
    expect(fs.existsSync(path.join(s.updates, 'trial'))).toBe(false);
  });
});

describe('update --rollback', () => {
  it('ohne aufbewahrte Version: verständliche Meldung, Exit 1', async () => {
    const s = setup();
    const res = await s.run(['--rollback']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('keine vorherige Version');
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
  });

  it('nach einem Update: Übergabe zur Rückkehr, npm start holt die alte Version zurück', async () => {
    const s = setup();
    await s.updateAndStart();
    const res = await s.run(['--rollback']);
    expect(res.out).toContain(INSTALLED);
    expect(res.out).toContain('npm start');
    expect(res.code).toBe(0);
    expect(readJson(path.join(s.updates, 'handover.json'))).toEqual({ mode: 'rollback', version: INSTALLED, staged: '', files: [], previousVersion: NEXT });
    // Noch nichts zurückgeholt: Das macht der Wächter beim Start
    expect(read(path.join(s.project, 'server/src/index.ts'))).toBe(NEW['server/src/index.ts']);
    expect(fs.existsSync(path.join(s.updates, 'previous/.swap.json'))).toBe(true);

    const started = await s.npmStart();
    expect(started.result).toMatchObject({ ok: true, version: INSTALLED });
    expect(await metaVersion(started.url)).toBe(INSTALLED);
    for (const [rel, content] of Object.entries(OLD)) expect(read(path.join(s.project, rel))).toBe(content);
    expect(fs.existsSync(path.join(s.project, 'server/src/neu.ts'))).toBe(false);
    expect(fs.existsSync(path.join(s.updates, 'previous'))).toBe(false);
    expect(fs.existsSync(path.join(s.dataDir, 'restore.json'))).toBe(false);
  }, 90_000);

  it('Datenbank umgebaut: nennt die Sicherung, verlangt --yes, npm start spielt sie zurück', async () => {
    const s = setup();
    await s.updateAndStart();
    // Als hätte die neue Version beim Start die Datenbank umgebaut
    const lastRun = path.join(s.updates, 'last-run.json');
    write(lastRun, JSON.stringify({ ...readJson(lastRun), schema: 0 }));
    const backup = readJson(lastRun).backup as string;

    const refused = await s.run(['--rollback']);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain(backup);
    expect(refused.out).toContain('npm run cli -- update --rollback --yes');
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);

    const res = await s.run(['--rollback', '--yes']);
    expect(res.out).toContain(backup);
    expect(res.out).toContain('npm start');
    expect(res.code).toBe(0);
    expect(readJson(path.join(s.updates, 'handover.json'))).toMatchObject({ mode: 'rollback', version: INSTALLED, backup });

    const started = await s.npmStart();
    expect(started.result).toMatchObject({ ok: true, version: INSTALLED });
    expect(readJson(path.join(s.dataDir, 'restore.json')).args).toEqual([backup, '--yes']);
    expect(read(path.join(s.project, 'server/src/index.ts'))).toBe(OLD['server/src/index.ts']);
  }, 90_000);
});

describe('update, dann npm start (echter Wächter)', () => {
  it('die vorbereitete Version wird eingesetzt und läuft, result.ok === true', async () => {
    const s = setup();
    expect((await s.run([])).code).toBe(0);
    const started = await s.npmStart();
    expect(started.result).toMatchObject({ ok: true, version: NEXT });
    expect(await metaVersion(started.url)).toBe(NEXT);
    expect(read(path.join(s.project, 'server/src/index.ts'))).toBe(NEW['server/src/index.ts']);
    expect(read(path.join(s.project, 'server/src/neu.ts'))).toBe(NEW['server/src/neu.ts']);
    expect(fs.existsSync(path.join(s.project, 'server/src/alt.ts'))).toBe(false);
    expect(read(path.join(s.project, 'extensions/own/README.md'))).toBe('eigene Extension\n');
    expect(read(path.join(s.project, '.env'))).toBe('LOG_LEVEL=warn\n');
    expect(read(path.join(s.updates, 'previous/.version')).trim()).toBe(INSTALLED);
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
    expect(fs.existsSync(path.join(s.dataDir, 'restore.json'))).toBe(false);
  }, 90_000);

  it('vorbereitete Version startet nicht → automatisch zurück zur bisherigen samt Sicherung, result.ok === false', async () => {
    const s = setup({ brokenNext: true });
    expect((await s.run([])).code).toBe(0);
    // Der Wächter sichert vor dem Einsetzen noch einmal – zurück geht es auf diesen Stand
    const backup = FRESH;
    const started = await s.npmStart();
    expect(started.result).toMatchObject({ ok: false, version: NEXT });
    expect(await waitFor(() => metaVersion(started.url))).toBe(INSTALLED);
    for (const [rel, content] of Object.entries(OLD)) expect(read(path.join(s.project, rel))).toBe(content);
    expect(fs.existsSync(path.join(s.project, 'server/src/neu.ts'))).toBe(false);
    expect(readJson(path.join(s.dataDir, 'restore.json')).args).toEqual([backup, '--yes']);
    expect(fs.existsSync(path.join(s.updates, 'handover.json'))).toBe(false);
  }, 90_000);
});
