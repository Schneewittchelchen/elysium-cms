import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { loadConfig } from '../src/config';
import { UpdateService, breakingNotes, hasBreakingChanges, type UpdateStatus } from '../src/core/updates';

/** Updates erkennen: Releases von GitHub (hier: Attrappe), Regeln für Pre-Releases, Gründe gegen ein Ein-Klick-Update, API. */
let t: TestApp | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await t?.close();
  t = undefined;
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const tmpDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-updates-'));
  dirs.push(dir);
  return dir;
};

/** Release so, wie es die GitHub-API liefert – mit den drei Dateien des Release-Pakets */
function release(tag: string, opts: { draft?: boolean; prerelease?: boolean; body?: string; assets?: boolean; unsigned?: boolean } = {}) {
  const v = tag.replace(/^v/, '');
  const base = `https://github.com/Schneewittchelchen/elysium-cms/releases/download/${tag}`;
  const files = [`elysium-cms-${v}.tar.gz`, `elysium-cms-${v}.tar.gz.sha256`, 'manifest.json', ...(opts.unsigned ? [] : ['manifest.json.sig'])];
  return {
    tag_name: tag,
    name: `Elysium CMS ${v}`,
    body: opts.body ?? `Neu in ${v}`,
    draft: opts.draft ?? false,
    prerelease: opts.prerelease ?? v.includes('-'),
    published_at: '2026-12-01T10:00:00Z',
    assets: opts.assets === false ? [] : files.map((name) => ({ name, browser_download_url: `${base}/${name}` })),
  };
}

const silentLog = () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }) as unknown as FastifyBaseLogger & { warn: ReturnType<typeof vi.fn> };

/** Dienst direkt, mit frei gewählter installierter Version */
async function service(installed: string, releases: unknown[] | (() => Promise<unknown[]>), log = silentLog()) {
  t = await createTestApp({ config: { projectDir: tmpDir() } });
  const fetchReleases = vi.fn(typeof releases === 'function' ? releases : async () => releases);
  const updates = new UpdateService({ settings: t.ctx.settings, log, config: t.ctx.config, fetchReleases, installed });
  return { updates, fetchReleases, log };
}

describe('Updates erkennen', () => {
  it('nimmt das neueste Release – Pre-Releases zählen vor 1.0, Entwürfe nie', async () => {
    const { updates } = await service('0.5.0', [release('v0.5.0'), release('v0.6.0-beta'), release('v0.7.0', { draft: true }), release('latest')]);
    await updates.check(true);
    const status = await updates.status();
    expect(status.installed).toBe('0.5.0');
    expect(status.latest).toMatchObject({ version: '0.6.0-beta', tag: 'v0.6.0-beta', prerelease: true, breaking: false, notes: 'Neu in 0.6.0-beta' });
    expect(status.latest?.assets).toEqual({
      tarball: 'https://github.com/Schneewittchelchen/elysium-cms/releases/download/v0.6.0-beta/elysium-cms-0.6.0-beta.tar.gz',
      sha256: 'https://github.com/Schneewittchelchen/elysium-cms/releases/download/v0.6.0-beta/elysium-cms-0.6.0-beta.tar.gz.sha256',
      manifest: 'https://github.com/Schneewittchelchen/elysium-cms/releases/download/v0.6.0-beta/manifest.json',
      signature: 'https://github.com/Schneewittchelchen/elysium-cms/releases/download/v0.6.0-beta/manifest.json.sig',
    });
    expect(status.newer).toHaveLength(1);
    expect(status.checkedAt).not.toBeNull();
    expect(status).toMatchObject({ progress: null, lastResult: null, previous: null, changedFiles: [] });
  });

  it('ein Release ohne Signatur zählt weiter (die Ablehnung kommt beim Update, mit Begründung) – signature: null', async () => {
    const { updates } = await service('0.5.0', [release('v0.6.0', { unsigned: true })]);
    await updates.check(true);
    const status = await updates.status();
    expect(status.latest?.version).toBe('0.6.0');
    expect(status.latest?.assets?.signature).toBeNull();
  });

  it('ab 1.0 zählen Pre-Releases nur, wenn auch die installierte Version eins ist', async () => {
    let { updates } = await service('1.2.0', [release('v1.3.0-beta')]);
    await updates.check(true);
    expect((await updates.status()).latest).toBeNull();
    await t!.close();

    ({ updates } = await service('1.3.0-alpha', [release('v1.3.0-beta')]));
    await updates.check(true);
    expect((await updates.status()).latest?.version).toBe('1.3.0-beta');
  });

  it('sortiert neuere Versionen absteigend und ignoriert Releases ohne Paket', async () => {
    const { updates } = await service('0.5.0', [release('v0.6.0'), release('v0.8.0', { assets: false }), release('v0.7.1'), release('v0.4.0')]);
    await updates.check(true);
    const status = await updates.status();
    expect(status.newer.map((r) => r.version)).toEqual(['0.7.1', '0.6.0']);
    expect(status.latest?.version).toBe('0.7.1');
  });

  it('erkennt Breaking Changes an der Überschrift mit Inhalt darunter', async () => {
    const { updates } = await service('0.5.0', [
      release('v0.6.0', { body: 'Einiges neu.\n\n### Breaking changes\n- Foo' }),
      release('v0.7.0', { body: '### BREAKING CHANGES\r\n\r\n* Bar\r\n' }),
      release('v0.8.0', { body: '### Breaking changes\n\n### Fixes\n- nichts' }),
    ]);
    await updates.check(true);
    const breaking = Object.fromEntries((await updates.status()).newer.map((r) => [r.version, r.breaking]));
    expect(breaking).toEqual({ '0.6.0': true, '0.7.0': true, '0.8.0': false });
  });

  it('Breaking changes: Unterüberschriften gehören zum Abschnitt, erst eine gleich hohe oder höhere beendet ihn', () => {
    // Nur eine Unterüberschrift darunter – zählt trotzdem
    expect(hasBreakingChanges('### Breaking changes\n#### API\n- `ctx.get` heißt jetzt `ctx.fetch`')).toBe(true);
    expect(breakingNotes('### Breaking changes\n#### API\n- a\n#### Daten\n- b\n### Fixes\n- c')).toBe('#### API\n- a\n#### Daten\n- b');
    expect(breakingNotes('## Breaking changes\n- a\n### Details\n- b\n## Neu\n- c')).toBe('- a\n### Details\n- b');
    // Leerer Abschnitt, gleich hohe Überschrift danach → keine
    expect(hasBreakingChanges('### Breaking changes\n\n### Fixes\n- nichts')).toBe(false);
    // Höhere Überschrift beendet ihn ebenso
    expect(hasBreakingChanges('### Breaking changes\n## Version 2\n- x')).toBe(false);
    // Kommentare zählen nicht, `#` im Code-Block ist keine Überschrift
    expect(hasBreakingChanges('### Breaking changes\n<!-- hier eintragen -->\n### Fixes')).toBe(false);
    expect(breakingNotes('### Breaking changes\n```sh\n# neu\nnpm run x\n```\n### Fixes')).toBe('```sh\n# neu\nnpm run x\n```');
    // Mehrere Abschnitte werden zusammengefasst
    expect(breakingNotes('### Breaking changes\n- a\n### Fixes\n- f\n### Breaking changes\n- b')).toBe('- a\n- b');
  });

  it('fragt höchstens einmal am Tag – außer auf Knopfdruck', async () => {
    const { updates, fetchReleases } = await service('0.5.0', [release('v0.6.0')]);
    await updates.check(false);
    await updates.check(false);
    expect(fetchReleases).toHaveBeenCalledTimes(1);
    await updates.check(true);
    expect(fetchReleases).toHaveBeenCalledTimes(2);
    // Der Zwischenspeicher steht in den Einstellungen
    expect(t!.ctx.settings.get<{ checkedAt?: string } | null>('updates.cache', null)?.checkedAt).toBeTruthy();
  });

  it('übersteht einen Netzfehler: wirft nicht, behält den letzten Stand und schreibt ins Log', async () => {
    let fail = false;
    const { updates, log } = await service('0.5.0', async () => {
      if (fail) throw new Error('getaddrinfo ENOTFOUND api.github.com');
      return [release('v0.6.0')];
    });
    await updates.check(true);
    const before = await updates.status();
    fail = true;
    await expect(updates.check(true)).resolves.toBeUndefined();
    const after = await updates.status();
    expect(after.checkedAt).toBe(before.checkedAt);
    expect(after.latest?.version).toBe('0.6.0');
    expect(log.warn).toHaveBeenCalled();
  });

  it('mit ELYSIUM_UPDATE_CHECK=false geht keine Anfrage nach außen', async () => {
    t = await createTestApp({ config: { updateCheck: false, projectDir: tmpDir() } });
    const fetchReleases = vi.fn(async () => [release('v9.0.0')]);
    const updates = new UpdateService({ settings: t.ctx.settings, log: silentLog(), config: t.ctx.config, fetchReleases });
    await updates.check(true);
    await updates.check(false);
    updates.start();
    updates.close();
    expect(fetchReleases).not.toHaveBeenCalled();
    expect((await updates.status()).blockers).toContain('check-disabled');
  });

  it('fragt GitHub ohne Daten der Installation', async () => {
    t = await createTestApp({ config: { projectDir: tmpDir(), publicUrl: 'https://geheim.example.com' } });
    const fetch = vi.fn(async () => new Response(JSON.stringify([release('v0.6.0')]), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    try {
      const updates = new UpdateService({ settings: t.ctx.settings, log: silentLog(), config: t.ctx.config, installed: '0.5.0' });
      await updates.check(true);
      expect((await updates.status()).latest?.version).toBe('0.6.0');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.github.com/repos/Schneewittchelchen/elysium-cms/releases');
    expect(init.headers).toEqual({ accept: 'application/vnd.github+json', 'user-agent': 'elysium-cms' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.body).toBeUndefined();
    expect(init.method ?? 'GET').toBe('GET');
  });

  it('antwortet GitHub mit einem Fehler, bleibt der letzte Stand', async () => {
    t = await createTestApp({ config: { projectDir: tmpDir() } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"message":"API rate limit exceeded"}', { status: 403 })));
    const log = silentLog();
    try {
      const updates = new UpdateService({ settings: t.ctx.settings, log, config: t.ctx.config, installed: '0.5.0' });
      await updates.check(true);
      expect((await updates.status()).checkedAt).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(log.warn).toHaveBeenCalled();
  });

  it('ELYSIUM_UPDATE_FEED gilt nur mit NODE_ENV=test oder development – nicht, wenn NODE_ENV fehlt (CLI)', () => {
    const feed = path.join(tmpDir(), 'feed.json');
    const saved = { NODE_ENV: process.env.NODE_ENV, ELYSIUM_UPDATE_FEED: process.env.ELYSIUM_UPDATE_FEED };
    try {
      process.env.ELYSIUM_UPDATE_FEED = feed;
      const at = (nodeEnv: string | undefined) => {
        if (nodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = nodeEnv;
        const c = loadConfig();
        return { feed: c.updateFeed, testing: c.updateTesting };
      };
      expect(at('test')).toEqual({ feed, testing: true });
      expect(at('development')).toEqual({ feed, testing: true });
      expect(at(undefined)).toEqual({ feed: null, testing: false });
      expect(at('')).toEqual({ feed: null, testing: false });
      expect(at('production')).toEqual({ feed: null, testing: false });
      expect(at('staging')).toEqual({ feed: null, testing: false });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('ELYSIUM_UPDATE_FEED liest Releases aus einer Datei – nur zum Testen/Entwickeln', async () => {
    const feed = path.join(tmpDir(), 'feed.json');
    fs.writeFileSync(feed, JSON.stringify([release('v0.6.0')]));
    const fetch = vi.fn(async () => new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    try {
      t = await createTestApp({ config: { projectDir: tmpDir(), updateFeed: feed } });
      let updates = new UpdateService({ settings: t.ctx.settings, log: silentLog(), config: t.ctx.config, installed: '0.5.0' });
      await updates.check(true);
      expect((await updates.status()).latest?.version).toBe('0.6.0');
      expect(fetch).not.toHaveBeenCalled();

      // Ohne NODE_ENV=test/development (z. B. in der CLI ohne NODE_ENV) zählt die Datei nicht – auch wenn sie gesetzt ist
      updates = new UpdateService({ settings: t.ctx.settings, log: silentLog(), config: { ...t.ctx.config, updateTesting: false }, installed: '0.5.0' });
      await updates.check(true);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('liest geänderte Kerndateien gegen das Manifest der Installation', async () => {
    const projectDir = tmpDir();
    fs.mkdirSync(path.join(projectDir, '.elysium'));
    fs.writeFileSync(path.join(projectDir, 'a.txt'), 'geändert');
    fs.writeFileSync(
      path.join(projectDir, '.elysium', 'manifest.json'),
      JSON.stringify({ version: '0.5.0', createdAt: '2026-12-01T10:00:00Z', files: { 'a.txt': '0'.repeat(64) } }),
    );
    t = await createTestApp({ config: { projectDir } });
    const updates = new UpdateService({ settings: t.ctx.settings, log: silentLog(), config: t.ctx.config, fetchReleases: async () => [] });
    const status = await updates.status();
    expect(status.changedFiles).toEqual(['a.txt']);
    expect(status.hasManifest).toBe(true);
  });

  it('keptDir: wo die bisherigen Programmdateien bis zum nächsten Update liegen – im Projekt relativ, sonst absolut', async () => {
    const projectDir = tmpDir();
    t = await createTestApp({ config: { projectDir, dataDir: path.join(projectDir, 'daten') } });
    const inside = new UpdateService({ settings: t.ctx.settings, log: silentLog(), config: t.ctx.config, fetchReleases: async () => [] });
    expect((await inside.status()).keptDir).toBe('daten/updates/previous/');
    const elsewhere = tmpDir();
    const outside = new UpdateService({ settings: t.ctx.settings, log: silentLog(), config: { ...t.ctx.config, dataDir: elsewhere }, fetchReleases: async () => [] });
    expect((await outside.status()).keptDir).toBe(`${path.join(elsewhere, 'updates', 'previous')}/`);
    // Auch für die Oberfläche
    const res = await t.req({ method: 'GET', url: '/api/admin/update', cookie: t.token });
    expect(res.json().keptDir).toBe('daten/updates/previous/');
  });

  it('hasManifest: ohne .elysium/manifest.json weiß die Installation nicht, was ihre Programmdateien sind', async () => {
    t = await createTestApp({ config: { projectDir: tmpDir() } });
    const updates = new UpdateService({ settings: t.ctx.settings, log: silentLog(), config: t.ctx.config, fetchReleases: async () => [] });
    expect(await updates.status()).toMatchObject({ hasManifest: false, changedFiles: [] });
  });
});

/** Projektordner mit Manifest; `files` = Inhalt, den das Manifest erwartet (auf der Platte zunächst genau so) */
function projectWithManifest(files: Record<string, string>) {
  const projectDir = tmpDir();
  const hashes: Record<string, string> = {};
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(projectDir, name)), { recursive: true });
    fs.writeFileSync(path.join(projectDir, name), content);
    hashes[name] = crypto.createHash('sha256').update(content).digest('hex');
  }
  const manifest = path.join(projectDir, '.elysium', 'manifest.json');
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(manifest, JSON.stringify({ version: '0.5.0', createdAt: '2026-12-01T10:00:00Z', files: hashes }));
  return { projectDir, manifest };
}

describe('Geänderte Kerndateien', () => {
  it('werden nicht bei jeder Statusabfrage neu berechnet – erst bei neuem Manifest, nach einer Prüfung oder nach ein paar Minuten', async () => {
    const { projectDir, manifest } = projectWithManifest({ 'a.txt': 'original' });
    t = await createTestApp({ config: { projectDir } });
    const updates = new UpdateService({ settings: t.ctx.settings, log: silentLog(), config: t.ctx.config, fetchReleases: async () => [], installed: '0.5.0' });
    expect((await updates.status()).changedFiles).toEqual([]);

    // Ändert sich die Datei, bleibt der gemerkte Stand: zweimal hintereinander gefragt = einmal gerechnet
    fs.writeFileSync(path.join(projectDir, 'a.txt'), 'geändert');
    expect((await updates.status()).changedFiles).toEqual([]);

    // Neue Manifest-Datei (anderer Zeitstempel) → neu rechnen
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(manifest, later, later);
    expect((await updates.status()).changedFiles).toEqual(['a.txt']);

    // Nach einer Prüfung auf Knopfdruck → neu rechnen
    fs.writeFileSync(path.join(projectDir, 'a.txt'), 'original');
    expect((await updates.status()).changedFiles).toEqual(['a.txt']);
    await updates.check(true);
    expect((await updates.status()).changedFiles).toEqual([]);

    // Nach ein paar Minuten → neu rechnen
    fs.writeFileSync(path.join(projectDir, 'a.txt'), 'wieder geändert');
    expect((await updates.status()).changedFiles).toEqual([]);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60_000);
    try {
      expect((await updates.status()).changedFiles).toEqual(['a.txt']);
    } finally {
      clock.mockRestore();
    }
  });

  it('gleichzeitige Abfragen (mehrere offene Tabs) rechnen nur einmal', async () => {
    const { projectDir } = projectWithManifest({ 'a.txt': 'original' });
    t = await createTestApp({ config: { projectDir } });
    const updates = new UpdateService({ settings: t.ctx.settings, log: silentLog(), config: t.ctx.config, fetchReleases: async () => [], installed: '0.5.0' });
    const open = vi.spyOn(fs, 'createReadStream');
    try {
      await Promise.all([updates.status(), updates.status(), updates.status()]);
      await updates.status();
      expect(open.mock.calls.filter(([file]) => String(file).endsWith('a.txt'))).toHaveLength(1);
    } finally {
      open.mockRestore();
    }
  });

  it.skipIf(process.getuid?.() === 0)('eine unlesbare Kerndatei oder ein unlesbarer Ordner legt den Update-Reiter nicht lahm', async () => {
    const { projectDir } = projectWithManifest({ 'a.txt': 'original', 'b.txt': 'original', 'sub/c.txt': 'original' });
    fs.writeFileSync(path.join(projectDir, 'b.txt'), 'geändert');
    fs.chmodSync(path.join(projectDir, 'a.txt'), 0o000);
    fs.chmodSync(path.join(projectDir, 'sub'), 0o000);
    try {
      t = await createTestApp({ config: { projectDir }, fetchReleases: async () => [] });
      const res = await t.req({ method: 'GET', url: '/api/admin/update', cookie: t.token });
      expect(res.statusCode).toBe(200);
      expect((res.json() as UpdateStatus).changedFiles).toEqual(['b.txt']);
    } finally {
      fs.chmodSync(path.join(projectDir, 'sub'), 0o755);
      fs.chmodSync(path.join(projectDir, 'a.txt'), 0o644);
    }
  });
});

describe('Gründe gegen ein Ein-Klick-Update', () => {
  /** Ein Git-Checkout des Quelltexts von Elysium CMS: .git und der Installer, den kein Release-Paket enthält */
  const sourceCheckout = (projectDir: string) => {
    fs.writeFileSync(path.join(projectDir, '.git'), 'gitdir: /irgendwo\n');
    fs.mkdirSync(path.join(projectDir, 'packages', 'create-elysium-cms'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'packages', 'create-elysium-cms', 'package.json'), '{}');
  };

  it('ohne Wächter: no-launcher; Git-Checkout des Quelltexts: git', async () => {
    const projectDir = tmpDir();
    sourceCheckout(projectDir);
    t = await createTestApp({ config: { projectDir }, fetchReleases: async () => [] });
    const status = (await t.req({ method: 'GET', url: '/api/admin/update', cookie: t.token })).json() as UpdateStatus;
    expect(status.blockers).toContain('no-launcher');
    expect(status.blockers).toContain('git');
    expect(status.blockers).not.toContain('check-disabled');
  });

  it('im Docker-Container: nur dieser eine Grund', async () => {
    const before = process.env.ELYSIUM_DOCKER;
    process.env.ELYSIUM_DOCKER = '1';
    try {
      const projectDir = tmpDir();
      fs.writeFileSync(path.join(projectDir, '.git'), 'gitdir: /irgendwo\n');
      t = await createTestApp({ config: { projectDir }, fetchReleases: async () => [] });
      const status = (await t.req({ method: 'GET', url: '/api/admin/update', cookie: t.token })).json() as UpdateStatus;
      expect(status.blockers).toEqual(['docker']);
    } finally {
      if (before === undefined) delete process.env.ELYSIUM_DOCKER;
      else process.env.ELYSIUM_DOCKER = before;
    }
  });

  it('eine Installation im eigenen Git-Ordner lässt sich mit einem Klick aktualisieren', async () => {
    // Wer seine Installation selbst unter Git stellt (z. B. um eigene Extensions zu versionieren), hat keinen Klon
    // von Elysium CMS: „git pull“ wäre für ihn der falsche Rat
    for (const git of ['file', 'dir'] as const) {
      const projectDir = tmpDir();
      if (git === 'file') fs.writeFileSync(path.join(projectDir, '.git'), 'gitdir: /irgendwo\n');
      else fs.mkdirSync(path.join(projectDir, '.git'));
      fs.mkdirSync(path.join(projectDir, 'extensions', 'meine'), { recursive: true });
      t = await createTestApp({ config: { projectDir, launcher: true }, fetchReleases: async () => [] });
      const status = (await t.req({ method: 'GET', url: '/api/admin/update', cookie: t.token })).json() as UpdateStatus;
      expect(status.blockers).toEqual([]);
      await t.close();
    }
  });

  it('Wächter vor 0.9 (ohne ELYSIUM_LAUNCHER_VERSION) wird erkannt', () => {
    const saved = { ELYSIUM_LAUNCHER: process.env.ELYSIUM_LAUNCHER, ELYSIUM_LAUNCHER_VERSION: process.env.ELYSIUM_LAUNCHER_VERSION };
    const at = (launcher: string | undefined, version: string | undefined) => {
      for (const [key, value] of Object.entries({ ELYSIUM_LAUNCHER: launcher, ELYSIUM_LAUNCHER_VERSION: version })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      const c = loadConfig();
      return { launcher: c.launcher, outdated: c.launcherOutdated };
    };
    try {
      // So startet der Wächter von 0.8 den Server: nur ELYSIUM_LAUNCHER=1
      expect(at('1', undefined)).toEqual({ launcher: true, outdated: true });
      expect(at('1', '2')).toEqual({ launcher: true, outdated: false });
      expect(at('1', '3')).toEqual({ launcher: true, outdated: false });
      expect(at('1', 'kaputt')).toEqual({ launcher: true, outdated: true });
      // Ohne Wächter gibt es auch keinen veralteten
      expect(at(undefined, undefined)).toEqual({ launcher: false, outdated: false });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('Wächter vor 0.9: Update mit einem Klick bleibt möglich, der Stand empfiehlt einen Neustart', async () => {
    t = await createTestApp({ config: { projectDir: tmpDir(), launcher: true, launcherOutdated: true }, fetchReleases: async () => [] });
    const status = (await t.req({ method: 'GET', url: '/api/admin/update', cookie: t.token })).json() as UpdateStatus;
    expect(status.blockers).toEqual([]);
    expect(status.launcherOutdated).toBe(true);
    await t.close();
    t = await createTestApp({ config: { projectDir: tmpDir(), launcher: true }, fetchReleases: async () => [] });
    expect(((await t.req({ method: 'GET', url: '/api/admin/update', cookie: t.token })).json() as UpdateStatus).launcherOutdated).toBe(false);
  });

  it('mit Wächter und ohne .git: keiner dieser beiden Gründe', async () => {
    t = await createTestApp({ config: { projectDir: tmpDir(), launcher: true }, fetchReleases: async () => [] });
    const status = (await t.req({ method: 'GET', url: '/api/admin/update', cookie: t.token })).json() as UpdateStatus;
    expect(status.blockers).not.toContain('no-launcher');
    expect(status.blockers).not.toContain('git');
    expect(status.blockers).not.toContain('readonly');
  });
});

describe('Update-API', () => {
  it('Status, Prüfen auf Knopfdruck und Hinweis für die Seitenleiste', async () => {
    const fetchReleases = vi.fn(async () => [release('v99.0.0')]);
    t = await createTestApp({ config: { projectDir: tmpDir() }, fetchReleases });

    let status = (await t.req({ method: 'GET', url: '/api/admin/update', cookie: t.token })).json() as UpdateStatus;
    expect(status.latest).toBeNull();
    expect(status.checkedAt).toBeNull();
    expect((status as UpdateStatus & { rollbackBackup: unknown }).rollbackBackup).toBeNull(); // nichts aufbewahrt
    expect(fetchReleases).not.toHaveBeenCalled(); // Lesen fragt nicht nach außen

    const res = await t.req({ method: 'POST', url: '/api/admin/update/check', cookie: t.token });
    expect(res.statusCode).toBe(200);
    status = res.json() as UpdateStatus;
    expect(status.latest?.version).toBe('99.0.0');
    expect(fetchReleases).toHaveBeenCalledTimes(1);

    expect((await t.req({ method: 'GET', url: '/api/admin/update/badge', cookie: t.token })).json()).toEqual({ available: true, version: '99.0.0' });
  });

  it('Redakteure ohne settings.manage sehen nichts', async () => {
    t = await createTestApp({ config: { projectDir: tmpDir() }, fetchReleases: async () => [release('v99.0.0')] });
    await t.ctx.updates.check(true);
    const roleRes = await t.req({ method: 'POST', url: '/api/admin/roles', cookie: t.token, payload: { name: 'Nur schreiben', permissions: ['pages.view', 'pages.edit'], pageMounts: [] } });
    expect(roleRes.statusCode).toBe(200);
    const role = (roleRes.json() as { id: number }).id;
    const userRes = await t.req({ method: 'POST', url: '/api/admin/users', cookie: t.token, payload: { name: 'Eva Editor', email: 'eva@example.com', password: 'auch-geheim-456', roleIds: [role] } });
    expect(userRes.statusCode).toBe(200);
    const eva = await t.login('eva@example.com', 'auch-geheim-456');

    expect((await t.req({ method: 'GET', url: '/api/admin/update', cookie: eva })).statusCode).toBe(403);
    expect((await t.req({ method: 'POST', url: '/api/admin/update/check', cookie: eva })).statusCode).toBe(403);
    expect((await t.req({ method: 'GET', url: '/api/admin/update/badge', cookie: eva })).json()).toEqual({ available: false, version: null });
    expect((await t.req({ method: 'GET', url: '/api/admin/update/badge' })).statusCode).toBe(401);
  });
});

describe('Rückkehr mit MySQL/MariaDB', () => {
  it('bietet Versionen bis 0.9 nicht an – sie kennen nur SQLite und zeigten alte Inhalte', async () => {
    t = await createTestApp();
    const kept = path.join(t.ctx.config.dataDir, 'updates', 'previous');
    fs.mkdirSync(kept, { recursive: true });
    const offered = (version: string, database: object | undefined) => {
      fs.writeFileSync(path.join(kept, '.version'), version);
      t!.ctx.config.database = database as never;
      return t!.ctx.updates.previous();
    };
    expect(offered('0.9.1-beta', undefined)).toBe('0.9.1-beta');
    expect(offered('0.9.1-beta', { url: 'mysql://x' })).toBeNull();
    expect(offered('0.10.0-beta', { url: 'mysql://x' })).toBe('0.10.0-beta');
  });
});

describe('Ergebnis des Wächters ins Protokoll', () => {
  /** Dienst mit Protokoll-Attrappe; `result.json` legt der Wächter in `<Datenordner>/updates/` ab */
  async function withAudit() {
    t = await createTestApp({ config: { projectDir: tmpDir() } });
    const audit = vi.fn();
    const updates = new UpdateService({ settings: t.ctx.settings, log: silentLog(), config: t.ctx.config, fetchReleases: async () => [], installed: '0.5.1', audit });
    const resultFile = path.join(t.ctx.config.dataDir, 'updates', 'result.json');
    const writeResult = () => {
      fs.mkdirSync(path.dirname(resultFile), { recursive: true });
      fs.writeFileSync(resultFile, JSON.stringify({ ok: true, version: '0.5.1', at: '2026-12-06T14:30:59.724Z' }));
    };
    return { updates, audit, writeResult };
  }

  it('was eine Statusabfrage als Ergebnis zeigt, steht auch im Protokoll – auch wenn es erst während der Abfrage erscheint', async () => {
    const { updates, audit, writeResult } = await withAudit();
    // Der Wächter schreibt result.json, während die Abfrage noch läuft (hier: beim Blick auf den Fortschritt)
    let written = false;
    updates.setProgressSource(() => {
      if (!written) writeResult();
      written = true;
      return null;
    });
    const status = await updates.status();
    if (status.lastResult) expect(audit).toHaveBeenCalledWith(null, 'system.update', 'Update auf Version 0.5.1 abgeschlossen');
    // Danach genau ein Eintrag, egal wie oft gefragt wird
    await updates.status();
    await updates.status();
    expect(audit).toHaveBeenCalledTimes(1);
    updates.close();
  });

  it('holt eine eigene .gitignore zurück, die ein älterer Wächter beim Update ersetzt hat (Update von 0.8)', async () => {
    const { updates, writeResult } = await withAudit();
    const root = t!.ctx.config.projectDir;
    const kept = path.join(t!.ctx.config.dataDir, 'updates', 'previous');
    fs.mkdirSync(kept, { recursive: true });
    fs.writeFileSync(path.join(kept, '.version'), '0.5.0');
    fs.writeFileSync(path.join(kept, '.gitignore'), 'node_modules\nsecrets/\n!admin/dist/\n');
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules\ndist/\n');
    writeResult();
    updates.report();
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('node_modules\nsecrets/\n!admin/dist/\n');
    // Nur einmal: Wer sie danach selbst ändert, behält seine Fassung
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules\n');
    updates.report();
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('node_modules\n');
    updates.close();
  });

  it('die eigene .gitignore kommt nur einmal zurück – auch nicht noch einmal, nachdem eine Sicherung zurückgespielt wurde', async () => {
    const { updates, writeResult } = await withAudit();
    const root = t!.ctx.config.projectDir;
    const kept = path.join(t!.ctx.config.dataDir, 'updates', 'previous');
    fs.mkdirSync(kept, { recursive: true });
    fs.writeFileSync(path.join(kept, '.gitignore'), 'node_modules\nsecrets/\n');
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules\n');
    writeResult();
    updates.report();
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('node_modules\nsecrets/\n');
    // Die aufbewahrte Kopie ist verbraucht
    expect(fs.existsSync(path.join(kept, '.gitignore'))).toBe(false);
    // Eine zurückgespielte Sicherung vergisst, dass das Ergebnis schon gemeldet war – die .gitignore bleibt trotzdem
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules\nsecrets/\nnoch-mehr/\n');
    t!.ctx.settings.set('updates.reported', null);
    updates.report();
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('node_modules\nsecrets/\nnoch-mehr/\n');
    updates.close();
  });

  it('eine unveränderte mitgelieferte .gitignore der alten Version ersetzt die neue nicht', async () => {
    // So lag sie im Release-Paket von 0.7 und 0.8 – nie vom Nutzer geändert
    const shipped08 = ['node_modules/', 'dist/', 'data/', '*.sqlite', '*.sqlite-*', '.DS_Store', '.env', '.env.*', 'coverage/', '*.tgz', 'extensions/.papierkorb/', '', '# Editor- und Werkzeug-Ordner', '.idea/', '.vscode/', '.claude/', 'graphify-out/', 'docs/superpowers/', ''].join('\n');
    for (const via of ['bekannt', 'manifest'] as const) {
      const { updates, writeResult } = await withAudit();
      const root = t!.ctx.config.projectDir;
      const kept = path.join(t!.ctx.config.dataDir, 'updates', 'previous');
      fs.mkdirSync(kept, { recursive: true });
      const old = via === 'bekannt' ? shipped08 : 'node_modules/\nselbst gebaut, aber so mitgeliefert\n';
      fs.writeFileSync(path.join(kept, '.gitignore'), old);
      if (via === 'manifest') {
        // Das Manifest der alten Installation nennt genau diesen Inhalt
        fs.mkdirSync(path.join(kept, '.elysium'), { recursive: true });
        const hash = crypto.createHash('sha256').update(old).digest('hex');
        fs.writeFileSync(path.join(kept, '.elysium', 'manifest.json'), JSON.stringify({ version: '0.5.0', createdAt: '2026-01-01T00:00:00Z', files: { '.gitignore': hash } }));
      }
      fs.writeFileSync(path.join(root, '.gitignore'), 'neu mitgeliefert\n');
      writeResult();
      updates.report();
      expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), via).toBe('neu mitgeliefert\n');
      expect(fs.existsSync(path.join(kept, '.gitignore'))).toBe(false);
      updates.close();
      await t!.close();
      t = undefined;
    }
  });

  it('nach einer Rückkehr oder einem gescheiterten Update bleibt die .gitignore, wie sie ist', async () => {
    const { updates } = await withAudit();
    const root = t!.ctx.config.projectDir;
    const kept = path.join(t!.ctx.config.dataDir, 'updates', 'previous');
    fs.mkdirSync(kept, { recursive: true });
    fs.writeFileSync(path.join(kept, '.gitignore'), 'alt\n');
    fs.writeFileSync(path.join(root, '.gitignore'), 'neu\n');
    fs.writeFileSync(path.join(t!.ctx.config.dataDir, 'updates', 'result.json'), JSON.stringify({ ok: false, version: '0.5.1', at: '2026-12-06T14:30:59.724Z' }));
    updates.report();
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('neu\n');
    updates.close();
  });

  it('meldet ein Ergebnis auch ohne Statusabfrage – kurz nach dem Start von selbst', async () => {
    const { updates, audit, writeResult } = await withAudit();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      updates.report(); // beim Start: Der Wächter hat result.json noch nicht geschrieben
      updates.start();
      writeResult(); // … das tut er erst, wenn die neue Version antwortet
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(audit).toHaveBeenCalledWith(null, 'system.update', 'Update auf Version 0.5.1 abgeschlossen');
      updates.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
