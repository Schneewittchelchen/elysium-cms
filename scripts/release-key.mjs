/**
 * Erzeugt das Schlüsselpaar für signierte Updates:
 *   node scripts/release-key.mjs <Pfad für den privaten Schlüssel> [--public <Datei>]
 *
 * - Privater Schlüssel (Ed25519, PEM): an den angegebenen Pfad, nur für den eigenen Benutzer lesbar (0600). Er darf
 *   nicht im Repository liegen – das Skript lehnt jeden Pfad darin ab. Aufbewahren wie ein Passwort (Passwortmanager)
 *   und als GitHub-Secret ELYSIUM_RELEASE_SIGNING_KEY hinterlegen.
 * - Öffentlicher Schlüssel: nach `server/release-signing-key.pub` (mit `--public` eine andere Datei). Er wird
 *   eingecheckt und kommt mit jeder Version mit; Installationen prüfen damit jedes folgende Update.
 *
 * Vorhandene Dateien werden nie überschrieben. Nur Node-Bordmittel.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const publicAt = args.indexOf('--public');
const publicFile = publicAt >= 0 ? path.resolve(args[publicAt + 1] ?? '') : path.join(repo, 'server', 'release-signing-key.pub');
const privateArg = args.filter((_, i) => publicAt < 0 || (i !== publicAt && i !== publicAt + 1))[0];
if (!privateArg) fail('Aufruf: node scripts/release-key.mjs <Pfad für den privaten Schlüssel, außerhalb des Repositorys> [--public <Datei>]');
const privateFile = path.resolve(privateArg);

/** Echter Pfad, auch wenn die Datei (oder Ordner davor) noch nicht existieren */
const real = (p) => {
  const rest = [];
  for (let dir = p; ; ) {
    try {
      return path.join(fs.realpathSync(dir), ...rest);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return p;
      rest.unshift(path.basename(dir));
      dir = parent;
    }
  }
};
const inRepo = path.relative(real(repo), real(privateFile));
if (!inRepo.startsWith('..') && !path.isAbsolute(inRepo)) fail(`Der private Schlüssel darf nicht im Repository liegen: ${privateFile}`);
for (const file of [privateFile, publicFile]) if (fs.existsSync(file)) fail(`Gibt es schon, wird nicht überschrieben: ${file}`);

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.mkdirSync(path.dirname(privateFile), { recursive: true, mode: 0o700 });
fs.writeFileSync(privateFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
fs.chmodSync(privateFile, 0o600);
fs.mkdirSync(path.dirname(publicFile), { recursive: true });
fs.writeFileSync(publicFile, publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' });

const shownPublic = path.relative(repo, publicFile) || publicFile;
console.log(`Privater Schlüssel: ${privateFile} (nur für dich lesbar – nie einchecken)`);
console.log(`Öffentlicher Schlüssel: ${shownPublic}`);
console.log('');
console.log('Weiter:');
console.log(`  1. Als Secret hinterlegen:   gh secret set ELYSIUM_RELEASE_SIGNING_KEY < "${privateFile}"`);
console.log(`  2. Öffentlichen Schlüssel einchecken: ${shownPublic}`);
console.log('  3. Den privaten Schlüssel zusätzlich im Passwortmanager ablegen, dann die Datei löschen.');
