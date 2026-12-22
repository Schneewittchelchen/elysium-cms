import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT_DIR } from '../src/config';
import { changedCoreFiles, readManifest } from '../src/core/update-files';
import { APP_VERSION } from '../src/lib/version';

/**
 * Installer (`packages/create-elysium-cms`): installiert standardmäßig das neueste geprüfte Release-Paket und legt
 * dessen Manifest nach `.elysium/manifest.json`; `--from-source` kopiert wie bisher den Stand, aus dem er läuft.
 *
 * Die Releases kommen aus einer lokalen Liste (`ELYSIUM_UPDATE_FEED`) mit `file://`-Adressen – kein Netz.
 * `ELYSIUM_INSTALLER_SKIP_NPM=1` lässt die npm-Schritte (Abhängigkeiten, Oberfläche bauen, Datenbank) aus und nennt
 * nur, was gelaufen wäre: Ein echtes `npm install` pro Testfall wäre langsam und bräuchte Netz.
 */

const INSTALLER = path.join(ROOT_DIR, 'packages', 'create-elysium-cms', 'index.mjs');
const sha256 = (data: Buffer | string) => crypto.createHash('sha256').update(data).digest('hex');

type ReleaseModule = {
  pickRelease: (raw: unknown[], opts?: { feed?: boolean }) => { version: string } | null;
  allowedDownloadUrl: (url: string) => URL | null;
  extractRelease: (tarball: string, intoDir: string, expectedRoot: string) => Promise<string>;
  verifyChecksum: (tarball: string, line: string) => Promise<void>;
  feedFile: (env: Record<string, string | undefined>) => string | null;
  releaseKey: (feed: string | null, env: Record<string, string | undefined>) => string | null;
  installRelease: (target: string, opts: { feed: string | null; publicKey?: string }) => Promise<{ version: string }>;
};
const loadModule = async () => (await import(pathToFileURL(path.join(ROOT_DIR, 'packages', 'create-elysium-cms', 'release.mjs')).href)) as ReleaseModule;

let work: string;
beforeAll(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-installer-'));
});
afterAll(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

const keyFile = () => {
  const file = path.join(work, 'schluessel.pub');
  fs.writeFileSync(file, PUBLIC_KEY);
  return file;
};

let counter = 0;
const fresh = (name: string) => fs.mkdtempSync(path.join(work, `${name}-${++counter}-`));

function writeConfig(dir: string, extra: Record<string, unknown> = {}) {
  const file = path.join(dir, 'install.json');
  fs.writeFileSync(
    file,
    JSON.stringify({ site: { name: 'Test' }, port: 4999, admin: { name: 'Ada', email: 'ada@example.com', password: 'ein-langes-passwort' }, demoContent: false, ...extra }),
  );
  return file;
}

/** Startet den Installer unbeaufsichtigt; gibt Exit-Code, Ausgabe und Zielordner zurück */
function install(extraArgs: string[], env: Record<string, string> = {}, config: Record<string, unknown> = {}, prepare?: (dir: string) => void) {
  const dir = fresh('run');
  const target = path.join(dir, 'site');
  prepare?.(dir);
  const base = { ...process.env };
  delete base.ELYSIUM_UPDATE_FEED;
  const res = spawnSync('node', [INSTALLER, target, '--config', writeConfig(dir, config), '--no-start', ...extraArgs], {
    cwd: dir,
    env: { ...base, NODE_ENV: 'test', ELYSIUM_INSTALLER_SKIP_NPM: '1', ELYSIUM_UPDATE_PUBLIC_KEY: keyFile(), ...env },
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { status: res.status, output: `${res.stdout}\n${res.stderr}`, target };
}

/** Schlüssel nur für diese Tests – der echte private Schlüssel liegt nie im Repo */
const keys = crypto.generateKeyPairSync('ed25519');
const PUBLIC_KEY = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const sign = (dir: string, key = keys.privateKey) =>
  fs.writeFileSync(path.join(dir, 'manifest.json.sig'), `${crypto.sign(null, fs.readFileSync(path.join(dir, 'manifest.json')), key).toString('base64')}\n`);

type FakeFile = Record<string, string>;
/**
 * Baut ein kleines Release-Paket wie `build-release.mjs` (Wurzelordner, Manifest, Prüfsumme) – schnell und mit
 * frei wählbarem Inhalt. Gibt den Ordner mit den drei Dateien zurück.
 */
function fakePackage(version: string, files: FakeFile, { tamper = false } = {}) {
  const out = fresh(`pkg-${version}`);
  const stage = fresh('stage');
  const root = `elysium-cms-${version}`;
  const manifest: Record<string, string> = {};
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(stage, root, file)), { recursive: true });
    fs.writeFileSync(path.join(stage, root, file), content);
    manifest[file] = sha256(content);
  }
  const tarball = path.join(out, `${root}.tar.gz`);
  execFileSync('tar', ['-czf', tarball, '-C', stage, root], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const archive = { name: `${root}.tar.gz`, sha256: sha256(fs.readFileSync(tarball)) };
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ version, createdAt: new Date().toISOString(), archive, files: manifest }));
  sign(out);
  const hash = tamper ? '0'.repeat(64) : sha256(fs.readFileSync(tarball));
  fs.writeFileSync(`${tarball}.sha256`, `${hash}  ${root}.tar.gz\n`);
  return out;
}

const pkgJson = (version: string) => `${JSON.stringify({ name: 'elysium-cms', version, private: true, scripts: { start: 'node x' } }, null, 2)}\n`;

/** Ein Release-Eintrag wie von der GitHub-API, mit Adressen auf die Dateien in `dir` */
function release(version: string, dir: string | null, extra: Record<string, unknown> = {}) {
  const asset = (name: string) => ({ name, browser_download_url: dir ? pathToFileURL(path.join(dir, name)).href : `https://example.invalid/${name}` });
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: version.includes('-'),
    body: '',
    assets: [asset(`elysium-cms-${version}.tar.gz`), asset(`elysium-cms-${version}.tar.gz.sha256`), asset('manifest.json'), asset('manifest.json.sig')],
    ...extra,
  };
}

function writeFeed(releases: unknown[]) {
  const file = path.join(fresh('feed'), 'feed.json');
  fs.writeFileSync(file, JSON.stringify(releases));
  return file;
}

describe('Installer: Release-Paket', { timeout: 120_000 }, () => {
  it('--from-source kopiert den Stand des Repos und legt kein Manifest an', () => {
    const { status, output, target } = install(['--from-source']);
    expect(status, output).toBe(0);
    expect(fs.existsSync(path.join(target, 'server', 'src', 'index.ts'))).toBe(true);
    expect(fs.existsSync(path.join(target, '.elysium', 'manifest.json'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8')).name).toBe('site');
    expect(fs.readFileSync(path.join(target, '.env'), 'utf8')).toContain('PORT=4999');
  });

  it('--from-source aus einem Git-Repo: nur, was Git verwaltet – ohne Git keine .env-Dateien', () => {
    const template = fresh('template');
    for (const entry of ['server', 'admin', 'extensions', 'scripts', 'package.json', 'package-lock.json']) fs.cpSync(path.join(ROOT_DIR, entry), path.join(template, entry), { recursive: true, filter: (src) => !/node_modules|\/dist$|\/data$/.test(src) });
    const noGit = fresh('template-ohne-git');
    fs.cpSync(template, noGit, { recursive: true });
    fs.writeFileSync(path.join(template, '.gitignore'), 'node_modules/\n.env*\ngeheim.json\n');
    const git = (...args: string[]) => execFileSync('git', ['-C', template, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'Stand');
    // Lokale Reste eines Entwicklungsrechners: ignoriert oder nur noch nicht eingecheckt
    for (const dir of [template, noGit]) {
      fs.writeFileSync(path.join(dir, '.env.local'), 'SMTP_PASSWORD=geheim\n');
      fs.writeFileSync(path.join(dir, 'server', '.env.production'), 'SMTP_PASSWORD=geheim\n');
      fs.writeFileSync(path.join(dir, 'geheim.json'), '{}');
      fs.writeFileSync(path.join(dir, 'notizen.txt'), 'noch nicht eingecheckt');
    }

    const fromGit = install(['--from-source'], { ELYSIUM_TEMPLATE: template });
    expect(fromGit.status, fromGit.output).toBe(0);
    expect(fs.existsSync(path.join(fromGit.target, 'server', 'src', 'index.ts'))).toBe(true);
    for (const local of ['.env.local', 'server/.env.production', 'geheim.json', 'notizen.txt']) expect(fs.existsSync(path.join(fromGit.target, local)), local).toBe(false);
    // Die .env legt der Installer selbst an
    expect(fs.readFileSync(path.join(fromGit.target, '.env'), 'utf8')).toContain('PORT=4999');

    const withoutGit = install(['--from-source'], { ELYSIUM_TEMPLATE: noGit });
    expect(withoutGit.status, withoutGit.output).toBe(0);
    expect(fs.existsSync(path.join(withoutGit.target, 'server', 'src', 'index.ts'))).toBe(true);
    for (const local of ['.env.local', 'server/.env.production']) expect(fs.existsSync(path.join(withoutGit.target, local)), local).toBe(false);
  });

  it('installiert das Release-Paket aus der Liste und legt sein Manifest bei', () => {
    const out = fresh('release');
    execFileSync('node', [path.join(ROOT_DIR, 'scripts', 'build-release.mjs'), out], { cwd: ROOT_DIR, env: { ...process.env, ELYSIUM_SKIP_ADMIN_BUILD: '1' }, stdio: 'pipe' });
    sign(out);
    const { status, output, target } = install([], { ELYSIUM_UPDATE_FEED: writeFeed([release(APP_VERSION, out)]) });
    expect(status, output).toBe(0);
    const manifest = readManifest(path.join(target, '.elysium', 'manifest.json'));
    expect(manifest?.version).toBe(APP_VERSION);
    expect(fs.existsSync(path.join(target, 'server', 'src', 'index.ts'))).toBe(true);
    const pkg = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8')) as { name: string; version: string };
    expect(pkg.name).toBe('site');
    expect(pkg.version).toBe(APP_VERSION);
    expect(fs.readFileSync(path.join(target, '.env'), 'utf8')).toContain('PORT=4999');
    // Nichts vom Entpacken bleibt liegen
    expect(fs.readdirSync(target).filter((f) => f.startsWith('.elysium-'))).toEqual([]);
    // Lock-Datei vorhanden → npm ci; ohne gebaute Oberfläche (ELYSIUM_SKIP_ADMIN_BUILD) wird sie gebaut
    expect(output).toContain('npm ci');
    expect(output).toContain('npm run build');
    // Sichtbar, dass die Versionen nicht von GitHub kommen
    expect(output).toContain('Versionen aus der Datei');
    expect(output).toContain('statt von GitHub (ELYSIUM_UPDATE_FEED)');
    return changedCoreFiles(target, manifest).then((changed) => expect(changed).toEqual([]));
  });

  it('nimmt das neueste stabile Release und baut die Oberfläche nicht neu, wenn sie im Paket liegt', () => {
    const stable = fakePackage('0.6.0', { 'package.json': pkgJson('0.6.0'), 'admin/dist/index.html': '<!doctype html>', 'server/x.ts': 'x' });
    const beta = fakePackage('0.7.0-beta', { 'package.json': pkgJson('0.7.0-beta'), 'server/x.ts': 'beta' });
    const feed = writeFeed([
      release('0.7.0-beta', beta),
      release('0.6.0', stable),
      release('0.8.0', stable, { draft: true }),
      { ...release('0.9.0', stable), assets: [] },
    ]);
    const { status, output, target } = install([], { ELYSIUM_UPDATE_FEED: feed });
    expect(status, output).toBe(0);
    expect(readManifest(path.join(target, '.elysium', 'manifest.json'))?.version).toBe('0.6.0');
    expect(fs.readFileSync(path.join(target, 'server', 'x.ts'), 'utf8')).toBe('x');
    expect(output).not.toContain('npm run build');
    expect(output).toContain('npm install'); // ohne Lock-Datei
  });

  it('fällt auf den mitgelieferten Stand zurück, wenn die Prüfsumme nicht stimmt', () => {
    const bad = fakePackage('0.6.0', { 'package.json': pkgJson('0.6.0') }, { tamper: true });
    const { status, output, target } = install([], { ELYSIUM_UPDATE_FEED: writeFeed([release('0.6.0', bad)]) });
    expect(status, output).toBe(0);
    expect(output).toContain('beschädigt');
    // Ein echter Fehler wird als solcher gemeldet, mit dem Hinweis auf den Rückfall
    expect(output).toContain('Die neueste Version ließ sich nicht herunterladen');
    expect(output).toContain('Stattdessen kann ich den Stand installieren');
    expect(fs.existsSync(path.join(target, '.elysium', 'manifest.json'))).toBe(false);
    expect(fs.existsSync(path.join(target, 'server', 'src', 'index.ts'))).toBe(true);
  });

  it('fällt auf den mitgelieferten Stand zurück, wenn es noch kein Release-Paket gibt', () => {
    const { status, output, target } = install([], { ELYSIUM_UPDATE_FEED: writeFeed([]) });
    expect(status, output).toBe(0);
    // Bis zum ersten Release der Normalfall: eine ruhige Zeile, keine Warnung, kein Hinweis auf einen Fehler
    expect(output).toContain('Noch keine veröffentlichte Version – nehme den mitgelieferten Stand.');
    expect(output).not.toContain('ließ sich nicht herunterladen');
    expect(output).not.toContain('Stattdessen kann ich');
    expect(fs.existsSync(path.join(target, 'server', 'src', 'index.ts'))).toBe(true);
    expect(fs.existsSync(path.join(target, '.elysium', 'manifest.json'))).toBe(false);
  });
});

describe('Installer: Website-Vorlage', { timeout: 120_000 }, () => {
  /** Was der Installer als Website an die Installation übergibt (im Testmodus steht es in der Ausgabe) */
  const siteInput = (output: string) => JSON.parse(/Testmodus, Website: (\{.*\})/.exec(output)?.[1] ?? 'null') as { framework?: string; frontends: { name: string; url: string }[] } | null;

  it('legt die gewählte Vorlage neben dem Projekt an – eingerichtet auf dieses CMS', () => {
    const { status, output, target } = install(['--from-source'], {}, { starter: 'nuxt', site: { name: 'Test', frontends: [{ name: 'Live', url: 'https://www.example.com' }] } });
    expect(status, output).toBe(0);
    const frontend = `${target}-frontend`;
    const pkg = JSON.parse(fs.readFileSync(path.join(frontend, 'package.json'), 'utf8')) as { name: string; scripts: Record<string, string> };
    expect(pkg.name).toBe('site-frontend');
    // Fester Port für die Entwicklung: dieselbe Adresse steht im CMS unter Frontends
    const port = /--port (\d+)$/.exec(pkg.scripts.dev ?? '')?.[1];
    expect(port, pkg.scripts.dev).toBeTruthy();
    const env = fs.readFileSync(path.join(frontend, '.env'), 'utf8');
    expect(env).toContain('NUXT_PUBLIC_ELYSIUM_URL=http://localhost:4999');
    expect(env).toContain('NUXT_PUBLIC_ELYSIUM_ENV=Dev');
    expect(fs.existsSync(path.join(frontend, 'app', 'elysium', 'core.ts'))).toBe(true);
    expect(fs.readFileSync(path.join(frontend, '.gitignore'), 'utf8')).toContain('.env');
    // Nichts vom Rechner, auf dem der Installer lief
    for (const local of ['node_modules', '.nuxt', '.output']) expect(fs.existsSync(path.join(frontend, local)), local).toBe(false);
    // Das CMS kennt die Website: als Frontend „Dev“ und mit ihrem Framework (fürs Gerüst je Inhaltstyp)
    expect(siteInput(output)).toEqual({ name: 'Test', framework: 'nuxt', frontends: [{ name: 'Dev', url: `http://localhost:${port}` }, { name: 'Live', url: 'https://www.example.com' }] });
    expect(output).toContain(`http://localhost:${port}`);
    // Die übrigen Vorlagen bleiben im Projekt – für später
    expect(fs.existsSync(path.join(target, 'starters', 'next', 'package.json'))).toBe(true);
  });

  it('trägt die Website nur ein, wenn die Vorlage wirklich angelegt wurde', () => {
    // Eine ältere Version ohne Vorlagen: Paket und mitgelieferter Stand bringen keinen Ordner starters/ mit
    const template = fresh('template');
    for (const entry of ['server', 'admin', 'extensions', 'scripts', 'package.json', 'package-lock.json']) fs.cpSync(path.join(ROOT_DIR, entry), path.join(template, entry), { recursive: true, filter: (src) => !/node_modules|\/dist$|\/data$/.test(src) });
    const { status, output, target } = install(['--from-source'], { ELYSIUM_TEMPLATE: template }, { starter: 'nuxt', site: { name: 'Test', frontends: [{ name: 'Live', url: 'https://www.example.com' }] } });
    expect(status, output).toBe(0);
    expect(output).toContain('noch keine Website-Vorlagen');
    expect(fs.existsSync(`${target}-frontend`)).toBe(false);
    // Kein Frontend „Dev“, das es nicht gibt, und kein Framework
    expect(siteInput(output)).toEqual({ name: 'Test', frontends: [{ name: 'Live', url: 'https://www.example.com' }] });
  });

  it('kommt mit Frontends zurecht, die in der Konfiguration keine Liste sind', () => {
    const { status, output, target } = install(['--from-source'], {}, { starter: 'vue', site: { name: 'Test', frontends: { Live: 'https://www.example.com' } } });
    expect(status, output).toBe(0);
    expect(fs.existsSync(path.join(`${target}-frontend`, 'package.json'))).toBe(true);
    expect(siteInput(output)?.frontends.map((f) => f.name)).toEqual(['Dev']);
  });

  it('ohne Vorlage bleibt alles wie bisher', () => {
    const { status, output, target } = install(['--from-source']);
    expect(status, output).toBe(0);
    expect(fs.existsSync(`${target}-frontend`)).toBe(false);
    expect(siteInput(output)).toEqual({ name: 'Test', frontends: [] });
  });

  it('bricht ab, bevor etwas angelegt wird: unbekannte Vorlage, belegter Ordner', () => {
    const unknown = install(['--from-source'], {}, { starter: 'svelte' });
    expect(unknown.status).toBe(1);
    expect(unknown.output).toContain('svelte');
    expect(unknown.output).toMatch(/nuxt.*next.*react.*vue.*angular/);
    expect(fs.existsSync(unknown.target)).toBe(false);

    const taken = install(['--from-source'], {}, { starter: 'vue' }, (dir) => {
      fs.mkdirSync(path.join(dir, 'site-frontend'));
      fs.writeFileSync(path.join(dir, 'site-frontend', 'wichtig.txt'), 'nicht überschreiben');
    });
    expect(taken.status).toBe(1);
    expect(taken.output).toContain('site-frontend');
    expect(fs.existsSync(taken.target)).toBe(false);
    expect(fs.readFileSync(`${taken.target}-frontend/wichtig.txt`, 'utf8')).toBe('nicht überschreiben');
  });
});

describe('Installer: Bausteine', () => {
  it('feedFile: die Liste aus einer Datei gilt nur mit NODE_ENV=test oder development', async () => {
    const { feedFile } = await loadModule();
    const file = path.join(work, 'feed.json');
    expect(feedFile({ ELYSIUM_UPDATE_FEED: file, NODE_ENV: 'test' })).toBe(file);
    expect(feedFile({ ELYSIUM_UPDATE_FEED: file, NODE_ENV: 'development' })).toBe(file);
    // Beim normalen npx-Aufruf ist NODE_ENV leer: dann nur GitHub
    expect(feedFile({ ELYSIUM_UPDATE_FEED: file })).toBeNull();
    expect(feedFile({ ELYSIUM_UPDATE_FEED: file, NODE_ENV: 'production' })).toBeNull();
    expect(feedFile({ ELYSIUM_UPDATE_FEED: file, NODE_ENV: 'staging' })).toBeNull();
    expect(feedFile({ NODE_ENV: 'test' })).toBeNull();
  });

  it('installRelease: „noch kein Release“ ist als solches erkennbar (ruhiger Weg), ein kaputtes Paket nicht', async () => {
    const { installRelease } = await loadModule();
    const none = await installRelease(path.join(fresh('t'), 'site'), { feed: writeFeed([]) }).catch((e: unknown) => e);
    expect(none).toMatchObject({ name: 'ReleaseError', noRelease: true });
    const bad = fakePackage('0.6.0', { 'package.json': pkgJson('0.6.0') }, { tamper: true });
    const broken = await installRelease(path.join(fresh('t'), 'site'), { feed: writeFeed([release('0.6.0', bad)]), publicKey: PUBLIC_KEY }).catch((e: unknown) => e);
    expect(broken).toMatchObject({ name: 'ReleaseError', noRelease: false });
  });

  it('installRelease: ohne gültige Signatur wird nichts installiert', async () => {
    const { installRelease } = await loadModule();
    const files = { 'package.json': pkgJson('9.9.9') };
    const attempt = async (dir: string, extra: Record<string, unknown> = {}) => {
      const target = path.join(fresh('t'), 'site');
      const err = await installRelease(target, { feed: writeFeed([release('9.9.9', dir, extra)]), publicKey: PUBLIC_KEY }).catch((e: unknown) => e);
      return { err, files: fs.existsSync(target) ? fs.readdirSync(target) : [] };
    };
    const good = fakePackage('9.9.9', files);
    expect((await attempt(good)).err).toMatchObject({ version: '9.9.9' });
    // Signatur fehlt im Release
    const assets = release('9.9.9', good).assets.filter((a) => a.name !== 'manifest.json.sig');
    expect(await attempt(good, { assets })).toMatchObject({ err: { untrusted: true }, files: [] });
    // Mit fremdem Schlüssel signiert
    const foreign = fakePackage('9.9.9', files);
    sign(foreign, crypto.generateKeyPairSync('ed25519').privateKey);
    expect(await attempt(foreign)).toMatchObject({ err: { untrusted: true }, files: [] });
    // Archiv und .sha256 zusammen ausgetauscht, Manifest noch das echte
    const swapped = fakePackage('9.9.9', files);
    const evil = fakePackage('9.9.9', { 'package.json': `${pkgJson('9.9.9')} ` });
    for (const f of ['elysium-cms-9.9.9.tar.gz', 'elysium-cms-9.9.9.tar.gz.sha256']) fs.copyFileSync(path.join(evil, f), path.join(swapped, f));
    const res = await attempt(swapped);
    expect(res.err).toBeInstanceOf(Error);
    expect(res.files).toEqual([]);
  });

  it('der Installer hört bei falscher Signatur auf – ohne Rückfall auf den mitgelieferten Stand', () => {
    const dir = fakePackage('9.9.9', { 'package.json': pkgJson('9.9.9') });
    sign(dir, crypto.generateKeyPairSync('ed25519').privateKey);
    const { status, output, target } = install([], { ELYSIUM_UPDATE_FEED: writeFeed([release('9.9.9', dir)]) });
    expect(status).toBe(1);
    expect(output).toContain('Signatur');
    expect(fs.existsSync(target)).toBe(false);
  });

  it('releaseKey: ein anderer Schlüssel gilt nur zusammen mit einer Liste aus einer Datei', async () => {
    const { releaseKey } = await loadModule();
    const shipped = fs.readFileSync(path.join(ROOT_DIR, 'server', 'release-signing-key.pub'), 'utf8');
    expect(releaseKey(null, { ELYSIUM_UPDATE_PUBLIC_KEY: keyFile() })).toBe(shipped);
    expect(releaseKey('/feed.json', { ELYSIUM_UPDATE_PUBLIC_KEY: keyFile() })).toBe(PUBLIC_KEY);
  });

  it('pickRelease: stabil vor Pre-Release, ohne Entwürfe und unvollständige Pakete', async () => {
    const { pickRelease } = await loadModule();
    const https = (v: string, extra: Record<string, unknown> = {}) => ({
      ...release(v, null),
      assets: ['elysium-cms-%s.tar.gz', 'elysium-cms-%s.tar.gz.sha256', 'manifest.json'].map((n) => ({
        name: n.replace('%s', v),
        browser_download_url: `https://github.com/Schneewittchelchen/elysium-cms/releases/download/v${v}/${n.replace('%s', v)}`,
      })),
      ...extra,
    });
    expect(pickRelease([https('0.7.0-beta'), https('0.6.0'), https('0.5.1')])?.version).toBe('0.6.0');
    expect(pickRelease([https('0.6.0-beta.2'), https('0.6.0-beta.10')])?.version).toBe('0.6.0-beta.10');
    expect(pickRelease([https('0.9.0', { draft: true }), { ...https('0.8.0'), assets: [] }, https('0.6.0')])?.version).toBe('0.6.0');
    expect(pickRelease([{ ...https('0.6.0'), tag_name: 'nightly' }])).toBeNull();
    expect(pickRelease([])).toBeNull();
    // Ohne Liste aus einer Datei nur https-Adressen
    expect(pickRelease([release('0.6.0', fresh('x'))])).toBeNull();
    expect(pickRelease([release('0.6.0', fresh('x'))], { feed: true })?.version).toBe('0.6.0');
  });

  it('allowedDownloadUrl: nur https von den Releases auf GitHub', async () => {
    const { allowedDownloadUrl } = await loadModule();
    const ok = 'https://github.com/Schneewittchelchen/elysium-cms/releases/download/v0.6.0/manifest.json';
    expect(allowedDownloadUrl(ok)?.href).toBe(ok);
    expect(allowedDownloadUrl(ok.replace('https:', 'http:'))).toBeNull();
    expect(allowedDownloadUrl('https://evil.example/Schneewittchelchen/elysium-cms/releases/download/x')).toBeNull();
    expect(allowedDownloadUrl('https://user:pw@github.com/Schneewittchelchen/elysium-cms/releases/download/x')).toBeNull();
    expect(allowedDownloadUrl('https://github.com/Schneewittchelchen/elysium-cms/releases/download/../../other/x')).toBeNull();
    expect(allowedDownloadUrl('https://github.com/Schneewittchelchen/elysium-cms/releases/download/v1/%2e%2e%2fx')).toBeNull();
  });

  it('verifyChecksum lehnt ein verändertes Paket ab', async () => {
    const { verifyChecksum } = await loadModule();
    const file = path.join(fresh('sum'), 'a.tar.gz');
    fs.writeFileSync(file, 'inhalt');
    await expect(verifyChecksum(file, `${sha256('inhalt')}  a.tar.gz`)).resolves.toBeUndefined();
    await expect(verifyChecksum(file, `${sha256('anders')}  a.tar.gz`)).rejects.toThrow(/beschädigt/);
    await expect(verifyChecksum(file, 'kaputt')).rejects.toThrow(/beschädigt/);
  });

  it('extractRelease lehnt Pfade nach draußen, Verweise und fremde Wurzelordner ab', async () => {
    const { extractRelease } = await loadModule();
    const tarOf = (build: (stage: string) => string[], extraArgs: string[] = []) => {
      const stage = fresh('stage');
      const names = build(stage);
      const tarball = path.join(fresh('tar'), 'p.tar.gz');
      execFileSync('tar', ['-czf', tarball, ...extraArgs, '-C', stage, ...names], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
      return tarball;
    };
    // Gutes Paket
    const good = tarOf((stage) => {
      fs.mkdirSync(path.join(stage, 'elysium-cms-1.0.0'));
      fs.writeFileSync(path.join(stage, 'elysium-cms-1.0.0', 'a.txt'), 'a');
      return ['elysium-cms-1.0.0'];
    });
    const into = fresh('into');
    const root = await extractRelease(good, into, 'elysium-cms-1.0.0');
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('a');
    await expect(extractRelease(good, fresh('into'), 'elysium-cms-2.0.0')).rejects.toThrow();

    // Verweis im Paket
    const link = tarOf((stage) => {
      fs.mkdirSync(path.join(stage, 'elysium-cms-1.0.0'));
      fs.symlinkSync('/etc/passwd', path.join(stage, 'elysium-cms-1.0.0', 'link'));
      return ['elysium-cms-1.0.0'];
    });
    const linkInto = fresh('into');
    await expect(extractRelease(link, linkInto, 'elysium-cms-1.0.0')).rejects.toThrow();
    expect(fs.readdirSync(linkInto)).toEqual([]);

    // Pfad mit „..“ (mit -P bleibt er im Archiv stehen)
    const outside = tarOf((stage) => {
      fs.mkdirSync(path.join(stage, 'elysium-cms-1.0.0'));
      fs.writeFileSync(path.join(stage, 'evil.txt'), 'x');
      return ['elysium-cms-1.0.0/../evil.txt'];
    }, ['-P']);
    const outsideInto = fresh('into');
    await expect(extractRelease(outside, path.join(outsideInto, 'sub'), 'elysium-cms-1.0.0')).rejects.toThrow();
    expect(fs.existsSync(path.join(outsideInto, 'evil.txt'))).toBe(false);

    // Zwei Wurzelordner
    const two = tarOf((stage) => {
      for (const d of ['elysium-cms-1.0.0', 'other']) {
        fs.mkdirSync(path.join(stage, d));
        fs.writeFileSync(path.join(stage, d, 'a.txt'), 'a');
      }
      return ['elysium-cms-1.0.0', 'other'];
    });
    await expect(extractRelease(two, fresh('into'), 'elysium-cms-1.0.0')).rejects.toThrow();
  });
});
