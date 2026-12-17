/**
 * Baut das Release-Paket: `node scripts/build-release.mjs <outDir>`
 *
 * Schreibt nach <outDir>: elysium-cms-<version>.tar.gz (Wurzelordner elysium-cms-<version>/),
 * manifest.json (Version, Zeitpunkt, SHA-256 jeder Datei im Archiv und des Archivs selbst) und
 * elysium-cms-<version>.tar.gz.sha256. Signiert wird das Manifest danach mit `scripts/sign-release.mjs` (im
 * Release-Workflow in einem eigenen Job, der den privaten Schlüssel sieht).
 * Das Archiv enthält die gebaute Oberfläche (admin/dist), aber kein node_modules.
 * Mit ELYSIUM_SKIP_ADMIN_BUILD=1 wird nicht gebaut (für Tests).
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanPackageJson, releaseFiles } from './release-files.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv[2];
if (!outArg) {
  console.error('Aufruf: node scripts/build-release.mjs <Zielordner>');
  process.exit(1);
}
const outDir = path.resolve(outArg);
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
const version = pkg.version;
const rootName = `elysium-cms-${version}`;
const tarName = `${rootName}.tar.gz`;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-release-'));
try {
  const staging = path.join(work, rootName);
  fs.mkdirSync(staging);
  for (const file of releaseFiles(repo)) {
    const from = path.join(repo, file);
    if (!fs.lstatSync(from, { throwIfNoEntry: false })?.isFile()) continue; // gelöscht oder Verweis
    fs.mkdirSync(path.dirname(path.join(staging, file)), { recursive: true });
    fs.copyFileSync(from, path.join(staging, file));
  }
  fs.writeFileSync(path.join(staging, 'package.json'), `${JSON.stringify(cleanPackageJson(pkg), null, 2)}\n`);
  // Die Lock-Datei muss zur bereinigten package.json passen, sonst kann `npm ci` abbrechen: Wurzel-Eintrag angleichen
  const lockPath = path.join(staging, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const clean = cleanPackageJson(pkg);
    const root = lock.packages?.[''];
    if (root) {
      for (const key of ['bin', 'dependencies']) {
        if (clean[key]) root[key] = clean[key];
        else delete root[key];
      }
      fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    }
  }

  if (process.env.ELYSIUM_SKIP_ADMIN_BUILD !== '1') {
    execFileSync('npm', ['ci'], { cwd: staging, stdio: 'inherit' });
    execFileSync('npm', ['run', 'build'], { cwd: staging, stdio: 'inherit' });
    if (!fs.existsSync(path.join(staging, 'admin', 'dist', 'index.html'))) throw new Error('Die Oberfläche wurde nicht gebaut (admin/dist/index.html fehlt).');
  }
  // Nur der Build soll mit, keine Abhängigkeiten (die installiert der Update-Assistent bzw. der Installer)
  for (const dir of ['', 'server', 'admin']) fs.rmSync(path.join(staging, dir, 'node_modules'), { recursive: true, force: true });

  const files = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files[path.relative(staging, full).split(path.sep).join('/')] = sha256(full);
    }
  };
  walk(staging);
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

  fs.mkdirSync(outDir, { recursive: true });
  const tarball = path.join(outDir, tarName);
  // COPYFILE_DISABLE: macOS-tar legt sonst ._-Dateien ins Archiv
  execFileSync('tar', ['-czf', tarball, '-C', work, rootName], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const archiveHash = sha256(tarball);
  fs.writeFileSync(`${tarball}.sha256`, `${archiveHash}  ${tarName}\n`);
  // Mit der Prüfsumme des Archivs: Ist das Manifest signiert, lässt sich das Archiv vor dem Entpacken prüfen
  const manifest = { version, createdAt: new Date().toISOString(), archive: { name: tarName, sha256: archiveHash }, files: sorted };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Release-Paket: ${tarball} (${Object.keys(sorted).length} Dateien)`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
