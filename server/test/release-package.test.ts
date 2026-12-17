import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ROOT_DIR } from '../src/config';
import { verifyManifestSignature } from '../src/core/update-files';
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
      // Die Prüfsumme des Archivs steht im (signierten) Manifest – so lässt es sich vor dem Entpacken prüfen
      expect((manifest as unknown as { archive: unknown }).archive).toEqual({ name, sha256: sha256(fs.readFileSync(tarball)) });
      execFileSync('tar', ['-xzf', tarball, '-C', unpacked]);
      const root = path.join(unpacked, `elysium-cms-${APP_VERSION}`);
      for (const [file, hash] of Object.entries(manifest.files)) expect(sha256(fs.readFileSync(path.join(root, file)))).toBe(hash);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
      fs.rmSync(unpacked, { recursive: true, force: true });
    }
  }, 120_000);

  describe('Signieren', () => {
    const script = (name: string) => path.join(ROOT_DIR, 'scripts', name);
    const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-sign-'));
    /** Wegwerf-Schlüssel nur für den Test */
    const pair = () => {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      return { pub: publicKey.export({ type: 'spki', format: 'pem' }).toString(), priv: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
    };
    const runScript = (name: string, args: string[], env: NodeJS.ProcessEnv = {}) => {
      try {
        execFileSync('node', [script(name), ...args], { cwd: ROOT_DIR, env: { ...process.env, ELYSIUM_RELEASE_SIGNING_KEY: '', ...env }, stdio: 'pipe' });
        return 0;
      } catch (err) {
        return (err as { status?: number }).status ?? 1;
      }
    };

    it('sign-release signiert manifest.json mit dem Schlüssel aus der Umgebung – passend zum öffentlichen Schlüssel', () => {
      const dir = temp();
      try {
        const { pub, priv } = pair();
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ version: '1.0.0', createdAt: 'x', files: {} }));
        fs.writeFileSync(path.join(dir, 'key.pub'), pub);
        expect(runScript('sign-release.mjs', [dir, '--public', path.join(dir, 'key.pub')], { ELYSIUM_RELEASE_SIGNING_KEY: priv })).toBe(0);
        const sig = fs.readFileSync(path.join(dir, 'manifest.json.sig'), 'utf8');
        expect(() => verifyManifestSignature(fs.readFileSync(path.join(dir, 'manifest.json')), sig, pub)).not.toThrow();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('sign-release bricht ab: ohne Schlüssel, mit einem Schlüssel, der nicht zum öffentlichen passt, oder ohne öffentlichen Schlüssel', () => {
      const dir = temp();
      try {
        const { pub } = pair();
        const other = pair();
        fs.writeFileSync(path.join(dir, 'manifest.json'), '{}');
        fs.writeFileSync(path.join(dir, 'key.pub'), pub);
        const pubArg = ['--public', path.join(dir, 'key.pub')];
        expect(runScript('sign-release.mjs', [dir, ...pubArg])).not.toBe(0);
        expect(runScript('sign-release.mjs', [dir, ...pubArg], { ELYSIUM_RELEASE_SIGNING_KEY: other.priv })).not.toBe(0);
        expect(runScript('sign-release.mjs', [dir, '--public', path.join(dir, 'fehlt.pub')], { ELYSIUM_RELEASE_SIGNING_KEY: other.priv })).not.toBe(0);
        expect(fs.existsSync(path.join(dir, 'manifest.json.sig'))).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('release-key erzeugt ein Schlüsselpaar: privat nur für den Besitzer lesbar und nie im Repository', () => {
      const dir = temp();
      try {
        const priv = path.join(dir, 'geheim', 'elysium-release.key');
        const pub = path.join(dir, 'release-signing-key.pub');
        expect(runScript('release-key.mjs', [priv, '--public', pub])).toBe(0);
        const privateKey = crypto.createPrivateKey(fs.readFileSync(priv, 'utf8'));
        const publicKey = crypto.createPublicKey(fs.readFileSync(pub, 'utf8'));
        expect(privateKey.asymmetricKeyType).toBe('ed25519');
        expect(publicKey.asymmetricKeyType).toBe('ed25519');
        expect(crypto.verify(null, Buffer.from('x'), publicKey, crypto.sign(null, Buffer.from('x'), privateKey))).toBe(true);
        if (process.platform !== 'win32') expect(fs.statSync(priv).mode & 0o777).toBe(0o600);
        // Vorhandenes wird nie überschrieben
        const before = fs.readFileSync(priv, 'utf8');
        expect(runScript('release-key.mjs', [priv, '--public', pub])).not.toBe(0);
        expect(fs.readFileSync(priv, 'utf8')).toBe(before);
        // Im Repository legt es keinen privaten Schlüssel ab
        const inside = path.join(ROOT_DIR, 'release-test-darf-nicht.key');
        expect(runScript('release-key.mjs', [inside, '--public', path.join(dir, 'zwei.pub')])).not.toBe(0);
        expect(fs.existsSync(inside)).toBe(false);
        expect(fs.existsSync(path.join(dir, 'zwei.pub'))).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
