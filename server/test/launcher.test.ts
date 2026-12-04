import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { type Handover, restorePrevious, run, serverUrl, swap, waitHealthy } from '../launcher.mjs';

/** Wächter: tauscht Dateien, prüft die Gesundheit, stellt bei Fehlern zurück. */
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TSX = pathToFileURL(path.join(REPO, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;

const temps: string[] = [];
const tmp = (prefix = 'elysium-launcher-') => {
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

/** Alle Dateien unter `dir` (ohne `skip`-Ordner) mit Prüfsumme – zum Vergleich ganzer Bäume */
function hashTree(dir: string, skip: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (skip.includes(child)) continue;
      if (entry.isDirectory()) walk(child);
      else out[child] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, child))).digest('hex');
    }
  };
  walk('');
  return out;
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });

async function waitFor<T>(fn: () => T | Promise<T>, timeoutMs = 15_000): Promise<T> {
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

const getJson = (url: string) =>
  new Promise<{ status: number; body: any }>((resolve, reject) => {
    http
      .get(url, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, body: data ? JSON.parse(data) : null });
          } catch {
            resolve({ status: res.statusCode ?? 0, body: data });
          }
        });
      })
      .on('error', reject);
  });

/** Ein Projektordner wie nach der Installation von 0.5.0, mit eigenen Dateien neben den Programmdateien */
function oldProject() {
  const root = tmp();
  const programFiles: Record<string, string> = {
    'package.json': '{ "name": "elysium-cms", "version": "0.5.0" }',
    'server/package.json': '{ "name": "@elysium/server", "type": "module" }',
    'server/src/index.ts': '// alt\n',
    'server/src/old-only.ts': 'export const alt = 1;\n',
    'admin/dist/index.html': '<p>alt</p>',
    'extensions/bundled/index.ts': '// mitgeliefert, alt\n',
  };
  for (const [rel, content] of Object.entries(programFiles)) write(path.join(root, rel), content);
  write(path.join(root, 'node_modules/pkg/index.js'), 'module.exports = "alt";');
  write(path.join(root, 'server/node_modules/nur-alt/index.js'), 'module.exports = 1;');
  // Gehört nicht zum Programm: muss in beide Richtungen liegen bleiben
  write(path.join(root, 'ecosystem.config.js'), 'module.exports = { apps: [] };');
  write(path.join(root, '.env'), 'LOG_LEVEL=warn\n');
  write(path.join(root, 'extensions/own/index.ts'), '// eigene Extension\n');
  write(path.join(root, 'data/elysium.sqlite'), 'datenbank');
  return { root, files: Object.keys(programFiles) };
}

/** Vorbereitete neue Version im Nebenordner (wie nach `npm ci`), inklusive Kopien von .env und eigener Extension */
function stagedProject(root: string) {
  const staged = path.join(root, 'data/updates/0.6.0/elysium-cms-0.6.0');
  write(path.join(staged, 'package.json'), '{ "name": "elysium-cms", "version": "0.6.0" }');
  write(path.join(staged, 'server/package.json'), '{ "name": "@elysium/server", "type": "module" }');
  write(path.join(staged, 'server/src/index.ts'), '// neu\n');
  write(path.join(staged, 'server/src/new-only.ts'), 'export const neu = 1;\n');
  write(path.join(staged, 'admin/dist/index.html'), '<p>neu</p>');
  write(path.join(staged, 'extensions/bundled/index.ts'), '// mitgeliefert, neu\n');
  write(path.join(staged, 'extensions/own/index.ts'), '// eigene Extension\n');
  write(path.join(staged, '.env'), 'LOG_LEVEL=warn\n');
  write(path.join(staged, 'node_modules/pkg/index.js'), 'module.exports = "neu";');
  write(path.join(staged, 'node_modules/neues-paket/index.js'), 'module.exports = 2;');
  return staged;
}

describe('Wächter: Dateien tauschen', () => {
  it('swap + restorePrevious ergeben exakt den Ausgangsbaum; fremde Dateien bleiben liegen', () => {
    const { root, files } = oldProject();
    const staged = stagedProject(root);
    const before = hashTree(root, ['data']);
    const handover: Handover = { mode: 'update', version: '0.6.0', staged, backup: 'b1', files, previousVersion: '0.5.0' };

    swap(root, handover, {});

    expect(read(path.join(root, 'server/src/index.ts'))).toBe('// neu\n');
    expect(fs.existsSync(path.join(root, 'server/src/old-only.ts'))).toBe(false);
    expect(read(path.join(root, 'server/src/new-only.ts'))).toBe('export const neu = 1;\n');
    expect(read(path.join(root, 'admin/dist/index.html'))).toBe('<p>neu</p>');
    expect(read(path.join(root, 'extensions/bundled/index.ts'))).toBe('// mitgeliefert, neu\n');
    // node_modules als Ganzes ersetzt: nichts Altes bleibt darin, alte Workspace-Module sind weg
    expect(read(path.join(root, 'node_modules/pkg/index.js'))).toBe('module.exports = "neu";');
    expect(fs.existsSync(path.join(root, 'node_modules/neues-paket/index.js'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'server/node_modules'))).toBe(false);
    // Nicht angefasst
    expect(read(path.join(root, 'ecosystem.config.js'))).toBe('module.exports = { apps: [] };');
    expect(read(path.join(root, '.env'))).toBe('LOG_LEVEL=warn\n');
    expect(read(path.join(root, 'extensions/own/index.ts'))).toBe('// eigene Extension\n');
    expect(read(path.join(root, 'data/elysium.sqlite'))).toBe('datenbank');
    // Alte Version aufbewahrt
    const previous = path.join(root, 'data/updates/previous');
    expect(read(path.join(previous, '.version')).trim()).toBe('0.5.0');
    expect(read(path.join(previous, 'server/src/index.ts'))).toBe('// alt\n');
    expect(read(path.join(previous, 'node_modules/pkg/index.js'))).toBe('module.exports = "alt";');
    expect(fs.existsSync(path.join(previous, 'ecosystem.config.js'))).toBe(false);
    expect(fs.existsSync(path.join(previous, 'extensions/own'))).toBe(false);

    restorePrevious(root, {});

    expect(hashTree(root, ['data'])).toEqual(before);
    expect(fs.existsSync(previous)).toBe(false);
  });

  // Rechte lassen sich unter Windows und als root nicht so entziehen
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('abgebrochener Tausch lässt sich vollständig zurückdrehen', () => {
    const { root, files } = oldProject();
    const staged = stagedProject(root);
    const before = hashTree(root, ['data']);
    // server/src im Nebenordner lässt sich nicht leeren → Tausch bricht mittendrin ab (admin/ ist schon eingesetzt)
    fs.chmodSync(path.join(staged, 'server/src'), 0o555);
    cleanups.push(() => fs.chmodSync(path.join(staged, 'server/src'), 0o755));
    expect(() => swap(root, { mode: 'update', version: '0.6.0', staged, files, previousVersion: '0.5.0' }, {})).toThrow();
    expect(read(path.join(root, 'admin/dist/index.html'))).toBe('<p>neu</p>');
    expect(fs.existsSync(path.join(root, 'server/src/index.ts'))).toBe(false);

    restorePrevious(root, {});
    expect(hashTree(root, ['data'])).toEqual(before);
  });

  it('Planungsfehler ändern nichts', () => {
    const { root, files } = oldProject();
    const before = hashTree(root, ['data']);
    expect(() => swap(root, { mode: 'update', version: '0.6.0', staged: path.join(root, 'gibt-es-nicht'), files, previousVersion: '0.5.0' }, {})).toThrow();
    expect(hashTree(root, ['data'])).toEqual(before);
  });

  it('swap leert previous/ vorher', () => {
    const { root, files } = oldProject();
    write(path.join(root, 'data/updates/previous/uralt.txt'), 'von früher');
    swap(root, { mode: 'update', version: '0.6.0', staged: stagedProject(root), files, previousVersion: '0.5.0' }, {});
    expect(fs.existsSync(path.join(root, 'data/updates/previous/uralt.txt'))).toBe(false);
  });

  it('nimmt PORT/HOST aus Umgebung bzw. .env wie der Server', () => {
    const root = tmp();
    expect(serverUrl(root, {})).toBe('http://127.0.0.1:4000');
    write(path.join(root, '.env'), 'PORT=4711\nHOST=0.0.0.0\n');
    expect(serverUrl(root, {})).toBe('http://127.0.0.1:4711');
    expect(serverUrl(root, { PORT: '4800' })).toBe('http://127.0.0.1:4800');
    expect(serverUrl(root, { ELYSIUM_SKIP_ENV_FILE: '1' })).toBe('http://127.0.0.1:4000');
    expect(serverUrl(root, { MEDIEND_SKIP_ENV_FILE: '1', HOST: 'localhost' })).toBe('http://localhost:4000');
  });
});

describe('Wächter: Gesundheit', () => {
  it('waitHealthy wartet, bis /api/meta 200 liefert', async () => {
    const started = Date.now();
    const srv = http.createServer((req, res) => {
      res.statusCode = req.url === '/api/meta' && Date.now() - started >= 300 ? 200 : 503;
      res.end('{}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise((r) => srv.close(r)));
    const { port } = srv.address() as net.AddressInfo;
    expect(await waitHealthy(`http://127.0.0.1:${port}`, 5_000)).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
  });

  it('waitHealthy gibt nach dem Zeitlimit auf, wenn nie jemand antwortet', async () => {
    const port = await freePort();
    const started = Date.now();
    expect(await waitHealthy(`http://127.0.0.1:${port}`, 500)).toBe(false);
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(450);
    expect(took).toBeLessThan(3_000);
  });
});

/** Attrappe des Servers: liefert /api/meta mit seiner Version, /restart beendet mit 75, /exit3 mit 3 */
const fakeServer = (version: string) => `import fs from 'node:fs';
import http from 'node:http';
const version: string = ${JSON.stringify(version)};
fs.mkdirSync('../data', { recursive: true });
fs.appendFileSync('../data/starts.log', version + ' ' + process.env.ELYSIUM_LAUNCHER + ' ' + process.env.NODE_ENV + '\\n');
const server = http.createServer((req, res) => {
  if (req.url === '/api/meta') return res.end(JSON.stringify({ version }));
  if (req.url === '/restart' || req.url === '/exit3') {
    res.end('ok');
    server.close();
    setTimeout(() => process.exit(req.url === '/restart' ? 75 : 3), 20);
    return;
  }
  res.statusCode = 404;
  res.end();
});
server.listen(Number(process.env.PORT), '127.0.0.1');
process.on('SIGTERM', () => process.exit(0));
`;

/** `beforeStart`: Zustand herstellen, den der Wächter beim Start vorfindet */
async function launcherProject(newVersionBroken: boolean, beforeStart?: (ctx: { root: string; env: NodeJS.ProcessEnv; handover: Handover }) => void) {
  const { root, files } = oldProject();
  write(path.join(root, 'server/src/index.ts'), fakeServer('0.5.0'));
  const staged = stagedProject(root);
  write(path.join(staged, 'server/src/index.ts'), newVersionBroken ? "throw new Error('kaputt');\n" : fakeServer('0.6.0'));
  // Attrappe für `npm run cli -- restore <name>`: merkt sich Aufruf und Version, die sie ausführt
  const tools = tmp('elysium-launcher-tools-');
  const restoreScript = path.join(tools, 'restore.mjs');
  write(
    restoreScript,
    `import fs from 'node:fs';
fs.writeFileSync('../data/restore.json', JSON.stringify({ args: process.argv.slice(2), index: fs.readFileSync('src/index.ts', 'utf8') }));
`,
  );
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(port), HOST: '127.0.0.1', ELYSIUM_SKIP_ENV_FILE: '1' };
  delete env.ELYSIUM_DATA_DIR;
  delete env.MEDIEND_DATA_DIR;
  const handover: Handover = { mode: 'update', version: '0.6.0', staged, backup: 'vor-update-0.6.0', files, previousVersion: '0.5.0' };
  beforeStart?.({ root, env, handover });
  const ac = new AbortController();
  const done = run({
    root,
    command: [process.execPath, ['--import', TSX, 'src/index.ts']],
    restoreCommand: [process.execPath, [restoreScript]],
    env,
    healthTimeoutMs: 15_000,
    signal: ac.signal,
    stdio: 'ignore',
    log: (l: string) => process.env.LAUNCHER_DEBUG && console.log(l),
  });
  cleanups.push(async () => {
    ac.abort();
    await done;
  });
  return { root, url, done, ac, handover, updates: path.join(root, 'data/updates') };
}

describe('Wächter: Ende zu Ende', () => {
  it('neue Version startet nicht → Rückfall: alte läuft wieder, Datenbank mit alter Version zurück, result.ok === false', async () => {
    const { root, url, handover, updates } = await launcherProject(true);
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    const originalIndex = read(path.join(root, 'server/src/index.ts'));

    write(path.join(updates, 'handover.json'), JSON.stringify(handover));
    await getJson(`${url}/restart`);

    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: false, version: '0.6.0' });
    expect(typeof result.message).toBe('string');
    expect(result.message.length).toBeGreaterThan(0);
    expect(typeof result.at).toBe('string');

    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(read(path.join(root, 'server/src/index.ts'))).toBe(originalIndex);
    expect(fs.existsSync(path.join(root, 'server/src/new-only.ts'))).toBe(false);
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    // Datenbank wurde mit der ALTEN Version zurückgespielt
    const restore = JSON.parse(read(path.join(root, 'data/restore.json')));
    expect(restore.args).toEqual(['vor-update-0.6.0', '--yes']);
    expect(restore.index).toBe(originalIndex);
    // Kind lief mit den Wächter-Variablen
    expect(read(path.join(root, 'data/starts.log'))).toContain('0.5.0 1 production');
  });

  it('neue Version startet → result.ok === true, alte Version in previous/', async () => {
    const { root, url, handover, updates } = await launcherProject(false);
    await waitFor(() => getJson(`${url}/api/meta`));
    write(path.join(updates, 'handover.json'), JSON.stringify(handover));
    await getJson(`${url}/restart`);

    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: true, version: '0.6.0' });
    expect((await getJson(`${url}/api/meta`)).body.version).toBe('0.6.0');
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    expect(read(path.join(updates, 'previous/.version')).trim()).toBe('0.5.0');
    expect(fs.existsSync(path.join(root, 'data/restore.json'))).toBe(false);
  });

  it('Code 75 ohne Übergabe → einfach neu starten; anderer Code → Wächter endet mit demselben Code', async () => {
    const { root, url, done } = await launcherProject(false);
    await waitFor(() => getJson(`${url}/api/meta`));
    await getJson(`${url}/restart`);
    await waitFor(() => read(path.join(root, 'data/starts.log')).trim().split('\n').length === 2);
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');

    await getJson(`${url}/exit3`);
    expect(await done).toBe(3);
  });

  it('Rückkehr von Hand (mode: rollback): alte Dateien zurück, Datenbank zurück, previous/ ist danach weg', async () => {
    const { root, url, handover, updates } = await launcherProject(false);
    await waitFor(() => getJson(`${url}/api/meta`));
    const originalIndex = read(path.join(root, 'server/src/index.ts'));
    write(path.join(updates, 'handover.json'), JSON.stringify(handover));
    await getJson(`${url}/restart`);
    await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))).ok === true);
    fs.rmSync(path.join(updates, 'result.json'));

    const back: Handover = { mode: 'rollback', version: '0.5.0', staged: '', backup: 'vor-update-0.6.0', files: [], previousVersion: '0.6.0' };
    write(path.join(updates, 'handover.json'), JSON.stringify(back));
    await getJson(`${url}/restart`);

    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: true, version: '0.5.0' });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(read(path.join(root, 'server/src/index.ts'))).toBe(originalIndex);
    expect(fs.existsSync(path.join(updates, 'previous'))).toBe(false);
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    expect(JSON.parse(read(path.join(root, 'data/restore.json'))).args).toEqual(['vor-update-0.6.0', '--yes']);
  });

  it('Wächter wurde nach dem Tauschen beendet → beim nächsten Start wird die neue Version geprüft', async () => {
    const { url, updates } = await launcherProject(false, ({ root, env, handover }) => {
      write(path.join(root, 'data/updates/handover.json'), JSON.stringify(handover));
      swap(root, handover, env);
    });
    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: true, version: '0.6.0' });
    expect((await getJson(`${url}/api/meta`)).body.version).toBe('0.6.0');
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
  });

  it('Übergabe ohne Tausch beim Start → verworfen, alte Version läuft, Ergebnis meldet den Abbruch', async () => {
    const { root, url, updates } = await launcherProject(false, ({ root, handover }) => {
      write(path.join(root, 'data/updates/handover.json'), JSON.stringify(handover));
    });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(JSON.parse(read(path.join(updates, 'result.json')))).toMatchObject({ ok: false, version: '0.6.0' });
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'server/src/new-only.ts'))).toBe(false);
  });

  it('Wächter wurde mitten im Tauschen beendet → beim nächsten Start zurück zur alten Version, ohne Datenbank-Rückspielen', async () => {
    const { root, url, updates } = await launcherProject(false, ({ root, env, handover }) => {
      write(path.join(root, 'data/updates/handover.json'), JSON.stringify(handover));
      swap(root, handover, env);
      const recordFile = path.join(root, 'data/updates/previous/.swap.json');
      fs.writeFileSync(recordFile, JSON.stringify({ ...JSON.parse(read(recordFile)), state: 'swapping' }));
    });
    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: false, version: '0.6.0' });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(fs.existsSync(path.join(root, 'data/restore.json'))).toBe(false);
    expect(fs.existsSync(path.join(updates, 'previous'))).toBe(false);
  });
});
