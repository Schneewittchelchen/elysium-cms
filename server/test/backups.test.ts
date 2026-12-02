import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { loadConfig } from '../src/config';
import { restoreBackup } from '../src/core/backups';

/** Sicherungen: anlegen, prüfen, aufräumen – und wirklich zurückspielen. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const api = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, cookie = t.token) => t.req({ method, url, payload: payload as object, cookie });
interface Backup {
  name: string;
  kind: string;
  files: number;
  pages: number;
  dbBytes: number;
}
interface View {
  settings: { auto: boolean; keep: number };
  backups: Backup[];
  dir: string;
}
async function upload(name: string) {
  const boundary = '----mediend';
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#3a7' } }).png().toBuffer();
  return t.req({
    method: 'POST',
    url: '/api/admin/media',
    cookie: t.token,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: image/png\r\n\r\n`), png, Buffer.from(`\r\n--${boundary}--\r\n`)]),
  });
}

describe('Sicherungen', () => {
  it('sichert Datenbank und Dateien, prüft die Sicherung und behält nur die eingestellte Anzahl', async () => {
    t = await createTestApp({ demo: true });
    const file = (await upload('bild.png')).json() as { filename: string };
    let view = (await api('GET', '/api/admin/backups')).json() as View;
    expect(view).toMatchObject({ settings: { auto: true, keep: 7 }, backups: [] });

    view = (await api('POST', '/api/admin/backups')).json() as View;
    expect(view.backups).toHaveLength(1);
    const first = view.backups[0]!;
    expect(first).toMatchObject({ kind: 'manual', files: 1 });
    expect(first.pages).toBeGreaterThan(5);
    expect(first.dbBytes).toBeGreaterThan(10_000);
    expect(fs.existsSync(path.join(view.dir, first.name, 'mediend.sqlite'))).toBe(true);
    expect(fs.existsSync(path.join(view.dir, first.name, 'uploads', file.filename))).toBe(true);
    // Keine halbfertigen Ordner
    expect(fs.readdirSync(view.dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);

    // Nur die neuesten bleiben
    await api('PUT', '/api/admin/backups/settings', { auto: false, keep: 2 });
    await api('POST', '/api/admin/backups');
    view = (await api('POST', '/api/admin/backups')).json() as View;
    expect(view.settings).toEqual({ auto: false, keep: 2 });
    expect(view.backups).toHaveLength(2);
    expect(view.backups.map((b) => b.name)).not.toContain(first.name);

    expect((await api('DELETE', `/api/admin/backups/${view.backups[0]!.name}`)).statusCode).toBe(200);
    expect((await api('DELETE', '/api/admin/backups/..%2F..%2Fetc')).statusCode).toBe(400);
    expect(((await api('GET', '/api/admin/backups')).json() as View).backups).toHaveLength(1);
  });

  it('spielt eine Sicherung vollständig zurück – gelöschte Seiten und Dateien sind wieder da', async () => {
    t = await createTestApp({ demo: true });
    const file = (await upload('wichtig.png')).json() as { id: number; filename: string };
    const before = ((await api('GET', '/api/admin/pages')).json() as { id: number; path: string }[]).map((p) => p.path).sort();
    const { backups, dir } = (await api('POST', '/api/admin/backups')).json() as View;
    const name = backups[0]!.name;

    // Danach geht einiges verloren
    const produkte = ((await api('GET', '/api/admin/pages')).json() as { id: number; path: string }[]).find((p) => p.path === '/produkte')!;
    await api('DELETE', `/api/admin/pages/${produkte.id}`);
    await api('DELETE', '/api/admin/trash');
    await api('DELETE', `/api/admin/media/${file.id}`);
    const config = t.ctx.config;
    expect(fs.existsSync(path.join(config.uploadsDir, file.filename))).toBe(false);
    // Nur den Server stoppen – der Datenordner (samt Sicherung) bleibt liegen
    await t.app.close();

    const res = restoreBackup(config, name);
    expect(res.filesRestored).toBe(1);
    expect(res.previous && fs.existsSync(res.previous)).toBe(true);
    expect(() => restoreBackup(config, 'mediend-19990101-000000')).toThrow(/gibt es nicht/);
    expect(() => restoreBackup(config, '../x')).toThrow(/Unbekannte Sicherung/);

    // Neu starten: alles ist wieder da, die Anmeldung von vorher gilt weiter
    const { buildApp } = await import('../src/app');
    const again = await buildApp(loadConfig(config), { logger: false });
    await again.app.ready();
    try {
      const paths = (again.ctx.pages.all() as { id: number }[]).map((p) => again.ctx.pages.pathOf(p.id)).sort();
      expect(paths).toEqual(before);
      expect(again.ctx.media.get(file.id)?.filename).toBe(file.filename);
      expect(fs.existsSync(path.join(config.uploadsDir, file.filename))).toBe(true);
      expect(fs.existsSync(path.join(dir, name))).toBe(true);
    } finally {
      await again.app.close();
      fs.rmSync(config.dataDir, { recursive: true, force: true });
    }
    t = undefined as unknown as TestApp;
  });
});
