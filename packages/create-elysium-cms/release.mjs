/**
 * Release-Paket für den Installer: neuestes Release finden, laden, prüfen und sicher entpacken.
 *
 * Läuft ohne Server-Code (der Installer startet, bevor irgendetwas installiert ist) und nur mit Node-Bordmitteln.
 * Die Regeln entsprechen denen des Update-Assistenten (server/src/core/updates.ts, update-runner.ts, update-files.ts):
 * - Gezählt werden nur veröffentlichte Releases (keine Entwürfe) mit vollständigem Paket: `elysium-cms-<v>.tar.gz`,
 *   `elysium-cms-<v>.tar.gz.sha256` und `manifest.json`. Pre-Releases zählen, solange es kein stabiles Release gibt.
 * - Geladen wird nur per https von den Releases auf GitHub, Weiterleitungen höchstens 5-mal und nur auf https.
 * - Prüfung: Signatur des Manifests (`manifest.json.sig`, Ed25519) mit dem Schlüssel, den der Installer mitbringt – erst dann
 *   wird das Archiv geladen; dessen SHA-256 gegen das signierte Manifest und die `.sha256`-Datei, dann jede Datei gegen das Manifest.
 * - Entpackt wird erst, wenn die Liste des Archivs sauber ist: keine `..`, keine absoluten Pfade, keine
 *   Laufwerksbuchstaben oder Backslashes, keine Verweise oder Geräte, genau ein Wurzelordner mit dem erwarteten Namen.
 *
 * `ELYSIUM_UPDATE_FEED=<datei.json>` (nur mit NODE_ENV=test oder development): Releases aus dieser Datei statt von
 * GitHub – zum Entwickeln und für Tests. Dann sind auch `file://`-Adressen und Pfade (relativ zur Datei) erlaubt, und
 * nichts bindet das Paket mehr an GitHub. Dieselbe Regel wie im Server (dort `updateTesting`), weil NODE_ENV beim
 * Aufruf über npx meist leer ist; der Installer sagt außerdem sichtbar, dass die Liste aus der Datei kommt.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const RELEASES_URL = 'https://api.github.com/repos/Schneewittchelchen/elysium-cms/releases';
export const DOWNLOAD_PREFIX = 'https://github.com/Schneewittchelchen/elysium-cms/releases/download/';
const MAX_REDIRECTS = 5;
/** Größer ist kein Release-Paket – schützt den Speicherplatz vor einer fehlgeleiteten Antwort */
const MAX_TARBALL_BYTES = 1024 * 1024 * 1024;
/** Prüfsumme und Manifest sind klein */
const MAX_SMALL_BYTES = 20 * 1024 * 1024;
const LIST_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const HEX = /^[0-9a-f]{64}$/i;

/**
 * Ein Fehler mit verständlichem Grund (`message`, deutsch, ohne Technik) und den Einzelheiten für Neugierige.
 * `noRelease`: Es gibt schlicht noch keine veröffentlichte Version mit Paket – kein Fehler im eigentlichen Sinn
 * (so ist es, bis das erste Release erscheint); der Installer nimmt dann ohne Rückfrage den mitgelieferten Stand.
 * `untrusted`: Die Signatur fehlt oder passt nicht – das Paket stammt womöglich nicht von uns; der Installer hört auf.
 */
export class ReleaseError extends Error {
  constructor(message, detail, { noRelease = false, untrusted = false } = {}) {
    super(message);
    this.name = 'ReleaseError';
    this.detail = detail;
    this.noRelease = noRelease;
    this.untrusted = untrusted;
  }
}

const REASONS = {
  none: 'Es gibt noch kein fertiges Paket einer Version zum Herunterladen.',
  offline: 'GitHub ist gerade nicht erreichbar (keine Internetverbindung?).',
  limit: 'GitHub lässt gerade keine weiteren Anfragen zu – in einer Stunde geht es wieder.',
  github: 'GitHub hat die Liste der Versionen nicht geliefert.',
  download: 'Das Paket ließ sich nicht herunterladen.',
  broken: 'Das heruntergeladene Paket ist unvollständig oder beschädigt.',
  signature: 'Die Herkunft des Pakets ließ sich nicht bestätigen (Signatur fehlt oder passt nicht).',
  space: 'Auf dem Rechner ist nicht genug Speicherplatz frei.',
};

/** Liste aus einer Datei statt von GitHub? Nur ausdrücklich zum Testen oder Entwickeln (NODE_ENV=test/development) */
export function feedFile(env = process.env) {
  return env.ELYSIUM_UPDATE_FEED && (env.NODE_ENV === 'test' || env.NODE_ENV === 'development') ? path.resolve(env.ELYSIUM_UPDATE_FEED) : null;
}

// ---------------------------------------------------------------- Versionen (SemVer 2.0, wie server/src/lib/version.ts)

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parseVersion(v) {
  const m = SEMVER.exec(String(v).trim());
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`Ungültige Version: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) {
    const c = cmp(x.core[i], y.core[i]);
    if (c) return c;
  }
  if (!x.pre.length || !y.pre.length) return cmp(y.pre.length ? 1 : 0, x.pre.length ? 1 : 0);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    const c = pn && qn ? cmp(Number(p), Number(q)) : pn ? -1 : qn ? 1 : cmp(p, q);
    if (c) return c;
  }
  return 0;
}

/** `v0.6.0-beta` → `0.6.0-beta`; alles, was keine Version ist, → null */
export function parseTag(tag) {
  const v = String(tag ?? '').trim().replace(/^v/, '');
  return parseVersion(v) ? v : null;
}

// ---------------------------------------------------------------- Release auswählen

/** Ein Release der GitHub-API → `{ version, prerelease, assets }`; Entwürfe, fremde Tags, unvollständige Pakete → null */
export function toRelease(raw, { feed = false } = {}) {
  if (!raw || typeof raw !== 'object' || raw.draft !== false) return null;
  const version = parseTag(raw.tag_name);
  if (!version) return null;
  const urls = new Map();
  for (const a of Array.isArray(raw.assets) ? raw.assets : []) {
    const name = a?.name;
    const url = a?.browser_download_url;
    if (typeof name === 'string' && typeof url === 'string' && (feed || /^https:\/\//.test(url))) urls.set(name, url);
  }
  const tarball = urls.get(`elysium-cms-${version}.tar.gz`);
  const sha256 = urls.get(`elysium-cms-${version}.tar.gz.sha256`);
  const manifest = urls.get('manifest.json');
  if (!tarball || !sha256 || !manifest) return null;
  // Fehlt die Signatur, zählt das Release trotzdem: Es soll auffallen, statt dass still ein älteres genommen wird
  const signature = urls.get('manifest.json.sig') ?? null;
  return { version, prerelease: raw.prerelease === true || parseVersion(version).pre.length > 0, assets: { tarball, sha256, manifest, signature } };
}

/** Das neueste in Frage kommende Release – stabile zuerst; Pre-Releases nur, solange es kein stabiles gibt. */
export function pickRelease(list, opts = {}) {
  const releases = (Array.isArray(list) ? list : []).map((r) => toRelease(r, opts)).filter(Boolean);
  const stable = releases.filter((r) => !r.prerelease);
  const pool = stable.length ? stable : releases;
  return pool.sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
}

/** Liste der Releases: aus der Datei (ELYSIUM_UPDATE_FEED) oder von GitHub, ohne Daten über die Installation */
export async function fetchReleases(feed) {
  if (feed) {
    try {
      const data = JSON.parse(fs.readFileSync(feed, 'utf8'));
      if (!Array.isArray(data)) throw new Error('keine Liste');
      return data;
    } catch (err) {
      throw new ReleaseError(REASONS.github, `${feed}: ${err.message}`);
    }
  }
  let res;
  try {
    res = await fetch(RELEASES_URL, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'elysium-cms' },
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new ReleaseError(REASONS.offline, err.message);
  }
  if (res.status === 403 || res.status === 429) throw new ReleaseError(REASONS.limit, `HTTP ${res.status}`);
  if (!res.ok) throw new ReleaseError(REASONS.github, `HTTP ${res.status}`);
  try {
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('keine Liste');
    return data;
  } catch (err) {
    throw new ReleaseError(REASONS.github, err.message);
  }
}

// ---------------------------------------------------------------- Herunterladen

/**
 * Darf von dieser Adresse geladen werden? Geprüft wird die normalisierte Adresse (nach dem Auflösen von `..`), nicht der
 * rohe Text: nur https, ohne Benutzername/Passwort, ohne kodierte Zeichen im Pfad, nur von den Releases auf GitHub.
 */
export function allowedDownloadUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname.includes('%')) return null;
  if (parsed.origin !== new URL(DOWNLOAD_PREFIX).origin || !parsed.href.startsWith(DOWNLOAD_PREFIX)) return null;
  return parsed;
}

/** Begrenzt die Größe eines Datenstroms */
function sizeLimit(maxBytes) {
  let bytes = 0;
  return new Transform({
    transform(chunk, _enc, done) {
      bytes += chunk.length;
      done(bytes > maxBytes ? new ReleaseError(REASONS.download, 'Datei zu groß') : null, chunk);
    },
  });
}

/** Schreibfehler → verständlicher Grund (voller Datenträger eigens) */
function writeError(err) {
  if (err instanceof ReleaseError) return err;
  return new ReleaseError(err?.code === 'ENOSPC' ? REASONS.space : REASONS.download, err?.message);
}

/**
 * Lädt eine Datei des Release-Pakets nach `file`. Aus der Liste in einer Datei (`feedDir` gesetzt) sind auch
 * `file://`-Adressen und Pfade relativ zu dieser Datei erlaubt – sonst nur `allowedDownloadUrl`.
 */
export async function download(url, file, { feedDir = null, maxBytes = MAX_TARBALL_BYTES } = {}) {
  if (feedDir && !/^https?:\/\//i.test(url)) {
    const from = /^file:/i.test(url) ? fileURLToPath(url) : path.resolve(feedDir, url);
    try {
      await pipeline(fs.createReadStream(from), sizeLimit(maxBytes), fs.createWriteStream(file));
    } catch (err) {
      throw writeError(err);
    }
    return;
  }
  let target = feedDir ? new URL(url) : allowedDownloadUrl(url);
  if (!target) throw new ReleaseError(REASONS.download, `Adresse nicht erlaubt: ${url}`);
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  let res;
  // Weiterleitungen von Hand: GitHub leitet auf seinen Datei-Speicher um; nur https, höchstens 5-mal
  for (let hop = 0; ; hop++) {
    try {
      res = await fetch(target, { headers: { 'user-agent': 'elysium-cms' }, redirect: 'manual', signal });
    } catch (err) {
      throw new ReleaseError(REASONS.offline, `${target.href}: ${err.message}`);
    }
    if (res.status < 300 || res.status >= 400) break;
    const location = res.headers.get('location');
    await res.body?.cancel().catch(() => {});
    let next = null;
    try {
      next = location ? new URL(location, target) : null;
    } catch {
      next = null;
    }
    if (!next || next.protocol !== 'https:' || hop >= MAX_REDIRECTS) throw new ReleaseError(REASONS.download, `Weiterleitung nicht erlaubt (${location ?? '–'})`);
    target = next;
  }
  if (res.status === 403 || res.status === 429) throw new ReleaseError(REASONS.limit, `${url}: HTTP ${res.status}`);
  if (!res.ok || !res.body) throw new ReleaseError(REASONS.download, `${url}: HTTP ${res.status}`);
  try {
    await pipeline(Readable.fromWeb(res.body), sizeLimit(maxBytes), fs.createWriteStream(file));
  } catch (err) {
    throw writeError(err);
  }
}

// ---------------------------------------------------------------- Prüfen

/**
 * Öffentlicher Schlüssel für Releases, wie ihn der Installer mitbringt (im Paket unter `template/`, im Repo unter
 * `server/`). Nur zusammen mit einer Liste aus einer Datei (Tests, Entwicklung) gilt ein anderer: ELYSIUM_UPDATE_PUBLIC_KEY.
 */
export function releaseKey(feed = null, env = process.env) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const files = [path.join(here, 'template', 'server', KEY_FILE), path.join(here, '..', '..', 'server', KEY_FILE)];
  if (feed && env.ELYSIUM_UPDATE_PUBLIC_KEY) files.unshift(path.resolve(env.ELYSIUM_UPDATE_PUBLIC_KEY));
  const file = files.find((f) => fs.existsSync(f));
  return file ? fs.readFileSync(file, 'utf8') : null;
}
const KEY_FILE = 'release-signing-key.pub';

/** Signatur (Base64) über die Bytes des Manifests prüfen – wie `verifyManifestSignature` im Server */
export function verifySignature(manifest, signatureText, publicKeyPem) {
  const fail = (detail) => new ReleaseError(REASONS.signature, detail, { untrusted: true });
  if (!publicKeyPem) throw fail('Öffentlicher Schlüssel fehlt');
  let ok = false;
  try {
    const key = crypto.createPublicKey(publicKeyPem);
    const text = String(signatureText).trim();
    const signature = /^[A-Za-z0-9+/]+={0,2}$/.test(text) ? Buffer.from(text, 'base64') : Buffer.alloc(0);
    ok = key.asymmetricKeyType === 'ed25519' && signature.length === 64 && crypto.verify(null, manifest, key, signature);
  } catch {
    ok = false;
  }
  if (!ok) throw fail('Signatur des Manifests passt nicht');
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

/** Vergleicht das Archiv mit der Zeile aus der `.sha256`-Datei (`<hex>  <dateiname>`); nur der Hash zählt */
export async function verifyChecksum(tarball, line) {
  const expected = String(line).trim().split(/\s+/)[0] ?? '';
  if (!HEX.test(expected)) throw new ReleaseError(REASONS.broken, 'Prüfsumme unlesbar');
  const actual = await sha256File(tarball).catch(() => '');
  if (actual !== expected.toLowerCase()) throw new ReleaseError(REASONS.broken, `Prüfsumme stimmt nicht: ${path.basename(tarball)}`);
}

/** Manifest lesen und prüfen (`{ version, createdAt, files: { pfad: sha256 } }`) – gehört es zu `version`? */
export function parseManifest(text, version) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ReleaseError(REASONS.broken, 'Manifest ist kein JSON');
  }
  const ok =
    data &&
    typeof data === 'object' &&
    typeof data.version === 'string' &&
    typeof data.createdAt === 'string' &&
    data.files &&
    typeof data.files === 'object' &&
    !Array.isArray(data.files) &&
    Object.entries(data.files).every(([file, hash]) => safeSegments(file)?.length && typeof hash === 'string' && HEX.test(hash));
  if (!ok) throw new ReleaseError(REASONS.broken, 'Manifest unvollständig');
  if (data.version !== version) throw new ReleaseError(REASONS.broken, `Manifest gehört zu ${data.version}, nicht zu ${version}`);
  return data;
}

/** Pfad aus Archiv oder Manifest in Teile zerlegen – oder null, wenn er aus dem Ordner hinausführen könnte */
function safeSegments(name) {
  if (!name || name.includes('\\') || name.includes('\0') || name.startsWith('/') || /^[a-z]:/i.test(name)) return null;
  const segments = name.split('/').filter((s) => s !== '' && s !== '.');
  return segments.includes('..') ? null : segments;
}

/** Jede Datei des Manifests im entpackten Ordner: vorhanden und gleicher Hash */
export async function verifyTree(dir, manifest) {
  for (const [file, hash] of Object.entries(manifest.files)) {
    const full = path.join(dir, ...safeSegments(file));
    if (!fs.lstatSync(full, { throwIfNoEntry: false })?.isFile()) throw new ReleaseError(REASONS.broken, `fehlt: ${file}`);
    if ((await sha256File(full)) !== hash.toLowerCase()) throw new ReleaseError(REASONS.broken, `verändert: ${file}`);
  }
}

// ---------------------------------------------------------------- Entpacken

const execFileP = promisify(execFile);
const lines = (text) => text.split(/\r?\n/).filter((line) => line !== '');

/** `tar` des Systems ohne Shell; das Archiv relativ übergeben, damit GNU tar `C:\…` nicht für einen fremden Rechner hält */
async function tar(tarball, args) {
  const { stdout } = await execFileP('tar', [...args, path.basename(tarball)], {
    cwd: path.dirname(path.resolve(tarball)),
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

/** Zweites Netz nach dem Entpacken: nur Ordner und normale Dateien */
function assertPlainTree(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) assertPlainTree(full);
    else if (!entry.isFile()) throw new ReleaseError(REASONS.broken, `unerlaubter Eintrag: ${entry.name}`);
  }
}

/**
 * Entpackt das Paket nach `intoDir` und gibt den Wurzelordner zurück (`<intoDir>/<expectedRoot>`). Vorher wird die
 * Liste des Archivs geprüft; schlägt etwas fehl, wird alles Entpackte wieder entfernt.
 */
export async function extractRelease(tarball, intoDir, expectedRoot) {
  let names;
  let listing;
  try {
    names = lines(await tar(tarball, ['-tzf']));
    listing = lines(await tar(tarball, ['-tzvf']));
  } catch (err) {
    throw new ReleaseError(REASONS.broken, `Archiv unlesbar: ${err.message}`);
  }
  // Beide Listen zählen dieselben Einträge; passt das nicht (z. B. Zeilenumbruch im Namen), lieber ablehnen
  if (!names.length || names.length !== listing.length) throw new ReleaseError(REASONS.broken, 'Archiv unlesbar');
  for (const [i, name] of names.entries()) {
    const segments = safeSegments(name);
    if (!segments) throw new ReleaseError(REASONS.broken, `unsicherer Eintrag: ${name}`);
    // erstes Zeichen der ausführlichen Liste: „-“ Datei, „d“ Ordner, „l“/„h“ Verweise, sonst Geräte o. Ä.
    const type = listing[i]?.[0];
    if (type !== '-' && type !== 'd') throw new ReleaseError(REASONS.broken, `unerlaubter Eintrag: ${name}`);
    if (segments.length && segments[0] !== expectedRoot) throw new ReleaseError(REASONS.broken, `fremder Ordner im Paket: ${segments[0]}`);
  }

  const into = path.resolve(intoDir);
  fs.mkdirSync(into, { recursive: true });
  const rootDir = path.join(into, expectedRoot);
  try {
    // --no-same-owner: Dateien gehören dem, der installiert – nie dem im Archiv genannten Benutzer (wichtig, falls als root)
    await tar(tarball, ['-xz', '--no-same-owner', '-C', into, '-f']).catch((err) => {
      const text = `${err.stderr ?? ''} ${err.message}`;
      throw new ReleaseError(/no space|ENOSPC/i.test(text) ? REASONS.space : REASONS.broken, `Entpacken fehlgeschlagen: ${text.trim()}`);
    });
    if (!fs.lstatSync(rootDir, { throwIfNoEntry: false })?.isDirectory()) throw new ReleaseError(REASONS.broken, 'Wurzelordner fehlt');
    assertPlainTree(rootDir);
  } catch (err) {
    fs.rmSync(rootDir, { recursive: true, force: true });
    throw err;
  }
  return rootDir;
}

// ---------------------------------------------------------------- Alles zusammen

/**
 * Installiert das neueste Release-Paket in den (leeren) Ordner `target`: Liste holen, Release wählen, laden, Prüfsumme
 * und Manifest prüfen, entpacken, jede Datei prüfen, an ihren Platz bringen, Manifest nach `.elysium/manifest.json`.
 * Gibt `{ version, manifest }` zurück. Wirft `ReleaseError`; dann ist `target` wieder so leer wie vorher.
 * Geladen wird in einen eigenen Ordner unter os.tmpdir(), entpackt nur innerhalb von `target`.
 */
export async function installRelease(target, { feed = feedFile(), publicKey = releaseKey(feed), onStatus = () => {} } = {}) {
  // Nur in einen leeren Ordner: Bei einem Fehler wird alles darin wieder entfernt
  if (fs.existsSync(target) && fs.readdirSync(target).length) throw new Error(`${target} ist nicht leer`);
  fs.mkdirSync(target, { recursive: true });
  const raw = await fetchReleases(feed);
  const release = pickRelease(raw, { feed: !!feed });
  if (!release) throw new ReleaseError(REASONS.none, undefined, { noRelease: true });
  onStatus(release.version);

  const feedDir = feed ? path.dirname(feed) : null;
  const root = `elysium-cms-${release.version}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-install-'));
  const staging = path.join(target, `.elysium-entpacken-${process.pid}`);
  try {
    const tarball = path.join(tmp, `${root}.tar.gz`);
    const sumFile = path.join(tmp, 'checksum.sha256');
    const manifestFile = path.join(tmp, 'manifest.json');
    await download(release.assets.sha256, sumFile, { feedDir, maxBytes: MAX_SMALL_BYTES });
    await download(release.assets.manifest, manifestFile, { feedDir, maxBytes: MAX_SMALL_BYTES });
    // Erst die Herkunft: Ohne gültige Signatur wird das Archiv gar nicht geladen
    if (!release.assets.signature) throw new ReleaseError(REASONS.signature, `Version ${release.version} hat keine Signatur (manifest.json.sig)`, { untrusted: true });
    const signatureFile = path.join(tmp, 'manifest.json.sig');
    await download(release.assets.signature, signatureFile, { feedDir, maxBytes: MAX_SMALL_BYTES });
    const manifestBytes = fs.readFileSync(manifestFile);
    verifySignature(manifestBytes, fs.readFileSync(signatureFile, 'utf8'), publicKey);
    const manifestText = manifestBytes.toString('utf8');
    const manifest = parseManifest(manifestText, release.version);
    await download(release.assets.tarball, tarball, { feedDir });
    await verifyChecksum(tarball, fs.readFileSync(sumFile, 'utf8'));
    // Die .sha256-Datei ist nicht signiert – die Prüfsumme im Manifest schon
    await verifyChecksum(tarball, manifest.archive?.sha256 ?? '');

    const rootDir = await extractRelease(tarball, staging, root);
    await verifyTree(rootDir, manifest);
    // An ihren Platz: alles im selben Ordner, also schlichtes Umbenennen
    for (const entry of fs.readdirSync(rootDir)) fs.renameSync(path.join(rootDir, entry), path.join(target, entry));
    // Das Manifest beschreibt genau diese Dateien – der Update-Assistent erkennt daran geänderte Programmdateien
    fs.mkdirSync(path.join(target, '.elysium'), { recursive: true });
    fs.writeFileSync(path.join(target, '.elysium', 'manifest.json'), manifestText);
    return { version: release.version, manifest };
  } catch (err) {
    // Nichts Halbfertiges zurücklassen – der Ordner soll für den Rückfall wieder leer sein
    for (const entry of fs.existsSync(target) ? fs.readdirSync(target) : []) fs.rmSync(path.join(target, entry), { recursive: true, force: true });
    throw err instanceof ReleaseError ? err : new ReleaseError(REASONS.download, err?.message);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
