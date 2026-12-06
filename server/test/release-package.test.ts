import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ROOT_DIR } from '../src/config';
import { APP_VERSION } from '../src/lib/version';

/** Release-Paket: Dateiliste, bereinigte package.json, Tarball mit Manifest und Prüfsumme. */
const sha256 = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');
const load = async () => (await import(pathToFileURL(path.join(ROOT_DIR, 'scripts', 'release-files.mjs')).href)) as {
  releaseFiles: (dir: string) => string[];
  cleanPackageJson: (pkg: object) => object;
};

describe('Release-Paket', () => {
  it('releaseFiles lässt Daten, Installer und Geheimnisse weg', async () => {
    const { releaseFiles } = await load();
    const files = releaseFiles(ROOT_DIR);
    expect(files).toContain('server/src/index.ts');
    for (const f of files) {
      expect(f.startsWith('data/')).toBe(false);
      expect(f.startsWith('packages/')).toBe(false);
      expect(f.startsWith('.env')).toBe(false);
      expect(f.endsWith('.sqlite')).toBe(false);
      // Interne Pläne und Entwürfe der Entwicklung
      expect(f.startsWith('docs/superpowers/')).toBe(false);
    }
    // Die übrige Dokumentation bleibt
    expect(files).toContain('docs/referenz.md');
  });

  it('cleanPackageJson bereinigt die package.json für Installationen', async () => {
    const { cleanPackageJson } = await load();
    expect(
      cleanPackageJson({ name: 'x', bin: {}, repository: {}, dependencies: { '@clack/prompts': '1' }, scripts: { 'pack:installer': 'x', dev: 'y' } }),
    ).toEqual({ name: 'x', private: true, scripts: { dev: 'y' } });
  });

  it('build-release schreibt Tarball, Manifest und Prüfsumme', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-release-'));
    const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-unpacked-'));
    try {
      execFileSync('node', [path.join(ROOT_DIR, 'scripts', 'build-release.mjs'), out], { cwd: ROOT_DIR, env: { ...process.env, ELYSIUM_SKIP_ADMIN_BUILD: '1' }, stdio: 'pipe' });
      const name = `elysium-cms-${APP_VERSION}.tar.gz`;
      const tarball = path.join(out, name);
      expect(fs.existsSync(tarball)).toBe(true);
      expect(fs.readFileSync(`${tarball}.sha256`, 'utf8').trim()).toBe(`${sha256(fs.readFileSync(tarball))}  ${name}`);
      const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')) as { version: string; createdAt: string; files: Record<string, string> };
      expect(manifest.version).toBe(APP_VERSION);
      expect(manifest.files['server/src/index.ts']).toBeTruthy();
      expect(manifest.files['package.json']).toBeTruthy();
      expect(manifest.files['.elysium/manifest.json']).toBeUndefined();
      execFileSync('tar', ['-xzf', tarball, '-C', unpacked]);
      const root = path.join(unpacked, `elysium-cms-${APP_VERSION}`);
      for (const [file, hash] of Object.entries(manifest.files)) expect(sha256(fs.readFileSync(path.join(root, file)))).toBe(hash);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
      fs.rmSync(unpacked, { recursive: true, force: true });
    }
  }, 120_000);
});
