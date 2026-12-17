import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN, createTestApp, type TestApp } from './helpers';
import { exportTarget, importFromCli, importOptions, setPasswordFromCli, stripLocationsFromCli } from '../src/core/cli-actions';
import { exportContent, exportLimits } from '../src/content/transfer';
import { hashPassword } from '../src/lib/crypto';

/** CLI-Befehle: dieselben Sicherheitsnetze wie im Backend. */
let t: TestApp;
afterEach(async () => {
  vi.restoreAllMocks();
  await t?.close();
});

describe('cli export: wohin ohne Dateiname', () => {
  const day = new Date('2026-12-17T10:00:00Z');
  const base = { cwd: '/app/server', dataDir: '/data', docker: false, writable: () => true, now: day };

  it('wie bisher in den aktuellen Ordner, wo man dort schreiben darf', () => {
    expect(exportTarget(undefined, base)).toBe('elysium-export-2026-12-17.json');
  });

  it('im Container in den Datenordner – die Programmdateien unter /app gehören root', () => {
    expect(exportTarget(undefined, { ...base, docker: true })).toBe(path.join('/data', 'elysium-export-2026-12-17.json'));
  });

  it('ohne Schreibrecht im aktuellen Ordner ebenfalls in den Datenordner', () => {
    const asked: string[] = [];
    const writable = (dir: string) => (asked.push(dir), dir !== '/app/server');
    expect(exportTarget(undefined, { ...base, writable })).toBe(path.join('/data', 'elysium-export-2026-12-17.json'));
    expect(asked).toContain('/app/server');
  });

  it('ein angegebener Dateiname gilt, wie er ist', () => {
    expect(exportTarget('site.json', { ...base, docker: true })).toBe('site.json');
    expect(exportTarget('/data/x.json', base)).toBe('/data/x.json');
  });
});

describe('cli import', () => {
  it('prüft --parent: ohne gültige Seitennummer kein Import', () => {
    expect(() => importOptions(['export.json', '--parent'])).toThrow(/--parent/);
    expect(() => importOptions(['export.json', '--parent', 'abc'])).toThrow(/--parent/);
    expect(() => importOptions(['export.json', '--parent', '0'])).toThrow(/--parent/);
    expect(importOptions(['--parent', '12', 'export.json', '--replace'])).toEqual({ file: 'export.json', mode: 'replace', parentId: 12, keepStatus: false });
    expect(() => importOptions(['--replace'])).toThrow(/Datei fehlt/);
  });

  it('„--replace“ legt vorher eine Sicherung an – und ändert nichts, wenn die nicht klappt', async () => {
    t = await createTestApp({ demo: true });
    const pages = () => t.ctx.pages.all().length;
    const before = pages();
    expect(before).toBeGreaterThan(3);
    const empty = { ...exportContent(t.ctx, { withFiles: false }), pages: [], redirects: [] };

    vi.spyOn(t.ctx.backups, 'create').mockRejectedValueOnce(new Error('Kein Platz'));
    await expect(importFromCli(t.ctx, empty, importOptions(['x.json', '--replace']))).rejects.toThrow(/Sicherung.*nichts geändert/);
    expect(pages()).toBe(before);
    vi.restoreAllMocks();

    const res = await importFromCli(t.ctx, empty, importOptions(['x.json', '--replace']));
    expect(res.backup).toMatch(/^elysium-/);
    expect(t.ctx.backups.list().map((b) => b.name)).toContain(res.backup);
    expect(pages()).toBe(0);
  });
});

describe('cli reset-password', () => {
  it('ein deaktiviertes Konto bleibt deaktiviert – außer mit --activate', async () => {
    t = await createTestApp();
    const user = t.ctx.db.prepare('SELECT id FROM users WHERE email = ?').get(ADMIN.email) as { id: number };
    t.ctx.db.prepare("UPDATE users SET is_active = 0, failed_logins = 4, locked_until = '2999-01-01' WHERE id = ?").run(user.id);
    const row = () => t.ctx.db.prepare('SELECT is_active, failed_logins, locked_until FROM users WHERE id = ?').get(user.id);

    expect(setPasswordFromCli(t.ctx.db, user.id, await hashPassword('neues-passwort-1'), false)).toEqual({ active: false });
    expect(row()).toEqual({ is_active: 0, failed_logins: 0, locked_until: null });

    expect(setPasswordFromCli(t.ctx.db, user.id, await hashPassword('neues-passwort-2'), true)).toEqual({ active: true });
    expect(row()).toMatchObject({ is_active: 1 });
    await expect(t.login(ADMIN.email, 'neues-passwort-2')).resolves.toBeTruthy();
  });
});

describe('Export mit Dateien', () => {
  it('lehnt vorab mit verständlichem Grund ab, wenn er zu groß würde (statt abzustürzen)', async () => {
    t = await createTestApp();
    const boundary = '----elysium';
    const pdf = Buffer.from('%PDF-1.4\n' + 'x'.repeat(2000));
    await t.req({
      method: 'POST',
      url: '/api/admin/media',
      cookie: t.token,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n`), pdf, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    });
    expect(exportLimits.fileBytes).toBe(150 * 1024 * 1024);
    const get = (q: string) => t.req({ method: 'GET', url: `/api/admin/export${q}`, cookie: t.token });
    expect((await get('?files=1&check=1')).json()).toEqual({ ok: true });

    const before = exportLimits.fileBytes;
    exportLimits.fileBytes = 1000;
    try {
      for (const q of ['?files=1', '?files=1&check=1']) {
        const res = await get(q);
        expect(res.statusCode).toBe(413);
        expect(res.json()).toMatchObject({ error: 'EXPORT_TOO_LARGE', message: expect.stringContaining('150 MB') });
      }
      // Ohne Dateien geht es weiter
      expect((await get('?files=0')).statusCode).toBe(200);
      expect(() => exportContent(t.ctx, { withFiles: true })).toThrow(/zu viele Dateien/);
    } finally {
      exportLimits.fileBytes = before;
    }
  });
});

describe('cli strip-locations', () => {
  it('entfernt den Standort aus früher hochgeladenen Bildern – ohne die Dateien in Sicherungen zu verändern', async () => {
    t = await createTestApp();
    const clean = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#a33' } }).webp().toBuffer();
    const withGps = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#a33' } })
      .webp()
      .withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 13/1 4242/100' } })
      .toBuffer();
    // Wie vor 0.6.1: Datei mit Standort liegt schon im Upload-Ordner
    const m = t.ctx.media.store(clean, 'alt.webp', null);
    const file = t.ctx.media.filePath(m);
    fs.writeFileSync(file, withGps);
    const backup = await t.ctx.backups.create('manual');
    const inBackup = path.join(t.ctx.backups.dir, backup.name, 'uploads', m.filename);

    expect(stripLocationsFromCli(t.ctx)).toEqual({ checked: 1, cleaned: 1, failed: 0 });
    const le = Buffer.alloc(8);
    le.writeUInt32LE(4242, 0);
    le.writeUInt32LE(100, 4);
    expect(fs.readFileSync(file).includes(le)).toBe(false);
    expect(fs.readFileSync(inBackup).includes(le)).toBe(true); // Sicherung bleibt, wie sie war (eigene Datei)
    expect(stripLocationsFromCli(t.ctx)).toEqual({ checked: 1, cleaned: 0, failed: 0 });
  });
});
