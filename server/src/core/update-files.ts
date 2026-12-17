import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

/**
 * Dateien eines Updates: Prüfsummen, sicheres Entpacken des Release-Pakets, geänderte Kerndateien.
 *
 * Das Release-Paket (siehe `scripts/build-release.mjs`) ist ein Tarball mit genau einem Wurzelordner
 * `elysium-cms-<version>/`, dazu eine `.sha256`-Datei (`<hex>  <dateiname>`) und eine `manifest.json` mit dem
 * SHA-256 jeder Datei (Pfade relativ zum Wurzelordner, mit `/`) und des Archivs selbst (`archive`). Die Manifest-Datei
 * ist mit Ed25519 signiert (`manifest.json.sig`, Base64); den öffentlichen Schlüssel bringt jede Version mit
 * (`server/release-signing-key.pub`). Erst wenn die Signatur passt, zählen die Prüfsummen darin.
 *
 * Entpackt wird mit dem `tar` des Systems (macOS, Linux, Windows 10+), ohne Shell. Vorher wird das Archiv
 * gelesen und abgelehnt, sobald ein Eintrag aus dem Zielordner hinausführen könnte:
 * - Pfade mit `..`, absolute Pfade, Laufwerksbuchstaben (`C:`) und Backslashes,
 * - jeder Eintrag, der keine normale Datei und kein Ordner ist – also auch symbolische und harte Verweise. Das
 *   Release-Paket enthält keine (der Build kopiert nur Dateien), so gibt es keinen Grund, ihre Ziele zu prüfen.
 * - mehr als ein Wurzelordner.
 * Nach dem Entpacken wird der Ordner noch einmal durchgesehen (zweites Netz, falls `tar` etwas anders liest).
 */

export type Manifest = { version: string; createdAt: string; files: Record<string, string>; archive?: { name: string; sha256: string } };

export type UpdateErrorCode = 'checksum' | 'signature' | 'download' | 'space' | 'node' | 'install' | 'trial' | 'backup' | 'busy' | 'not-allowed' | 'extension';

/** Fehler eines Updates; `code` entscheidet über die Meldung in der Oberfläche, `detail` nennt z. B. die Datei. */
export class UpdateError extends Error {
  code: UpdateErrorCode;
  detail?: string;
  constructor(code: UpdateErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'UpdateError';
    this.code = code;
    this.detail = detail;
  }
}

/** So heißt das Projekt in der package.json des Release-Pakets; der Installer setzt den Ordnernamen ein. */
const RELEASE_NAME = 'elysium-cms';
const HEX = /^[0-9a-f]{64}$/i;
const run = promisify(execFile);

const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');

/** Liest ein Manifest; fehlt die Datei oder passt sie nicht zum Format, gibt es `null`. */
export function readManifest(file: string): Manifest | null {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!data || typeof data !== 'object') return null;
    const { version, createdAt, files } = data as Record<string, unknown>;
    if (typeof version !== 'string' || typeof createdAt !== 'string') return null;
    if (!files || typeof files !== 'object' || Array.isArray(files)) return null;
    if (!Object.values(files).every((hash) => typeof hash === 'string' && HEX.test(hash))) return null;
    const manifest: Manifest = { version, createdAt, files: files as Record<string, string> };
    const archive = (data as Record<string, unknown>).archive as Record<string, unknown> | undefined;
    if (archive && typeof archive.name === 'string' && typeof archive.sha256 === 'string' && HEX.test(archive.sha256)) {
      manifest.archive = { name: archive.name, sha256: archive.sha256.toLowerCase() };
    }
    return manifest;
  } catch {
    return null;
  }
}

/** Öffentlicher Schlüssel (PEM) aus einer Datei – oder null, wenn sie fehlt bzw. unlesbar ist */
export function readPublicKey(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Prüft die Ed25519-Signatur (`manifest.json.sig`, Base64) über die Bytes der Manifest-Datei. Fehlt der Schlüssel,
 * ist er kein Ed25519-Schlüssel oder passt die Signatur nicht, wirft sie – lieber kein Update als ein fremdes.
 */
export function verifyManifestSignature(manifest: Buffer, signatureText: string, publicKeyPem: string | null): void {
  if (!publicKeyPem) throw new UpdateError('signature', 'Öffentlicher Schlüssel für Updates fehlt');
  let key: crypto.KeyObject;
  try {
    key = crypto.createPublicKey(publicKeyPem);
  } catch {
    throw new UpdateError('signature', 'Öffentlicher Schlüssel für Updates unlesbar');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new UpdateError('signature', 'Öffentlicher Schlüssel ist kein Ed25519-Schlüssel');
  const text = signatureText.trim();
  const signature = /^[A-Za-z0-9+/]+={0,2}$/.test(text) ? Buffer.from(text, 'base64') : Buffer.alloc(0);
  let ok = false;
  try {
    ok = signature.length === 64 && crypto.verify(null, manifest, key, signature);
  } catch {
    ok = false;
  }
  if (!ok) throw new UpdateError('signature', 'Signatur des Manifests passt nicht');
}

export async function sha256File(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

/** Vergleicht das Archiv mit der Zeile aus der `.sha256`-Datei (`<hex>  <dateiname>`). Nur der Hash zählt. */
export async function verifyArchive(tarball: string, sha256Line: string): Promise<void> {
  const expected = sha256Line.trim().split(/\s+/)[0] ?? '';
  if (!HEX.test(expected)) throw new UpdateError('checksum', 'Prüfsumme unlesbar');
  const actual = await sha256File(tarball).catch(() => '');
  if (actual !== expected.toLowerCase()) throw new UpdateError('checksum', path.basename(tarball));
}

/**
 * Zerlegt einen Pfad aus dem Archiv oder Manifest in seine Teile – oder `null`, wenn er aus dem Ordner hinausführen
 * könnte. `./` am Anfang und `/` am Ende (Ordner) sind erlaubt.
 */
function safeSegments(name: string): string[] | null {
  if (!name || name.includes('\\') || name.includes('\0') || name.startsWith('/') || /^[a-z]:/i.test(name)) return null;
  const segments = name.split('/').filter((s) => s !== '' && s !== '.');
  return segments.includes('..') ? null : segments;
}

const lines = (text: string) => text.split(/\r?\n/).filter((line) => line !== '');

/** Ruft `tar` auf; die Archiv-Datei wird relativ übergeben, damit GNU tar `C:\…` nicht für einen fremden Rechner hält. */
async function tar(tarball: string, args: string[]) {
  const { stdout } = await run('tar', [...args, path.basename(tarball)], {
    cwd: path.dirname(path.resolve(tarball)),
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

/**
 * Entpackt das Release-Paket nach `intoDir` und gibt den Wurzelordner zurück (`<intoDir>/elysium-cms-<version>`).
 * Ein schon vorhandener gleichnamiger Ordner (abgebrochener Versuch) wird vorher entfernt.
 */
export async function extractArchive(tarball: string, intoDir: string): Promise<string> {
  let names: string[];
  let listing: string[];
  try {
    names = lines(await tar(tarball, ['-tzf']));
    listing = lines(await tar(tarball, ['-tzvf']));
  } catch (err) {
    throw new UpdateError('checksum', `Archiv unlesbar: ${(err as Error).message}`);
  }
  // Beide Listen zählen dieselben Einträge; passt das nicht (z. B. Zeilenumbruch im Namen), lieber ablehnen
  if (!names.length || names.length !== listing.length) throw new UpdateError('checksum', 'Archiv unlesbar');

  let root: string | undefined;
  for (const [i, name] of names.entries()) {
    const segments = safeSegments(name);
    if (!segments) throw new UpdateError('checksum', `unsicherer Eintrag: ${name}`);
    // erstes Zeichen der ausführlichen Liste: „-“ Datei, „d“ Ordner, „l“/„h“ Verweise, sonst Geräte o. Ä.
    const type = listing[i]?.[0];
    if (type !== '-' && type !== 'd') throw new UpdateError('checksum', `unerlaubter Eintrag: ${name}`);
    if (!segments.length) continue; // „./“
    if (root === undefined) root = segments[0];
    else if (segments[0] !== root) throw new UpdateError('checksum', 'mehr als ein Wurzelordner');
  }
  if (root === undefined) throw new UpdateError('checksum', 'Archiv leer');

  const rootDir = path.join(path.resolve(intoDir), root);
  fs.rmSync(rootDir, { recursive: true, force: true });
  try {
    // --no-same-owner: Dateien gehören dem Benutzer des Servers, nie dem im Archiv genannten (wichtig, falls als root)
    await tar(tarball, ['-xz', '--no-same-owner', '-C', path.resolve(intoDir), '-f']).catch((err: Error & { stderr?: string }) => {
      const text = `${err.stderr ?? ''} ${err.message}`;
      throw new UpdateError(/no space|ENOSPC/i.test(text) ? 'space' : 'checksum', `Entpacken fehlgeschlagen: ${text.trim()}`);
    });
    if (!fs.lstatSync(rootDir, { throwIfNoEntry: false })?.isDirectory()) throw new UpdateError('checksum', 'Wurzelordner fehlt');
    assertPlainTree(rootDir);
  } catch (err) {
    fs.rmSync(rootDir, { recursive: true, force: true });
    throw err;
  }
  return rootDir;
}

/** Zweites Netz nach dem Entpacken: nur Ordner und normale Dateien. */
function assertPlainTree(dir: string) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) assertPlainTree(full);
    else if (!entry.isFile()) throw new UpdateError('checksum', `unerlaubter Eintrag: ${full}`);
  }
}

/** Prüft jede Datei des Manifests im entpackten Wurzelordner: vorhanden und Hash gleich. */
export async function verifyTree(dir: string, manifest: Manifest): Promise<void> {
  for (const [file, hash] of Object.entries(manifest.files)) {
    const segments = safeSegments(file);
    if (!segments?.length) throw new UpdateError('checksum', file);
    const full = path.join(dir, ...segments);
    if (!fs.lstatSync(full, { throwIfNoEntry: false })?.isFile()) throw new UpdateError('checksum', file);
    if ((await sha256File(full)) !== hash.toLowerCase()) throw new UpdateError('checksum', file);
  }
}

/**
 * Kerndateien, die im Projekt anders aussehen als laut Manifest der installierten Version – das Update würde sie
 * überschreiben (sie landen dann in der Rücksicherung).
 * - `package.json` wird ohne `name` verglichen: Den setzt der Installer auf den Ordnernamen.
 * - `package-lock.json` zählt nie: npm schreibt sie bei jeder Installation neu.
 * - Fehlende Dateien zählen nicht: Da geht nichts verloren, das Update legt sie wieder an.
 * - Dateien, die sich nicht lesen lassen (Rechte, gerade verschwunden), werden übersprungen statt zu werfen.
 */
export async function changedCoreFiles(projectDir: string, manifest: Manifest | null): Promise<string[]> {
  if (!manifest) return [];
  const changed: string[] = [];
  for (const [file, hash] of Object.entries(manifest.files)) {
    if (file === 'package-lock.json') continue;
    const segments = safeSegments(file);
    if (!segments?.length) continue;
    const full = path.join(projectDir, ...segments);
    const expected = hash.toLowerCase();
    let actual: string;
    try {
      if (!fs.lstatSync(full, { throwIfNoEntry: false })?.isFile()) continue;
      actual = await sha256File(full);
    } catch {
      continue; // nicht lesbar (Rechte) oder zwischendurch verschwunden – lässt sich nicht vergleichen
    }
    if (actual === expected) continue;
    if (file === 'package.json' && packageJsonWithReleaseName(full) === expected) continue;
    changed.push(file);
  }
  return changed.sort();
}

/** Hash der package.json, wie sie mit dem Namen aus dem Release-Paket aussähe (Format wie Installer und Build). */
function packageJsonWithReleaseName(file: string): string | null {
  try {
    const { name: _name, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    return sha256(`${JSON.stringify({ name: RELEASE_NAME, ...rest }, null, 2)}\n`);
  } catch {
    return null;
  }
}
