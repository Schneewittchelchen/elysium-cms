import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('eigene Extensions behalten ihr node_modules – auch wenn der Nebenordner eine Kopie mitbringt', () => {
    for (const copyWithModules of [false, true]) {
      const { root, files } = oldProject();
      write(path.join(root, 'extensions/own/package.json'), '{ "name": "own" }');
      write(path.join(root, 'extensions/own/node_modules/dep/index.js'), 'eigene Abhängigkeit');
      const staged = stagedProject(root);
      write(path.join(staged, 'extensions/own/package.json'), '{ "name": "own" }');
      if (copyWithModules) write(path.join(staged, 'extensions/own/node_modules/dep/index.js'), 'eigene Abhängigkeit');
      const before = hashTree(root, ['data']);

      swap(root, { mode: 'update', version: '0.6.0', staged, files, previousVersion: '0.5.0' }, {});
      expect(read(path.join(root, 'extensions/own/node_modules/dep/index.js'))).toBe('eigene Abhängigkeit');
      const record = JSON.parse(read(path.join(root, 'data/updates/previous/.swap.json')));
      expect([...record.moved, ...record.installed, ...record.modulesOld, ...record.modulesNew].filter((rel: string) => rel.startsWith('extensions/own'))).toEqual([]);

      restorePrevious(root, {});
      expect(hashTree(root, ['data'])).toEqual(before);
    }
  });

  it('eigene Extension mit dem Ordnernamen einer neu mitgelieferten → Tausch abgelehnt, nichts verändert', () => {
    for (const ownHasSameFile of [true, false]) {
      const { root, files } = oldProject();
      // Eigene Extension „seo“ (nicht in `files`) – die neue Version bringt eine eigene „seo“ mit
      if (ownHasSameFile) write(path.join(root, 'extensions/seo/index.ts'), 'EIGENE EXTENSION');
      write(path.join(root, 'extensions/seo/helper.ts'), 'eigene Hilfe');
      const staged = stagedProject(root);
      write(path.join(staged, 'extensions/seo/index.ts'), 'MITGELIEFERT');
      const before = hashTree(root, ['data']);
      let error: (Error & { extensions?: string[] }) | undefined;
      try {
        swap(root, { mode: 'update', version: '0.6.0', staged, files, previousVersion: '0.5.0' }, {});
      } catch (err) {
        error = err as Error & { extensions?: string[] };
      }
      expect(error?.extensions).toEqual(['seo']);
      expect(hashTree(root, ['data'])).toEqual(before);
      expect(fs.existsSync(path.join(root, 'data/updates/previous'))).toBe(false);
    }
  });

  it('feindliche Einträge in `files` verschieben nichts außerhalb der Programmdateien', () => {
    const { root, files } = oldProject();
    const outside = path.join(path.dirname(root), `${path.basename(root)}-draussen.txt`);
    write(outside, 'draußen');
    cleanups.push(() => fs.rmSync(outside, { force: true }));
    write(path.join(root, '.git/config'), '[core]');
    const symlinks = process.platform !== 'win32';
    if (symlinks) fs.symlinkSync(path.join(root, 'data'), path.join(root, 'verweis'));
    const hostile = [
      `../${path.basename(outside)}`,
      'data/elysium.sqlite',
      'Data/elysium.sqlite',
      'DATA',
      'data',
      '.env',
      '.ENV',
      './.env',
      'server/../data/elysium.sqlite',
      '.git/config',
      '.Git/config',
      outside,
      'extensions',
      'verweis/elysium.sqlite',
    ];
    swap(root, { mode: 'update', version: '0.6.0', staged: stagedProject(root), files: [...files, ...hostile], previousVersion: '0.5.0' }, {});

    expect(read(path.join(root, 'data/elysium.sqlite'))).toBe('datenbank');
    expect(read(outside)).toBe('draußen');
    expect(read(path.join(root, '.env'))).toBe('LOG_LEVEL=warn\n');
    expect(read(path.join(root, '.git/config'))).toBe('[core]');
    expect(read(path.join(root, 'extensions/own/index.ts'))).toBe('// eigene Extension\n');
    const kept = Object.keys(hashTree(path.join(root, 'data/updates/previous'))).filter((rel) => !rel.startsWith('node_modules/') && !rel.startsWith('server/node_modules/'));
    expect(kept.sort()).toEqual([...files, '.swap.json', '.version'].sort());
  });

  it('Nebenordner nicht in data/updates/<version>/ → kein Tausch, nichts verändert', () => {
    const cases: ((root: string) => string)[] = [
      // irgendwo außerhalb des Projekts, mit passendem Aufbau
      () => path.join(tmp('elysium-launcher-fremd-'), '0.6.0', 'elysium-cms-0.6.0'),
      // im Projekt, aber nicht unter data/updates/
      (root) => path.join(root, 'server', '0.6.0', 'elysium-cms-0.6.0'),
      // unter data/updates/, aber im Ordner einer anderen Version
      (root) => path.join(root, 'data/updates/0.7.0/elysium-cms-0.6.0'),
      // direkt in data/updates/ bzw. in previous/
      (root) => path.join(root, 'data/updates/elysium-cms-0.6.0'),
      (root) => path.join(root, 'data/updates/previous/elysium-cms-0.6.0'),
    ];
    if (process.platform !== 'win32') {
      // data/updates/0.6.0 ist eine Verknüpfung nach draußen
      cases.push((root) => {
        const outside = path.join(tmp('elysium-launcher-fremd-'), 'elysium-cms-0.6.0');
        fs.mkdirSync(path.join(root, 'data/updates'), { recursive: true });
        fs.symlinkSync(path.dirname(outside), path.join(root, 'data/updates/0.6.0'));
        return path.join(root, 'data/updates/0.6.0/elysium-cms-0.6.0');
      });
    }
    for (const where of cases) {
      const { root, files } = oldProject();
      const staged = where(root);
      write(path.join(staged, 'server/src/index.ts'), '// fremd\n');
      write(path.join(staged, 'server/src/new-only.ts'), 'export const fremd = 1;\n');
      const before = hashTree(root, ['data']);
      expect(() => swap(root, { mode: 'update', version: '0.6.0', staged, files, previousVersion: '0.5.0' }, {}), staged).toThrow();
      expect(hashTree(root, ['data'])).toEqual(before);
      expect(fs.existsSync(path.join(root, 'data/updates/previous/.swap.json'))).toBe(false);
    }
  });

  it.skipIf(process.platform === 'win32')('Verknüpfungen auf .git, .env oder den Projektordner selbst: nichts darunter wird verschoben oder angelegt', () => {
    const { root, files } = oldProject();
    write(path.join(root, '.git/config'), '[core]');
    fs.symlinkSync(path.join(root, '.git'), path.join(root, 'gitlink'));
    fs.symlinkSync(root, path.join(root, 'rootlink'));
    const staged = stagedProject(root);
    write(path.join(staged, 'gitlink/hooks/pre-commit'), '#!/bin/sh\necho eingeschleust\n');
    write(path.join(staged, 'rootlink/.git/hooks/post-checkout'), '#!/bin/sh\necho eingeschleust\n');
    write(path.join(staged, 'rootlink/.env'), 'GEHEIM=fremd\n');
    const hostile = ['gitlink/config', 'rootlink/.env', 'rootlink/.git/config', 'ROOTLINK/.ENV'];
    swap(root, { mode: 'update', version: '0.6.0', staged, files: [...files, ...hostile], previousVersion: '0.5.0' }, {});

    expect(read(path.join(root, '.git/config'))).toBe('[core]');
    expect(read(path.join(root, '.env'))).toBe('LOG_LEVEL=warn\n');
    expect(fs.existsSync(path.join(root, '.git/hooks'))).toBe(false);
    const record = JSON.parse(read(path.join(root, 'data/updates/previous/.swap.json')));
    expect([...record.moved, ...record.installed].filter((rel: string) => /^(gitlink|rootlink)\//i.test(rel))).toEqual([]);
  });

  it('ein Programm-Ordner, der den Datenordner enthält, wird nicht verschoben', () => {
    const { root, files } = oldProject();
    write(path.join(root, 'server/data/elysium.sqlite'), 'datenbank woanders');
    const env = { ELYSIUM_DATA_DIR: 'data' }; // relativ zu <root>/server → <root>/server/data
    // Der Nebenordner liegt immer im eingestellten Datenordner
    const staged = path.join(root, 'server/data/updates/0.6.0/elysium-cms-0.6.0');
    fs.mkdirSync(path.dirname(staged), { recursive: true });
    fs.renameSync(stagedProject(root), staged);
    swap(root, { mode: 'update', version: '0.6.0', staged, files: [...files, 'server', 'server/data/elysium.sqlite', 'SERVER/Data/elysium.sqlite'], previousVersion: '0.5.0' }, env);
    expect(read(path.join(root, 'server/data/elysium.sqlite'))).toBe('datenbank woanders');
    expect(fs.existsSync(path.join(root, 'server/data/updates/previous/server/src/index.ts'))).toBe(true);
  });

  it('Aufzeichnung und Versionsdatei werden auf die Platte geschrieben (fsync), bevor sie zählen', () => {
    const { root, files } = oldProject();
    const fsync = vi.spyOn(fs, 'fsyncSync');
    cleanups.push(() => fsync.mockRestore());
    swap(root, { mode: 'update', version: '0.6.0', staged: stagedProject(root), files, previousVersion: '0.5.0' }, {});
    // zwei Aufzeichnungen (swapping, swapped) und .version – je Datei und Ordner
    expect(fsync.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(fs.readdirSync(path.join(root, 'data/updates/previous')).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('swap leert previous/ vorher', () => {
    const { root, files } = oldProject();
    write(path.join(root, 'data/updates/previous/uralt.txt'), 'von früher');
    swap(root, { mode: 'update', version: '0.6.0', staged: stagedProject(root), files, previousVersion: '0.5.0' }, {});
    expect(fs.existsSync(path.join(root, 'data/updates/previous/uralt.txt'))).toBe(false);
  });

  it('lässt eine vorhandene .gitignore stehen und legt sie nur an, wenn sie fehlt', () => {
    // Eigene Regeln (z. B. „secrets/“) dürfen beim Update nicht verloren gehen – sonst landen solche Dateien beim nächsten Commit in Git
    const own = oldProject();
    write(path.join(own.root, '.gitignore'), 'node_modules\nsecrets/\n');
    const staged = stagedProject(own.root);
    write(path.join(staged, '.gitignore'), 'node_modules\ndata/\n');
    swap(own.root, { mode: 'update', version: '0.6.0', staged, files: [...own.files, '.gitignore'], previousVersion: '0.5.0' }, {});
    expect(read(path.join(own.root, '.gitignore'))).toBe('node_modules\nsecrets/\n');

    const none = oldProject();
    const staged2 = stagedProject(none.root);
    write(path.join(staged2, '.gitignore'), 'node_modules\ndata/\n');
    swap(none.root, { mode: 'update', version: '0.6.0', staged: staged2, files: none.files, previousVersion: '0.5.0' }, {});
    expect(read(path.join(none.root, '.gitignore'))).toBe('node_modules\ndata/\n');
  });

  it('Rückkehr: eine vom Update angelegte .gitignore bleibt, wenn sie seitdem geändert wurde – unverändert verschwindet sie', () => {
    for (const edited of [true, false]) {
      const { root, files } = oldProject();
      const staged = stagedProject(root);
      write(path.join(staged, '.gitignore'), 'node_modules\ndata/\n');
      const before = hashTree(root, ['data']);
      swap(root, { mode: 'update', version: '0.6.0', staged, files, previousVersion: '0.5.0' }, {});
      expect(read(path.join(root, '.gitignore'))).toBe('node_modules\ndata/\n');
      if (edited) write(path.join(root, '.gitignore'), 'node_modules\ndata/\nsecrets/\n');

      restorePrevious(root, {});
      if (edited) expect(read(path.join(root, '.gitignore'))).toBe('node_modules\ndata/\nsecrets/\n');
      else expect(hashTree(root, ['data'])).toEqual(before);
    }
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

  it('waitHealthy mit Version: zählt nur eine Antwort, die genau diese Version nennt', async () => {
    const srv = http.createServer((req, res) => res.end(req.url === '/api/meta' ? JSON.stringify({ version: '0.5.0' }) : ''));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise((r) => srv.close(r)));
    const url = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
    expect(await waitHealthy(url, 2_000, { version: '0.5.0' })).toBe(true);
    // Ein übrig gebliebener alter Server bestätigt die neue Version nicht
    expect(await waitHealthy(url, 600, { version: '0.6.0' })).toBe(false);
    expect(await waitHealthy(url, 2_000)).toBe(true);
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

/**
 * Attrappe des Servers: liefert /api/meta mit seiner Version (oder `reports`), /restart beendet mit 75, /exit3 mit 3;
 * mit `crashAfterMs` beendet sie sich so lange nach dem Start mit Code 1 (antwortet also erst und stürzt dann ab).
 */
const fakeServer = (version: string, { reports = version, crashAfterMs }: { reports?: string; crashAfterMs?: number } = {}) => `import fs from 'node:fs';
import http from 'node:http';
const version: string = ${JSON.stringify(version)};
fs.mkdirSync('../data', { recursive: true });
fs.appendFileSync('../data/starts.log', version + ' ' + process.env.ELYSIUM_LAUNCHER + ' ' + process.env.NODE_ENV + ' ' + process.env.ELYSIUM_LAUNCHER_VERSION + '\\n');
const server = http.createServer((req, res) => {
  if (req.url === '/api/meta') return res.end(JSON.stringify({ version: ${JSON.stringify(reports)} }));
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
${crashAfterMs === undefined ? '' : `setTimeout(() => process.exit(1), ${crashAfterMs});`}
`;

/**
 * Temp-Projekt mit Attrappen-Server 0.5.0 und vorbereiteter 0.6.0. Die Attrappe für `npm run cli -- restore <name>`
 * zählt ihre Aufrufe und merkt sich, welche Version sie ausgeführt hat; `data/restore-mode` steuert sie:
 * `fail` → Exit 1, `slow` → meldet sich in `data/restore-started` und hängt (einmalig).
 */
async function makeProject(newVersionBroken: boolean, newIndex?: string) {
  const { root, files } = oldProject();
  write(path.join(root, 'server/src/index.ts'), fakeServer('0.5.0'));
  const staged = stagedProject(root);
  write(path.join(staged, 'server/src/index.ts'), newIndex ?? (newVersionBroken ? "throw new Error('kaputt');\n" : fakeServer('0.6.0')));
  const tools = tmp('elysium-launcher-tools-');
  const restoreScript = path.join(tools, 'restore.mjs');
  write(
    restoreScript,
    `import fs from 'node:fs';
const mode = fs.existsSync('../data/restore-mode') ? fs.readFileSync('../data/restore-mode', 'utf8').trim() : '';
if (mode === 'fail') process.exit(1);
if (mode === 'slow') {
  fs.rmSync('../data/restore-mode');
  fs.writeFileSync('../data/restore-started', '1');
  setTimeout(() => {}, 60_000);
} else {
  const before = fs.existsSync('../data/restore.json') ? JSON.parse(fs.readFileSync('../data/restore.json', 'utf8')).calls : 0;
  fs.writeFileSync('../data/restore.json', JSON.stringify({ calls: before + 1, args: process.argv.slice(2), index: fs.readFileSync('src/index.ts', 'utf8') }));
}
`,
  );
  // Attrappe für `npm run cli -- backup --update`: legt eine Sicherung an; `data/backup-mode` = `fail` → Exit 1
  const backupScript = path.join(tools, 'backup.mjs');
  write(
    backupScript,
    `import fs from 'node:fs';
if (fs.existsSync('../data/backup-mode')) process.exit(1);
fs.mkdirSync('../data/backups/elysium-20270101-120000', { recursive: true });
fs.writeFileSync('../data/backups/elysium-20270101-120000/backup.json', '{}');
`,
  );
  const port = await freePort();
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(port), HOST: '127.0.0.1', ELYSIUM_SKIP_ENV_FILE: '1' };
  delete env.ELYSIUM_DATA_DIR;
  delete env.MEDIEND_DATA_DIR;
  const handover: Handover = { mode: 'update', version: '0.6.0', staged, backup: 'vor-update-0.6.0', files, previousVersion: '0.5.0' };
  const options = {
    root,
    command: [process.execPath, ['--import', TSX, 'src/index.ts']] as [string, string[]],
    restoreCommand: [process.execPath, [restoreScript]] as [string, string[]],
    backupCommand: [process.execPath, [backupScript]] as [string, string[]],
    env,
    healthTimeoutMs: 15_000,
    // Kurze Probezeit, damit die Tests nicht je 20 Sekunden warten
    probationMs: 500,
  } as { root: string; command: [string, string[]]; restoreCommand: [string, string[]]; backupCommand: [string, string[]]; env: NodeJS.ProcessEnv; healthTimeoutMs: number; probationMs: number; restoreTimeoutMs?: number };
  return { root, env, handover, tools, options, url: `http://127.0.0.1:${port}`, updates: path.join(root, 'data/updates') };
}
type Project = Awaited<ReturnType<typeof makeProject>>;

/** Wächter im Testprozess starten; wird nach dem Test beendet */
function startLauncher(project: Project) {
  const ac = new AbortController();
  const done = run({ ...project.options, signal: ac.signal, stdio: 'ignore', log: (l: string) => process.env.LAUNCHER_DEBUG && console.log(l) });
  cleanups.push(async () => {
    ac.abort();
    await done;
  });
  return { done, ac };
}

/** `beforeStart`: Zustand herstellen, den der Wächter beim Start vorfindet; `tune`: Optionen des Wächters ändern */
async function launcherProject(
  newVersionBroken: boolean,
  beforeStart?: (ctx: { root: string; env: NodeJS.ProcessEnv; handover: Handover }) => void,
  { newIndex, tune }: { newIndex?: string; tune?: (options: Project['options']) => void } = {},
) {
  const project = await makeProject(newVersionBroken, newIndex);
  tune?.(project.options);
  beforeStart?.(project);
  const { done, ac } = startLauncher(project);
  return { ...project, done, ac };
}

const restoreCalls = (root: string) => (fs.existsSync(path.join(root, 'data/restore.json')) ? JSON.parse(read(path.join(root, 'data/restore.json'))) : { calls: 0 });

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
    // Kind lief mit den Wächter-Variablen – samt Stand des Wächters (daran erkennt der Server einen Wächter vor 0.9)
    expect(read(path.join(root, 'data/starts.log'))).toContain('0.5.0 1 production 2');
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

  it('eigene Extension im Weg → kein Tausch, alte Version läuft, Ergebnis nennt die Extension', async () => {
    const { root, url, handover, updates } = await launcherProject(false);
    write(path.join(root, 'extensions/seo/index.ts'), 'EIGENE EXTENSION');
    write(path.join(handover.staged, 'extensions/seo/index.ts'), 'MITGELIEFERT');
    await waitFor(() => getJson(`${url}/api/meta`));
    write(path.join(updates, 'handover.json'), JSON.stringify(handover));
    await getJson(`${url}/restart`);

    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: false, version: '0.6.0' });
    expect(result.message).toContain('„seo“');
    // Sagt auch, was zu tun ist
    expect(result.message).toContain('Bitte gib deiner Extension einen anderen Namen (Ordner und Name in der Extension) und versuche es dann noch einmal.');
    expect(result.message).toContain('Es wurde nichts verändert.');
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(read(path.join(root, 'extensions/seo/index.ts'))).toBe('EIGENE EXTENSION');
    // Kein Tausch → auch keine Datenbank zurückgespielt
    expect(fs.existsSync(path.join(root, 'data/restore.json'))).toBe(false);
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
  it('Wächter wurde während des Rückfalls beendet → neuer Start stellt fertig zurück statt die neue Version zu bestätigen', async () => {
    // Zustand direkt nach dem Festhalten des Rückfalls: Dateien noch neu, Aufzeichnung noch „swapped“
    const { root, url, updates } = await launcherProject(false, ({ root, env, handover }) => {
      swap(root, handover, env);
      write(path.join(root, 'data/updates/handover.json'), JSON.stringify({ ...handover, launcher: { phase: 'fallback', message: 'Grund X.', database: true, databaseRestored: false } }));
    });
    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: false, version: '0.6.0' });
    expect(result.message).toMatch(/^Grund X\./);
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(restoreCalls(root)).toMatchObject({ calls: 1, args: ['vor-update-0.6.0', '--yes'] });
    expect(restoreCalls(root).index).toBe(read(path.join(root, 'server/src/index.ts')));
    expect(fs.existsSync(path.join(updates, 'previous'))).toBe(false);
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
  });

  // Prozessgruppen hart beenden geht so nur unter POSIX
  it.skipIf(process.platform === 'win32')('Wächter wird beim Zurückspielen der Datenbank hart beendet → neuer Start spielt sie zurück', async () => {
    const project = await makeProject(true);
    const { root, url, updates, handover, tools } = project;
    const driver = path.join(tools, 'driver.mjs');
    write(
      driver,
      `import { run } from ${JSON.stringify(pathToFileURL(path.join(REPO, 'server/launcher.mjs')).href)};
run({ ...JSON.parse(process.argv[2]), stdio: 'ignore', log: () => {} }).then((code) => process.exit(code));
`,
    );
    const proc = spawn(process.execPath, [driver, JSON.stringify(project.options)], { detached: true, stdio: 'ignore' });
    const killGroup = () => {
      try {
        process.kill(-proc.pid!, 'SIGKILL');
      } catch {
        // schon beendet
      }
    };
    cleanups.push(killGroup);
    await waitFor(() => getJson(`${url}/api/meta`));
    write(path.join(root, 'data/restore-mode'), 'slow');
    write(path.join(updates, 'handover.json'), JSON.stringify(handover));
    await getJson(`${url}/restart`);
    await waitFor(() => fs.existsSync(path.join(root, 'data/restore-started')));
    killGroup();
    await new Promise((r) => proc.once('exit', r));
    // Dateien sind schon zurück, Datenbank nicht – das steht in der Übergabe
    expect(JSON.parse(read(path.join(updates, 'handover.json'))).launcher).toMatchObject({ phase: 'fallback', databaseRestored: false });
    expect(fs.existsSync(path.join(updates, 'result.json'))).toBe(false);

    startLauncher(project);
    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: false, version: '0.6.0', message: 'Die neue Version hat sich beim Start sofort wieder beendet.' });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(restoreCalls(root)).toMatchObject({ calls: 1, args: ['vor-update-0.6.0', '--yes'] });
    expect(fs.existsSync(path.join(updates, 'previous'))).toBe(false);
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
  });

  it('Rückkehr von Hand, Datenbank lässt sich nicht zurückspielen → result.ok === false mit Hinweis', async () => {
    const { root, url, handover, updates } = await launcherProject(false);
    await waitFor(() => getJson(`${url}/api/meta`));
    write(path.join(updates, 'handover.json'), JSON.stringify(handover));
    await getJson(`${url}/restart`);
    await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))).ok === true);
    fs.rmSync(path.join(updates, 'result.json'));

    write(path.join(root, 'data/restore-mode'), 'fail');
    write(path.join(updates, 'handover.json'), JSON.stringify({ mode: 'rollback', version: '0.5.0', staged: '', backup: 'vor-update-0.6.0', files: [], previousVersion: '0.6.0' }));
    await getJson(`${url}/restart`);

    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: false, version: '0.5.0' });
    expect(result.message).toContain('npm run cli -- restore vor-update-0.6.0');
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
  });

  it('Rückkehr von Hand wurde nach dem Zurücklegen der Dateien unterbrochen → neuer Start spielt die Datenbank zurück', async () => {
    const { root, url, updates } = await launcherProject(false, ({ root, env, handover }) => {
      swap(root, handover, env);
      restorePrevious(root, env);
      write(
        path.join(root, 'data/updates/handover.json'),
        JSON.stringify({ mode: 'rollback', version: '0.5.0', staged: '', backup: 'vor-update-0.6.0', files: [], previousVersion: '0.6.0', launcher: { phase: 'rollback', databaseRestored: false } }),
      );
    });
    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: true, version: '0.5.0' });
    expect((await getJson(`${url}/api/meta`)).body.version).toBe('0.5.0');
    expect(restoreCalls(root)).toMatchObject({ calls: 1, args: ['vor-update-0.6.0', '--yes'] });
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
  });

  it('neue Version antwortet, stürzt aber in der Probezeit ab → Rückfall samt Datenbank, result.ok === false', async () => {
    const { root, url, handover, updates } = await launcherProject(false, undefined, {
      newIndex: fakeServer('0.6.0', { crashAfterMs: 1_000 }),
      tune: (o) => (o.probationMs = 5_000),
    });
    await waitFor(() => getJson(`${url}/api/meta`));
    const originalIndex = read(path.join(root, 'server/src/index.ts'));
    write(path.join(updates, 'handover.json'), JSON.stringify(handover));
    await getJson(`${url}/restart`);
    // Die neue Version hat geantwortet …
    await waitFor(async () => (await getJson(`${url}/api/meta`)).body.version === '0.6.0');
    // … und kein vorschnelles „geklappt“
    expect(fs.existsSync(path.join(updates, 'result.json'))).toBe(false);
    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: false, version: '0.6.0', message: 'Die neue Version hat sich kurz nach dem Start wieder beendet.' });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(read(path.join(root, 'server/src/index.ts'))).toBe(originalIndex);
    expect(restoreCalls(root)).toMatchObject({ calls: 1, args: ['vor-update-0.6.0', '--yes'] });
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    expect(fs.existsSync(path.join(updates, 'previous'))).toBe(false);
  });

  it('antwortet auf dem Port eine andere Version, gilt die neue nicht als gestartet → Rückfall', async () => {
    const { url, handover, updates } = await launcherProject(false, undefined, {
      newIndex: fakeServer('0.6.0', { reports: '0.5.0' }),
      tune: (o) => (o.healthTimeoutMs = 2_000),
    });
    await waitFor(() => getJson(`${url}/api/meta`));
    write(path.join(updates, 'handover.json'), JSON.stringify(handover));
    await getJson(`${url}/restart`);
    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: false, version: '0.6.0', message: 'Die neue Version hat nach 2 Sekunden noch nicht geantwortet.' });
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
  });

  it('Zurückspielen der Sicherung hängt → nach dem Zeitlimit abgebrochen, Hinweis mit Befehl, alte Version läuft', async () => {
    const { root, url, handover, updates } = await launcherProject(true, undefined, { tune: (o) => (o.restoreTimeoutMs = 1_000) });
    await waitFor(() => getJson(`${url}/api/meta`));
    write(path.join(root, 'data/restore-mode'), 'slow');
    write(path.join(updates, 'handover.json'), JSON.stringify(handover));
    await getJson(`${url}/restart`);
    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Das Zurückspielen der Sicherung hat zu lange gedauert und wurde abgebrochen.');
    expect(result.message).toContain('npm run cli -- restore vor-update-0.6.0');
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
  });

  // Rechte lassen sich unter Windows und als root nicht so entziehen
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'previous/ lässt sich nach dem Rückfall nicht löschen → beiseitegelegt, der Wächter läuft weiter (kein Neustart in die Schleife)',
    async () => {
      const { root, url, updates, done } = await launcherProject(false, ({ root, env, handover }) => {
        swap(root, handover, env);
        write(path.join(root, 'data/updates/handover.json'), JSON.stringify({ ...handover, launcher: { phase: 'fallback', message: 'Grund X.', database: false } }));
        // Eine Datei in previous/, die sich nicht löschen lässt
        const junk = path.join(root, 'data/updates/previous/fest');
        write(path.join(junk, 'datei.txt'), 'x');
        fs.chmodSync(junk, 0o555);
      });
      cleanups.push(() => {
        for (const name of fs.existsSync(updates) ? fs.readdirSync(updates) : []) {
          const junk = path.join(updates, name, 'fest');
          if (fs.existsSync(junk)) fs.chmodSync(junk, 0o755);
        }
      });
      const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
      expect(result).toMatchObject({ ok: false, version: '0.6.0' });
      expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
      expect(read(path.join(root, 'server/src/index.ts'))).toContain('"0.5.0"');
      expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
      // Nicht mehr als „aufbewahrt“ zu sehen, sondern beiseitegelegt
      expect(fs.existsSync(path.join(updates, 'previous'))).toBe(false);
      expect(fs.readdirSync(updates).some((n) => n.startsWith('previous-weg-'))).toBe(true);
      // Der Wächter läuft weiter
      const state = await Promise.race([done.then(() => 'beendet'), new Promise((r) => setTimeout(() => r('läuft'), 300))]);
      expect(state).toBe('läuft');
    },
  );

  it('Rückkehr gewünscht, aber keine vorherige Version aufbewahrt → nichts geändert, keine Datenbank zurück', async () => {
    const { root, url, updates } = await launcherProject(false, ({ root }) => {
      write(path.join(root, 'data/updates/handover.json'), JSON.stringify({ mode: 'rollback', version: '0.4.0', staged: '', backup: 'alt', files: [], previousVersion: '0.5.0' }));
    });
    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: false, version: '0.4.0' });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(restoreCalls(root).calls).toBe(0);
  });
});

describe('Wächter: vom Update erneuert', () => {
  /**
   * Der laufende Wächter ist eine Kopie im Projekt (`server/launcher.mjs`); den neuen startet er über eine kleine
   * Startdatei, die dieselben Testoptionen nutzt und mitschreibt, was der neue Wächter tut.
   */
  async function replaceableLauncher() {
    const project = await makeProject(false);
    const launcherFile = path.join(project.root, 'server/launcher.mjs');
    fs.copyFileSync(path.join(REPO, 'server/launcher.mjs'), launcherFile);
    const driver = path.join(project.tools, 'handoff.mjs');
    write(
      driver,
      `import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const [file, options] = process.argv.slice(2).filter((a) => a !== '--after-restart');
const { run } = await import(pathToFileURL(file).href);
const log = (line) => fs.appendFileSync(${JSON.stringify(path.join(project.root, 'data/handoff.log'))}, line + '\\n');
run({ ...JSON.parse(options), afterRestart: process.argv.includes('--after-restart'), stdio: 'ignore', log }).then((code) => process.exit(code));
`,
    );
    const lines: string[] = [];
    const ac = new AbortController();
    const done = run({
      ...project.options,
      launcherFile,
      handOffCommand: [process.execPath, [driver, launcherFile, JSON.stringify(project.options), '--after-restart']],
      signal: ac.signal,
      stdio: 'ignore',
      log: (l: string) => lines.push(l),
    });
    cleanups.push(async () => {
      ac.abort();
      await done;
    });
    return { ...project, launcherFile, lines, done, ac };
  }

  it('Neustart nach einem Update, das den Wächter ersetzt hat → der neue Wächter übernimmt und setzt das nächste Update ein', async () => {
    const { root, url, handover, updates, launcherFile, lines, ac, done } = await replaceableLauncher();
    await waitFor(() => getJson(`${url}/api/meta`));
    // Ein Update hat den Wächter auf der Platte erneuert
    fs.appendFileSync(launcherFile, '\n// neue Fassung\n');
    write(path.join(updates, 'handover.json'), JSON.stringify(handover));
    await getJson(`${url}/restart`);

    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: true, version: '0.6.0' });
    expect((await getJson(`${url}/api/meta`)).body.version).toBe('0.6.0');
    expect(lines.some((l) => l.includes('der neue übernimmt'))).toBe(true);
    // Getauscht hat der neue Wächter, nicht der alte
    expect(read(path.join(root, 'data/handoff.log'))).toContain('Tausche Dateien');
    expect(lines.some((l) => l.includes('Tausche Dateien'))).toBe(false);

    // Beenden erreicht über den alten Wächter auch den neuen und den Server
    ac.abort();
    expect(await done).toBe(0);
    await waitFor(async () => {
      try {
        await getJson(`${url}/api/meta`);
        return false;
      } catch {
        return true;
      }
    });
  });

  it('Wächter unverändert → kein Wechsel, er startet den Server selbst neu', async () => {
    const { root, url, lines } = await replaceableLauncher();
    await waitFor(() => getJson(`${url}/api/meta`));
    await getJson(`${url}/restart`);
    await waitFor(() => read(path.join(root, 'data/starts.log')).trim().split('\n').length === 2);
    expect(lines.some((l) => l.includes('der neue übernimmt'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'data/handoff.log'))).toBe(false);
  });
});

describe('Wächter: vorbereitete Übergabe aus der CLI (prepared)', () => {
  it('beim Start eingesetzt: Tausch, neue Version läuft, result.ok === true', async () => {
    const { root, url, updates } = await launcherProject(false, ({ root, handover }) => {
      write(path.join(root, 'data/updates/handover.json'), JSON.stringify({ ...handover, prepared: true }));
    });
    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: true, version: '0.6.0' });
    expect((await getJson(`${url}/api/meta`)).body.version).toBe('0.6.0');
    expect(fs.existsSync(path.join(root, 'server/src/new-only.ts'))).toBe(true);
    expect(read(path.join(updates, 'previous/.version')).trim()).toBe('0.5.0');
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
  });

  it('neue Version kaputt → automatischer Rückfall auf die alte Version samt Datenbank, result.ok === false', async () => {
    const { root, url, updates } = await launcherProject(true, ({ root, handover }) => {
      write(path.join(root, 'data/updates/handover.json'), JSON.stringify({ ...handover, prepared: true }));
      write(path.join(root, 'data/updates/last-run.json'), JSON.stringify({ mode: 'update', version: '0.6.0', backup: 'vor-update-0.6.0' }));
    });
    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: false, version: '0.6.0' });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(fs.existsSync(path.join(root, 'server/src/new-only.ts'))).toBe(false);
    // Zurück geht es auf den Stand unmittelbar vor dem Tausch – nicht auf den beim Vorbereiten (dazwischen kann gearbeitet worden sein)
    expect(restoreCalls(root)).toMatchObject({ calls: 1, args: ['elysium-20270101-120000', '--yes'] });
    expect(JSON.parse(read(path.join(updates, 'last-run.json')))).toMatchObject({ backup: 'elysium-20270101-120000' });
  });

  it('gelingt die frische Sicherung nicht, wird nichts eingesetzt – die alte Version läuft weiter', async () => {
    const { root, url, updates } = await launcherProject(false, ({ root, handover }) => {
      write(path.join(root, 'data/updates/handover.json'), JSON.stringify({ ...handover, prepared: true }));
      write(path.join(root, 'data/backup-mode'), 'fail');
    });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(JSON.parse(read(path.join(updates, 'result.json')))).toMatchObject({ ok: false, version: '0.6.0' });
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'server/src/new-only.ts'))).toBe(false);
  });

  it('vorbereitet, aber Nebenordner fehlt → verworfen, alte Version läuft', async () => {
    const { root, url, updates } = await launcherProject(false, ({ root, handover }) => {
      fs.rmSync(path.join(root, 'data/updates/0.6.0'), { recursive: true, force: true });
      write(path.join(root, 'data/updates/handover.json'), JSON.stringify({ ...handover, prepared: true }));
    });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(JSON.parse(read(path.join(updates, 'result.json')))).toMatchObject({ ok: false, version: '0.6.0' });
    expect(fs.existsSync(path.join(updates, 'handover.json'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'server/src/new-only.ts'))).toBe(false);
  });

  it('verworfene Übergabe: Nebenordner in data/updates/ wird weggeräumt', async () => {
    const { root, url, updates } = await launcherProject(false, ({ root, handover }) => {
      write(path.join(root, 'data/updates/handover.json'), JSON.stringify(handover));
    });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    await waitFor(() => fs.existsSync(path.join(updates, 'result.json')));
    expect(fs.existsSync(path.join(updates, '0.6.0'))).toBe(false);
    expect(read(path.join(root, 'data/elysium.sqlite'))).toBe('datenbank');
  });

  it('Neustart mit Übergabe, deren Nebenordner außerhalb von data/updates/ liegt → kein Tausch, alte Version läuft', async () => {
    const elsewhere = path.join(tmp('elysium-launcher-elsewhere-'), '0.6.0', 'elysium-cms-0.6.0');
    const { root, url, handover, updates } = await launcherProject(false);
    fs.cpSync(handover.staged, elsewhere, { recursive: true });
    await waitFor(() => getJson(`${url}/api/meta`));
    write(path.join(updates, 'handover.json'), JSON.stringify({ ...handover, staged: elsewhere }));
    await getJson(`${url}/restart`);

    const result = await waitFor(() => JSON.parse(read(path.join(updates, 'result.json'))));
    expect(result).toMatchObject({ ok: false, version: '0.6.0' });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    expect(fs.existsSync(path.join(root, 'server/src/new-only.ts'))).toBe(false);
    expect(fs.existsSync(path.join(elsewhere, 'server/src/new-only.ts'))).toBe(true);
    expect(restoreCalls(root).calls).toBe(0);
  });

  it('verworfene Übergabe mit Nebenordner außerhalb von data/updates/ → dort wird nichts gelöscht', async () => {
    const elsewhere = path.join(tmp('elysium-launcher-elsewhere-'), '0.6.0', 'elysium-cms-0.6.0');
    write(path.join(elsewhere, 'package.json'), '{}');
    const { root, url, updates } = await launcherProject(false, ({ root, handover }) => {
      write(path.join(root, 'data/updates/handover.json'), JSON.stringify({ ...handover, staged: elsewhere }));
    });
    expect((await waitFor(() => getJson(`${url}/api/meta`))).body.version).toBe('0.5.0');
    await waitFor(() => fs.existsSync(path.join(updates, 'result.json')));
    expect(fs.existsSync(path.join(elsewhere, 'package.json'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'server/src/new-only.ts'))).toBe(false);
  });
});
