import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, onMysql, type TestApp } from './helpers';
import { openConfigured } from '../src/db/connection';
import { restoreBackup, type BackupInfo } from '../src/core/backups';
import { HttpError } from '../src/lib/errors';
import { RESTORE_MESSAGES, restoreCommand } from '../src/core/restore-cli';
import { serverRunning } from '../src/core/update-cli';

/** Sicherungen und Zurückspielen: robust gegen Fehler im Betrieb, sicher gegen Bedienfehler. */
let t: TestApp;
afterEach(async () => {
  vi.restoreAllMocks();
  await t?.close();
});

const api = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => t.req({ method, url, payload: payload as object, cookie: t.token });
async function upload(name: string) {
  const boundary = '----elysium';
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#3a7' } }).png().toBuffer();
  const res = await t.req({
    method: 'POST',
    url: '/api/admin/media',
    cookie: t.token,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: image/png\r\n\r\n`), png, Buffer.from(`\r\n--${boundary}--\r\n`)]),
  });
  return res.json() as { id: number; filename: string };
}
async function importReplace(bundle: unknown) {
  const boundary = '----elysium';
  const parts = [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="mode"\r\n\r\nreplace\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.json"\r\nContent-Type: application/json\r\n\r\n`),
    Buffer.from(JSON.stringify(bundle)),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ];
  return t.req({ method: 'POST', url: '/api/admin/import', cookie: t.token, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat(parts) });
}

describe('Sicherung bei fehlenden Dateien', () => {
  it('eine verlorene Datei blockiert weder Sicherung noch Import „Ersetzen“ – sie wird vermerkt', async () => {
    t = await createTestApp();
    const kept = await upload('bleibt.png');
    const lost = await upload('verloren.png');
    fs.rmSync(path.join(t.ctx.config.uploadsDir, lost.filename));
    const warn = vi.spyOn(t.ctx.backups['log'], 'warn');

    const res = await api('POST', '/api/admin/backups');
    expect(res.statusCode, res.body).toBe(200);
    const backup = (res.json() as { backups: BackupInfo[] }).backups[0]!;
    expect(backup).toMatchObject({ files: 1, missing: [{ filename: lost.filename, name: 'verloren.png' }] });
    expect(warn).toHaveBeenCalled();
    expect(fs.existsSync(path.join(t.ctx.backups.dir, backup.name, 'uploads', kept.filename))).toBe(true);

    // Auch die Sicherung vor einem Update und die vor „Ersetzen“ klappen
    expect((await t.ctx.backups.create('update', 'vor Update auf 9.9.9')).missing).toHaveLength(1);
    const imported = await importReplace({ format: 'elysium-export', version: 1, exportedAt: new Date().toISOString(), contentTypes: [], media: [], pages: [], redirects: [] });
    expect(imported.statusCode, imported.body).toBe(200);

    // Zurückspielen geht: Die vermerkte Datei darf fehlen
    const config = t.ctx.config;
    await t.app.close();
    expect(() => restoreBackup(config, backup.name)).not.toThrow();
  });

  it('fehlt eine vorhandene Datei in der Sicherung, scheitert sie mit verständlichem Grund (kein „Interner Serverfehler“)', async () => {
    t = await createTestApp();
    await upload('foto.png');
    // Die Datei ist da, landet aber nicht in der Sicherung (als wäre das Verknüpfen unbemerkt schiefgegangen)
    const uploads = t.ctx.config.uploadsDir;
    const readdir = fs.readdirSync;
    vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, o?: never) => (String(p) === uploads ? [] : readdir(p, o))) as typeof fs.readdirSync);
    const res = await api('POST', '/api/admin/backups');
    vi.restoreAllMocks();
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ error: 'BACKUP_FAILED', message: expect.stringMatching(/„foto\.png“.*fehlt in der Sicherung/) });
    expect(fs.readdirSync(t.ctx.backups.dir)).toEqual([]);
  });

  it('beim Zurückspielen muss jede nicht vermerkte Datei in der Sicherung liegen', async () => {
    t = await createTestApp();
    const file = await upload('foto.png');
    const backup = (await t.ctx.backups.create('manual')).name;
    fs.rmSync(path.join(t.ctx.backups.dir, backup, 'uploads', file.filename));
    const config = t.ctx.config;
    await t.app.close();
    let error: unknown;
    try {
      restoreBackup(config, backup);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(HttpError);
    expect((error as Error).message).toMatch(/„foto\.png“.*fehlt in der Sicherung/);
  });
});

describe('Zurückspielen', () => {
  /** Anwendung mit einer Sicherung; danach ist der Server gestoppt, der Datenordner bleibt */
  async function stoppedWithBackup() {
    t = await createTestApp();
    const file = await upload('foto.png');
    // eine zwischengespeicherte Bildgröße
    expect((await t.app.inject({ method: 'GET', url: `/uploads/${file.filename}?w=40` })).statusCode).toBe(200);
    const name = (await t.ctx.backups.create('manual')).name;
    const config = t.ctx.config;
    await t.app.close();
    return { config, name };
  }

  it('lehnt ab, solange der Server läuft – auch mit --yes; nur --force geht darüber hinweg', async () => {
    const { config, name } = await stoppedWithBackup();
    const lines: string[] = [];
    const say = (line: string) => lines.push(line);
    const bak = () => fs.readdirSync(config.dataDir).filter((f) => f.endsWith('.bak.sqlite'));

    expect(await restoreCommand([name, '--yes'], { config, say, serverRunning: async () => true })).toBe(1);
    expect(lines.join('\n')).toContain(RESTORE_MESSAGES.running);
    expect(bak()).toEqual([]);

    // Ohne Terminal und ohne --yes: keine stille Annahme
    expect(await restoreCommand([name], { config, say, confirm: null, serverRunning: async () => false })).toBe(1);
    expect(bak()).toEqual([]);

    expect(await restoreCommand([name, '--force', '--yes'], { config, say, serverRunning: async () => true })).toBe(0);
    expect(lines).toContain(RESTORE_MESSAGES.forced);
    expect(bak()).toHaveLength(1);
  });

  it('erkennt den laufenden Server an seiner Adresse (wie das Update)', async () => {
    t = await createTestApp();
    await t.app.listen({ host: '127.0.0.1', port: 0 });
    const port = (t.app.server.address() as { port: number }).port;
    const env = { PORT: String(port), HOST: '127.0.0.1' };
    expect(await serverRunning(t.ctx.config, env)).toBe(true);
    const lines: string[] = [];
    expect(await restoreCommand(['elysium-20260101-000000', '--yes'], { config: t.ctx.config, env, say: (l) => lines.push(l) })).toBe(1);
    expect(lines[0]).toBe(RESTORE_MESSAGES.running);
    await t.app.close();
    expect(await serverRunning(t.ctx.config, env)).toBe(false);
  });

  it('meldet alle ab, verwirft zwischengespeicherte Bildgrößen und überschreibt keine frühere Kopie', async () => {
    const { config, name } = await stoppedWithBackup();
    const sessionsIn = (file: string) => {
      const db = onMysql && file === config.dbFile ? openConfigured(config) : new Database(file, { readonly: true });
      try {
        return (db.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c;
      } finally {
        db.close();
      }
    };
    expect(sessionsIn(path.join(config.dataDir, 'backups', name, 'elysium.sqlite'))).toBeGreaterThan(0);
    expect(fs.readdirSync(path.join(config.uploadsDir, '.variants')).length).toBeGreaterThan(0);

    const first = restoreBackup(config, name);
    expect(sessionsIn(config.dbFile)).toBe(0);
    expect(fs.existsSync(path.join(config.uploadsDir, '.variants'))).toBe(false);
    expect((fs.statSync(first.previous!).mode & 0o777).toString(8)).toBe('600');
    const second = restoreBackup(config, name);
    expect(second.previous).not.toBe(first.previous);
    expect(fs.existsSync(first.previous!)).toBe(true);
  });

  it('die Kopie des bisherigen Stands enthält auch, was nach einem Absturz nur im Protokoll (-wal) stand', async () => {
    const { config, name } = await stoppedWithBackup();
    // Absturz nachstellen: eine Änderung steht nur im -wal, die Verbindung wird nie sauber geschlossen
    const crashed = fs.mkdtempSync(path.join(config.dataDir, 'crashed-'));
    const scratch = fs.mkdtempSync(path.join(config.dataDir, 'live-'));
    const live = new Database(path.join(scratch, 'elysium.sqlite'));
    live.pragma('journal_mode = WAL');
    live.pragma('wal_autocheckpoint = 0');
    live.exec("CREATE TABLE marker (v TEXT); INSERT INTO marker VALUES ('neueste Änderung')");
    fs.copyFileSync(path.join(scratch, 'elysium.sqlite'), path.join(crashed, 'elysium.sqlite'));
    fs.copyFileSync(path.join(scratch, 'elysium.sqlite-wal'), path.join(crashed, 'elysium.sqlite-wal'));
    live.close();
    fs.cpSync(path.join(config.dataDir, 'backups', name), path.join(crashed, 'backups', name), { recursive: true });

    const res = restoreBackup({ dataDir: crashed, dbFile: path.join(crashed, 'elysium.sqlite'), uploadsDir: path.join(crashed, 'uploads') }, name);
    const prev = new Database(res.previous!, { readonly: true });
    try {
      expect(prev.prepare('SELECT v FROM marker').get()).toEqual({ v: 'neueste Änderung' });
    } finally {
      prev.close();
    }
  });
});

describe('Aufräumen', () => {
  it('halbfertige Sicherungen eines abgebrochenen Laufs verschwinden (nach einer Stunde)', async () => {
    t = await createTestApp();
    const dir = t.ctx.backups.dir;
    const old = path.join(dir, 'elysium-20200101-000000.tmp');
    const fresh = path.join(dir, 'elysium-20200101-000001.tmp');
    for (const d of [old, fresh]) fs.mkdirSync(path.join(d, 'uploads'), { recursive: true });
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000);
    fs.utimesSync(old, twoHoursAgo, twoHoursAgo);
    await t.ctx.backups.create('manual');
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });
});

describe('Sicherung bei verschwundenem Upload-Ordner', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000800000008080200000000000000', 'hex');
  const fill = (n: number) => Array.from({ length: n }, (_, i) => t.ctx.media.store(png, `f${i}.png`, null));

  it('fehlt der ganze Ordner, scheitert die Sicherung mit verständlichem Grund', async () => {
    t = await createTestApp();
    fill(3);
    fs.rmSync(t.ctx.config.uploadsDir, { recursive: true, force: true });
    await expect(t.ctx.backups.create('auto')).rejects.toMatchObject({ code: 'BACKUP_FAILED', message: expect.stringMatching(/fehlen 3 von 3/) });
    expect(t.ctx.backups.list()).toEqual([]);
  });

  it('fehlt ein größerer Teil der Dateien, ebenso (einzelne verlorene Dateien blockieren nicht)', async () => {
    t = await createTestApp();
    const files = fill(20);
    for (const f of files.slice(0, 6)) fs.rmSync(path.join(t.ctx.config.uploadsDir, f.filename));
    await expect(t.ctx.backups.create('manual')).rejects.toMatchObject({ code: 'BACKUP_FAILED' });
  });

  it('die neueste Sicherung, die eine später fehlende Datei noch enthält, wird nie weggeräumt', async () => {
    t = await createTestApp();
    const [lost] = fill(3);
    t.ctx.backups.setSettings({ auto: true, keep: 2 });
    const good = (await t.ctx.backups.create('auto')).name;
    fs.rmSync(path.join(t.ctx.config.uploadsDir, lost!.filename));
    for (let i = 0; i < 4; i++) expect((await t.ctx.backups.create('auto')).missing).toHaveLength(1);
    const names = t.ctx.backups.list().map((b) => b.name);
    expect(names).toContain(good);
    expect(names).toHaveLength(3); // die beiden neuesten + die mit der Datei
  });
});

describe('Zurückspielen – Feinheiten', () => {
  async function stopped() {
    t = await createTestApp();
    const name = (await t.ctx.backups.create('manual')).name;
    const config = t.ctx.config;
    await t.app.close();
    return { config, name };
  }

  it('prüft nach der Rückfrage noch einmal, ob der Server inzwischen läuft', async () => {
    const { config, name } = await stopped();
    const answers = [false, true];
    const lines: string[] = [];
    const code = await restoreCommand([name], { config, say: (l) => lines.push(l), confirm: async () => true, serverRunning: async () => answers.shift()! });
    expect(code).toBe(1);
    expect(lines).toContain(RESTORE_MESSAGES.running);
    expect(fs.readdirSync(config.dataDir).filter((f) => f.endsWith('.bak.sqlite'))).toEqual([]);
  });

  it('antwortet die Adresse nicht rechtzeitig, gilt das als „unklar“ – nur mit --force weiter', async () => {
    const { config, name } = await stopped();
    const lines: string[] = [];
    expect(await restoreCommand([name, '--yes'], { config, say: (l) => lines.push(l), serverRunning: async () => 'unknown' })).toBe(1);
    expect(lines).toContain(RESTORE_MESSAGES.unknown);
    expect(await restoreCommand([name, '--yes', '--force'], { config, say: (l) => lines.push(l), serverRunning: async () => 'unknown' })).toBe(0);
  });

  it('eine liegengebliebene -wal-Datei gehört nicht zur neuen Kopie des bisherigen Stands', async () => {
    const { config, name } = await stopped();
    const stale = `${config.dbFile.replace(/\.sqlite$/, '')}.vor-${name}.bak.sqlite-wal`;
    fs.writeFileSync(stale, 'alt');
    const res = restoreBackup(config, name);
    expect(res.previous).toBe(stale.replace(/-wal$/, ''));
    expect(fs.existsSync(stale)).toBe(false);
    const db = new Database(res.previous!, { readonly: true });
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    db.close();
  });
});
