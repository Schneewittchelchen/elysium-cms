import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN, createTestApp, type TestApp } from './helpers';
import { importFromCli, importOptions, setPasswordFromCli } from '../src/core/cli-actions';
import { exportContent } from '../src/content/transfer';
import { hashPassword } from '../src/lib/crypto';

/** CLI-Befehle: dieselben Sicherheitsnetze wie im Backend. */
let t: TestApp;
afterEach(async () => {
  vi.restoreAllMocks();
  await t?.close();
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
