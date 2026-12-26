/**
 * Der Update-Wächter bei Pannen: volles Laufwerk, abgeschossener Prozess, verknüpftes node_modules, gewechseltes Node.js.
 * In jedem Fall läuft danach eine der beiden Versionen – entweder die alte oder die neue.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Handover, run } from '../launcher.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TSX = pathToFileURL(path.join(REPO, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
let PORT = 0;
let url = '';
beforeEach(async () => {
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  PORT = (probe.address() as AddressInfo).port;
  await new Promise((r) => probe.close(r));
  url = `http://127.0.0.1:${PORT}`;
});
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
const write = (f: string, c: string) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, c));
const read = (f: string) => fs.readFileSync(f, 'utf8');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const meta = () =>
  new Promise<string | null>((resolve) => {
    http.get(`${url}/api/meta`, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b).version)); }).on('error', () => resolve(null));
  });
async function until<T>(fn: () => T | Promise<T>, ms = 20_000): Promise<T | null> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { try { const v = await fn(); if (v) return v; } catch { /* noch nicht */ } }
  return null;
}
/** Braucht wie der echte Server ein Paket aus node_modules */
const server = (v: string) => `import 'pkg';
import http from 'node:http';
const s = http.createServer((q, r) => { if (q.url === '/restart') { r.end(); setTimeout(() => process.exit(75), 20); return; } r.end(JSON.stringify({ version: '${v}' })); });
s.listen(${PORT}, '127.0.0.1'); process.on('SIGTERM', () => process.exit(0));
`;
const BACK = { mode: 'rollback', version: '0.9.1', staged: '', files: [], previousVersion: '0.10.0' };
function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-waechter-')));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const tree = (dir: string, v: string) => {
    write(path.join(dir, 'package.json'), JSON.stringify({ name: 'elysium-cms', version: v, scripts: { start: 'node server/launcher.mjs' } }));
    write(path.join(dir, 'server/package.json'), '{"type":"module"}');
    write(path.join(dir, 'server/src/index.ts'), server(v));
    fs.copyFileSync(path.join(REPO, 'server/launcher.mjs'), path.join(dir, 'server/launcher.mjs'));
    for (const p of ['aaa', 'pkg', 'zzz']) { write(path.join(dir, `node_modules/${p}/package.json`), `{"name":"${p}","main":"i.js"}`); write(path.join(dir, `node_modules/${p}/i.js`), `module.exports='${v}'`); }
  };
  tree(root, '0.9.1');
  write(path.join(root, 'data/elysium.sqlite'), 'db');
  const updates = path.join(root, 'data/updates');
  const staged = path.join(updates, '0.10.0/elysium-cms-0.10.0');
  tree(staged, '0.10.0');
  const handover: Handover = { mode: 'update', version: '0.10.0', staged, backup: 'b', files: ['package.json', 'server/package.json', 'server/src/index.ts', 'server/launcher.mjs'], previousVersion: '0.9.1' };
  const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ELYSIUM_SKIP_ENV_FILE: '1' } as NodeJS.ProcessEnv;
  delete env.ELYSIUM_DATA_DIR;
  const start = () => {
    const ac = new AbortController();
    const state = { code: null as number | null };
    const lines: string[] = [];
    const done = run({ root, command: [process.execPath, ['--import', TSX, 'src/index.ts']], restoreCommand: [process.execPath, ['-e', '0']], backupCommand: [process.execPath, ['-e', '1']], env, healthTimeoutMs: 10_000, probationMs: 500, stdio: 'ignore', signal: ac.signal, log: (l: string) => lines.push(l) }).then((c) => (state.code = c));
    cleanups.push(async () => { ac.abort(); await done; });
    return { state, lines, ac, done };
  };
  const result = () => (fs.existsSync(path.join(updates, 'result.json')) ? JSON.parse(read(path.join(updates, 'result.json'))) : null);
  const go = async (h: object = handover) => { expect(await until(meta)).toBeTruthy(); write(path.join(updates, 'handover.json'), JSON.stringify(h)); await fetch(`${url}/restart`).catch(() => {}); };
  return { root, updates, handover, start, result, go };
}

describe('Wächter: Pannen', () => {
  it('Datenordner auf einem anderen Laufwerk, das beim Kopieren volläuft: Die alte Version bleibt vollständig und läuft weiter', async () => {
    const p = project();
    const data = path.join(p.root, 'data') + path.sep;
    const inside = (f: unknown) => String(f).startsWith(data);
    const rename = fs.renameSync;
    const cp = fs.cpSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (inside(a) !== inside(b)) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
      return rename(a, b);
    });
    vi.spyOn(fs, 'cpSync').mockImplementation((a, b, o) => {
      if (path.basename(String(a)) !== 'node_modules' || !String(b).includes('previous')) return cp(a, b, o);
      cp(path.join(String(a), 'aaa'), path.join(String(b), 'aaa'), o);
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    });
    p.start();
    await p.go();
    expect(await until(() => p.result())).toMatchObject({ ok: false });
    expect(await until(async () => (await meta()) === '0.9.1')).toBe(true);
    expect(fs.readdirSync(path.join(p.root, 'node_modules')).sort()).toEqual(['aaa', 'pkg', 'zzz']);
  });

  it('Datenordner auf einem anderen Laufwerk: Update und Rückweg klappen', async () => {
    const p = project();
    const data = path.join(p.root, 'data') + path.sep;
    const inside = (f: unknown) => String(f).startsWith(data);
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (inside(a) !== inside(b)) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
      return rename(a, b);
    });
    p.start();
    await p.go();
    expect(await until(() => p.result())).toMatchObject({ ok: true });
    fs.rmSync(path.join(p.updates, 'result.json'));
    await p.go(BACK);
    expect(await until(() => p.result())).toMatchObject({ ok: true, version: '0.9.1' });
    expect(await meta()).toBe('0.9.1');
    expect(read(path.join(p.root, 'node_modules/pkg/i.js'))).toContain('0.9.1');
  });

  it('node_modules ist eine Verknüpfung: Das Update klappt, und zurück liegt wieder die Verknüpfung da', async () => {
    const p = project();
    const link = path.join(p.root, 'node_modules');
    fs.renameSync(link, path.join(p.root, 'node_modules.nosync'));
    fs.symlinkSync('node_modules.nosync', link);
    p.start();
    await p.go();
    expect(await until(() => p.result())).toMatchObject({ ok: true });
    expect(await meta()).toBe('0.10.0');
    fs.rmSync(path.join(p.updates, 'result.json'));
    await p.go(BACK);
    expect(await until(() => p.result())).toMatchObject({ ok: true });
    expect(await meta()).toBe('0.9.1');
    expect(fs.readlinkSync(link)).toBe('node_modules.nosync');
  });

  // Jede Stelle, an der es den Wächter beim Tauschen treffen kann
  it.each([1, 3, 5, 7, 9])('Wächter beim Tauschen abgeschossen (Schritt %i): Er ist noch da und stellt beim nächsten Start alles zurück', async (step) => {
    const p = project();
    const killer = path.join(p.root, 'data/killer.mjs');
    write(killer, `import fs from 'node:fs'; if (process.argv[1].endsWith('launcher.mjs')) { const r = fs.renameSync; let n = 0; fs.renameSync = (a, b) => { if (!a.endsWith('.tmp') && ++n === ${step}) process.kill(process.pid, 'SIGKILL'); return r(a, b); }; }`);
    write(path.join(p.updates, 'handover.json'), JSON.stringify(p.handover));
    const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ELYSIUM_SKIP_ENV_FILE: '1', NODE_OPTIONS: `--import ${killer}` };
    const k = spawn(process.execPath, [path.join(p.root, 'server/launcher.mjs'), '--after-restart'], { env, stdio: 'ignore' });
    expect(await new Promise((r) => k.once('exit', (_c, s) => r(s)))).toBe('SIGKILL');
    expect(JSON.parse(read(path.join(p.root, 'package.json'))).name).toBe('elysium-cms');
    expect(fs.existsSync(path.join(p.root, 'server/launcher.mjs'))).toBe(true);
    p.start();
    expect(await until(async () => (await meta()) === '0.9.1')).toBe(true);
    expect(JSON.parse(read(path.join(p.root, 'package.json'))).version).toBe('0.9.1');
    expect(read(path.join(p.root, 'node_modules/pkg/i.js'))).toContain('0.9.1');
  });

  it('das Ergebnis lässt sich nicht aufschreiben: Die neue Version läuft trotzdem weiter', async () => {
    const p = project();
    const l = p.start();
    await until(meta);
    const open = fs.openSync;
    vi.spyOn(fs, 'openSync').mockImplementation((f, ...rest) => {
      if (String(f).includes('result.json')) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      return open(f, ...rest);
    });
    await p.go();
    expect(await until(() => l.lines.join('\n').includes('result.json ließ sich nicht schreiben'))).toBe(true);
    await sleep(300);
    expect(await meta()).toBe('0.10.0');
    expect(l.state.code).toBeNull();
  });

  it('zurück zu einer Version, deren Datenbankmodul nicht zu diesem Node.js passt: nichts geändert, die laufende bleibt', async () => {
    const p = project();
    p.start();
    await p.go();
    expect(await until(() => p.result()?.ok)).toBe(true);
    fs.rmSync(path.join(p.updates, 'result.json'));
    const db = path.join(p.updates, 'previous/node_modules/better-sqlite3');
    write(path.join(db, 'package.json'), '{"name":"better-sqlite3","main":"i.js"}');
    write(path.join(db, 'i.js'), "throw new Error('was compiled against a different Node.js version using NODE_MODULE_VERSION 127')");
    await p.go(BACK);
    expect(await until(() => p.result())).toMatchObject({ ok: false, message: expect.stringContaining('Node.js') });
    expect(await until(async () => (await meta()) === '0.10.0')).toBe(true);
    expect(fs.existsSync(path.join(p.updates, 'previous'))).toBe(true);
  });
});
