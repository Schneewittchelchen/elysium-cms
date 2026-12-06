import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { restoreBackup, type BackupInfo } from '../src/core/backups';
import { HttpError } from '../src/lib/errors';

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
