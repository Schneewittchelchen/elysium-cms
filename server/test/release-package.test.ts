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
        expect(runScript('sign-release.mjs', [dir, '--public', path.join(dir, 'key.pub'), '--previous', 'none'], { ELYSIUM_RELEASE_SIGNING_KEY: priv })).toBe(0);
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
        const pubArg = ['--public', path.join(dir, 'key.pub'), '--previous', 'none'];
        expect(runScript('sign-release.mjs', [dir, ...pubArg])).not.toBe(0);
        expect(runScript('sign-release.mjs', [dir, ...pubArg], { ELYSIUM_RELEASE_SIGNING_KEY: other.priv })).not.toBe(0);
        expect(runScript('sign-release.mjs', [dir, '--public', path.join(dir, 'fehlt.pub'), '--previous', 'none'], { ELYSIUM_RELEASE_SIGNING_KEY: other.priv })).not.toBe(0);
        expect(fs.existsSync(path.join(dir, 'manifest.json.sig'))).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    /**
     * Wegwerf-Repository mit Releases: je Eintrag ein Commit mit dieser Version in package.json und – falls angegeben –
     * diesem öffentlichen Schlüssel (`null`: ohne, wie bis 0.8), getaggt mit `v<Version>`; `tag: false` lässt den Tag
     * weg (der Stand, der gerade veröffentlicht wird). Gibt den Ordner zurück.
     */
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: cwd } }).toString();
    const releases = (dir: string, list: { version: string; pub: string | null; tag?: boolean }[]) => {
      const repo = path.join(dir, 'repo');
      fs.mkdirSync(path.join(repo, 'server'), { recursive: true });
      git(repo, 'init', '-q');
      git(repo, 'config', 'user.email', 'test@example.com');
      git(repo, 'config', 'user.name', 'Test');
      git(repo, 'config', 'commit.gpgsign', 'false');
      git(repo, 'config', 'tag.gpgsign', 'false');
      for (const r of list) {
        fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'elysium-cms', version: r.version }));
        const keyFile = path.join(repo, 'server', 'release-signing-key.pub');
        if (r.pub === null) fs.rmSync(keyFile, { force: true });
        else fs.writeFileSync(keyFile, r.pub);
        git(repo, 'add', '-A');
        git(repo, 'commit', '-q', '--allow-empty', '-m', r.version);
        if (r.tag !== false) git(repo, 'tag', `v${r.version}`);
      }
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ version: list.at(-1)!.version, createdAt: 'x', files: {} }));
      return repo;
    };
    const signIn = (dir: string, repo: string, priv: string, extra: string[] = []) => {
      fs.rmSync(path.join(dir, 'manifest.json.sig'), { force: true });
      return runScript('sign-release.mjs', [dir, '--repo', repo, ...extra], { ELYSIUM_RELEASE_SIGNING_KEY: priv });
    };
    const signedWith = (dir: string, pub: string) => {
      try {
        verifyManifestSignature(fs.readFileSync(path.join(dir, 'manifest.json')), fs.readFileSync(path.join(dir, 'manifest.json.sig'), 'utf8'), pub);
        return true;
      } catch {
        return false;
      }
    };

    it('sign-release prüft gegen den Schlüssel des vorigen Releases: ein Schlüsselwechsel wird noch mit dem alten signiert', () => {
      const dir = temp();
      try {
        const old = pair();
        const next = pair();
        // 1.0.0 kennt den alten Schlüssel, 1.1.0 bringt den neuen mit
        const repo = releases(dir, [
          { version: '1.0.0', pub: old.pub },
          { version: '1.1.0', pub: next.pub, tag: false },
        ]);
        // Mit dem alten signiert: Installationen von 1.0.0 nehmen es an
        expect(signIn(dir, repo, old.priv)).toBe(0);
        expect(signedWith(dir, old.pub)).toBe(true);
        // Mit dem neuen signiert: 1.0.0 würde es ablehnen – abgebrochen, keine Signatur
        expect(signIn(dir, repo, next.priv)).not.toBe(0);
        expect(fs.existsSync(path.join(dir, 'manifest.json.sig'))).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('sign-release ohne Schlüsselwechsel: passt nur der bisherige Schlüssel', () => {
      const dir = temp();
      try {
        const key = pair();
        const other = pair();
        const repo = releases(dir, [
          { version: '1.0.0', pub: key.pub },
          { version: '1.0.1', pub: key.pub, tag: false },
        ]);
        expect(signIn(dir, repo, key.priv)).toBe(0);
        expect(signedWith(dir, key.pub)).toBe(true);
        expect(signIn(dir, repo, other.priv)).not.toBe(0);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('sign-release: Hat das vorige Release noch keinen Schlüssel (bis 0.8), zählt der mitgelieferte', () => {
      const dir = temp();
      try {
        const key = pair();
        const other = pair();
        const repo = releases(dir, [
          { version: '0.8.0-beta', pub: null },
          { version: '0.9.0-beta', pub: key.pub, tag: false },
        ]);
        expect(signIn(dir, repo, key.priv)).toBe(0);
        expect(signedWith(dir, key.pub)).toBe(true);
        expect(signIn(dir, repo, other.priv)).not.toBe(0);
        // Ganz ohne Schlüssel im Release, das veröffentlicht wird: abgebrochen
        fs.rmSync(path.join(repo, 'server', 'release-signing-key.pub'));
        expect(signIn(dir, repo, key.priv)).not.toBe(0);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('sign-release nimmt als vorige die höchste kleinere Version (nach SemVer, Betas davor), nicht den letzten Tag', () => {
      const dir = temp();
      try {
        const beta = pair();
        const stable = pair();
        const later = pair();
        const current = pair();
        // v1.0.0-beta < v1.0.0 < 1.1.0 (wird veröffentlicht) < v2.0.0 (etwa von einem anderen Zweig, zuletzt getaggt)
        const repo = releases(dir, [
          { version: '1.0.0', pub: stable.pub },
          { version: '1.0.0-beta', pub: beta.pub },
          { version: '2.0.0', pub: later.pub },
          { version: '1.1.0', pub: current.pub, tag: false },
        ]);
        expect(signIn(dir, repo, stable.priv)).toBe(0);
        for (const k of [beta, later, current]) expect(signIn(dir, repo, k.priv)).not.toBe(0);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('sign-release bricht in einem flachen Klon ab (ohne Tags ließe sich das vorige Release nicht finden)', () => {
      const dir = temp();
      try {
        const key = pair();
        const repo = releases(dir, [
          { version: '1.0.0', pub: key.pub },
          { version: '1.0.1', pub: key.pub, tag: false },
        ]);
        const shallow = path.join(dir, 'flach');
        git(dir, 'clone', '-q', '--depth', '1', pathToFileURL(repo).href, shallow);
        expect(signIn(dir, shallow, key.priv)).not.toBe(0);
        // Ausdrücklich ohne vorige Version (etwa nach einem verlorenen Schlüssel) geht es auch dort
        expect(signIn(dir, shallow, key.priv, ['--previous', 'none'])).toBe(0);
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
