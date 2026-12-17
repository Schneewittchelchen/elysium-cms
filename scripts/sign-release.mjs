/**
 * Signiert das Release-Paket: `node scripts/sign-release.mjs <Ordner> [--public <Datei>]`
 *
 * Liest den privaten Ed25519-Schlüssel (PEM) aus der Umgebungsvariablen ELYSIUM_RELEASE_SIGNING_KEY – im
 * Release-Workflow aus dem gleichnamigen GitHub-Secret – und schreibt `<Ordner>/manifest.json.sig` (Signatur über die
 * Bytes von manifest.json, Base64). Vorher wird die Signatur mit dem öffentlichen Schlüssel im Repository geprüft
 * (`server/release-signing-key.pub`, mit `--public` eine andere Datei): Passt das Secret nicht zu dem Schlüssel, den
 * die Installationen kennen, bricht das Skript ab, statt ein Release zu signieren, das niemand einsetzen könnte.
 *
 * Nur Node-Bordmittel: Der Job, der den privaten Schlüssel sieht, installiert keine npm-Pakete.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const fail = (message) => {
  console.error(`Signieren abgebrochen: ${message}`);
  process.exit(1);
};

const publicAt = args.indexOf('--public');
const publicFile = publicAt >= 0 ? path.resolve(args[publicAt + 1] ?? '') : path.join(repo, 'server', 'release-signing-key.pub');
const dirArg = args.filter((_, i) => publicAt < 0 || (i !== publicAt && i !== publicAt + 1))[0];
if (!dirArg) fail('Aufruf: node scripts/sign-release.mjs <Ordner> [--public <Datei>]');
const manifestFile = path.join(path.resolve(dirArg), 'manifest.json');
const signatureFile = `${manifestFile}.sig`;

const pem = process.env.ELYSIUM_RELEASE_SIGNING_KEY ?? '';
if (!pem.trim()) fail('ELYSIUM_RELEASE_SIGNING_KEY ist leer (der private Schlüssel fehlt als GitHub-Secret).');
let privateKey;
try {
  privateKey = crypto.createPrivateKey(pem);
} catch {
  fail('ELYSIUM_RELEASE_SIGNING_KEY ist kein lesbarer privater Schlüssel (PEM).');
}
if (privateKey.asymmetricKeyType !== 'ed25519') fail('Der private Schlüssel ist kein Ed25519-Schlüssel.');

let publicKey;
try {
  publicKey = crypto.createPublicKey(fs.readFileSync(publicFile, 'utf8'));
} catch {
  fail(`Öffentlicher Schlüssel fehlt oder ist unlesbar: ${publicFile}`);
}
if (publicKey.asymmetricKeyType !== 'ed25519') fail('Der öffentliche Schlüssel ist kein Ed25519-Schlüssel.');

let manifest;
try {
  manifest = fs.readFileSync(manifestFile);
} catch {
  fail(`manifest.json fehlt: ${manifestFile}`);
}
const signature = crypto.sign(null, manifest, privateKey);
if (!crypto.verify(null, manifest, publicKey, signature)) {
  fail(`Der private Schlüssel passt nicht zum öffentlichen Schlüssel ${publicFile}. Installationen würden dieses Update ablehnen.`);
}
fs.writeFileSync(signatureFile, `${signature.toString('base64')}\n`);
console.log(`Signiert: ${signatureFile}`);
