/**
 * Signiert das Release-Paket: `node scripts/sign-release.mjs <Ordner> [--public <Datei>] [--repo <Ordner>] [--previous <Tag>|none]`
 *
 * Liest den privaten Ed25519-Schlüssel (PEM) aus der Umgebungsvariablen ELYSIUM_RELEASE_SIGNING_KEY – im
 * Release-Workflow aus dem gleichnamigen GitHub-Secret – und schreibt `<Ordner>/manifest.json.sig` (Signatur über die
 * Bytes von manifest.json, Base64).
 *
 * Vorher wird geprüft, ob die Installationen das Update annehmen würden. Sie prüfen es mit dem öffentlichen Schlüssel,
 * den IHRE Version mitgebracht hat – also mit dem des vorigen Releases, nicht mit dem dieses. Deshalb zählt:
 * - der öffentliche Schlüssel im vorigen Release-Tag (`git show <Tag>:server/release-signing-key.pub`). Vorig ist die
 *   höchste Version unter der von package.json (nach SemVer, Betas vor der fertigen Version), nicht der zuletzt gesetzte
 *   Tag. Bringt dieses Release einen neuen Schlüssel mit (Schlüsselwechsel), muss es noch mit dem alten signiert sein –
 *   erst das nächste Release wird mit dem neuen signiert;
 * - hat das vorige Release noch keinen Schlüssel (bis 0.8) oder gibt es keins, der Schlüssel dieses Releases
 *   (`server/release-signing-key.pub`, mit `--public` eine andere Datei).
 * Den Schlüssel dieses Releases braucht es immer: Mit ihm prüfen die Installationen das nächste Update.
 * Passt das Secret nicht, bricht das Skript ab, statt ein Release zu signieren, das niemand einsetzen könnte.
 *
 * Die Tags liest es mit git aus dem Repository (`--repo`, sonst das, in dem dieses Skript liegt). Ein flacher Klon
 * (ohne Tags) bricht ab. `--previous none` prüft ausdrücklich nur gegen den Schlüssel dieses Releases (für ein Release
 * nach einem verlorenen privaten Schlüssel, das ohnehin niemand mit einem Klick einspielen kann); `--previous <Tag>`
 * nennt das vorige Release von Hand.
 *
 * Nur Node-Bordmittel: Der Job, der den privaten Schlüssel sieht, installiert keine npm-Pakete.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY_PATH = 'server/release-signing-key.pub';
const fail = (message) => {
  console.error(`Signieren abgebrochen: ${message}`);
  process.exit(1);
};

// ---------------------------------------------------------------- Aufruf

const options = {};
const positional = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (['--public', '--repo', '--previous'].includes(arg)) {
    const value = argv[++i];
    if (!value) fail(`${arg} braucht einen Wert.`);
    options[arg.slice(2)] = value;
  } else positional.push(arg);
}
const dirArg = positional[0];
if (!dirArg) fail('Aufruf: node scripts/sign-release.mjs <Ordner> [--public <Datei>] [--repo <Ordner>] [--previous <Tag>|none]');
const repo = path.resolve(options.repo ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const publicFile = options.public ? path.resolve(options.public) : path.join(repo, KEY_PATH);
const manifestFile = path.join(path.resolve(dirArg), 'manifest.json');
const signatureFile = `${manifestFile}.sig`;

// ---------------------------------------------------------------- Versionen (wie server/src/lib/version.ts)

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const parse = (v) => {
  const m = SEMVER.exec(v);
  return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] } : null;
};
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Vorrang nach SemVer 2.0: Kern, dann Pre-Release (ohne ist höher; numerische Teile numerisch) */
function compareVersions(a, b) {
  const x = parse(a);
  const y = parse(b);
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

// ---------------------------------------------------------------- Schlüssel

/** Öffentlichen Ed25519-Schlüssel aus PEM-Text lesen (oder abbrechen) */
function publicKeyOf(pem, where) {
  let key;
  try {
    key = crypto.createPublicKey(pem);
  } catch {
    fail(`Öffentlicher Schlüssel ist unlesbar: ${where}`);
  }
  if (key.asymmetricKeyType !== 'ed25519') fail(`Der öffentliche Schlüssel ist kein Ed25519-Schlüssel: ${where}`);
  return key;
}
const sameKey = (a, b) => a.export({ type: 'spki', format: 'der' }).equals(b.export({ type: 'spki', format: 'der' }));

const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Vorige Release-Version (Tag) – oder null, wenn es keine gibt */
function previousTag() {
  if (options.previous) return options.previous === 'none' ? null : options.previous;
  let version;
  try {
    version = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
  } catch {
    fail(`package.json fehlt oder ist unlesbar: ${path.join(repo, 'package.json')}`);
  }
  if (typeof version !== 'string' || !parse(version)) fail(`Keine gültige Version in package.json: ${version}`);
  let shallow;
  let tags;
  try {
    shallow = git('rev-parse', '--is-shallow-repository').trim() === 'true';
    tags = git('tag', '--list', 'v*').split('\n').map((t) => t.trim()).filter(Boolean);
  } catch (err) {
    fail(`Die Tags ließen sich nicht lesen (${String(err.stderr ?? err.message).trim()}).`);
  }
  if (shallow) fail('Das Repository ist ein flacher Klon – ohne alle Tags lässt sich das vorige Release nicht sicher finden (im Workflow: fetch-depth: 0).');
  const older = tags.filter((t) => parse(t.slice(1)) && compareVersions(t.slice(1), version) < 0);
  older.sort((a, b) => compareVersions(b.slice(1), a.slice(1)));
  return older[0] ?? null;
}

/** Öffentlicher Schlüssel im Tag – oder null, wenn der Tag noch keinen mitbringt (bis 0.8) */
function publicKeyAt(tag) {
  try {
    git('rev-parse', '--verify', '--quiet', `refs/tags/${tag}`);
  } catch {
    fail(`Den Tag ${tag} gibt es nicht.`);
  }
  let pem;
  try {
    pem = git('show', `refs/tags/${tag}:${KEY_PATH}`);
  } catch {
    return null;
  }
  return publicKeyOf(pem, `${tag}:${KEY_PATH}`);
}

// ---------------------------------------------------------------- Signieren

const pem = process.env.ELYSIUM_RELEASE_SIGNING_KEY ?? '';
if (!pem.trim()) fail('ELYSIUM_RELEASE_SIGNING_KEY ist leer (der private Schlüssel fehlt als GitHub-Secret).');
let privateKey;
try {
  privateKey = crypto.createPrivateKey(pem);
} catch {
  fail('ELYSIUM_RELEASE_SIGNING_KEY ist kein lesbarer privater Schlüssel (PEM).');
}
if (privateKey.asymmetricKeyType !== 'ed25519') fail('Der private Schlüssel ist kein Ed25519-Schlüssel.');

let currentPem;
try {
  currentPem = fs.readFileSync(publicFile, 'utf8');
} catch {
  fail(`Öffentlicher Schlüssel fehlt: ${publicFile}`);
}
const currentKey = publicKeyOf(currentPem, publicFile);
const tag = previousTag();
const previousKey = tag ? publicKeyAt(tag) : null;

let manifest;
try {
  manifest = fs.readFileSync(manifestFile);
} catch {
  fail(`manifest.json fehlt: ${manifestFile}`);
}
const signature = crypto.sign(null, manifest, privateKey);

if (previousKey) {
  // Installationen der vorigen Version prüfen mit ihrem Schlüssel
  if (!crypto.verify(null, manifest, previousKey, signature)) {
    fail(
      sameKey(previousKey, currentKey)
        ? `Der private Schlüssel passt nicht zum öffentlichen Schlüssel von ${tag}. Installationen würden dieses Update ablehnen.`
        : `Dieses Release bringt einen neuen öffentlichen Schlüssel mit. Installationen von ${tag} kennen aber nur den bisherigen – signiere dieses Release noch mit dem bisherigen privaten Schlüssel, erst das nächste mit dem neuen.`,
    );
  }
  if (!sameKey(previousKey, currentKey)) {
    console.log(`Schlüsselwechsel: signiert mit dem Schlüssel von ${tag}. Vor dem nächsten Release das Secret ELYSIUM_RELEASE_SIGNING_KEY durch den neuen privaten Schlüssel ersetzen.`);
  }
} else if (!crypto.verify(null, manifest, currentKey, signature)) {
  fail(`Der private Schlüssel passt nicht zum öffentlichen Schlüssel ${publicFile}. Installationen würden das nächste Update ablehnen.`);
}

fs.writeFileSync(signatureFile, `${signature.toString('base64')}\n`);
console.log(`Signiert: ${signatureFile}${previousKey ? ` (geprüft mit dem Schlüssel von ${tag})` : ''}`);
