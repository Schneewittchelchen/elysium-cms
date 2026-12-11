/**
 * Was gehört ins Elysium-CMS-Paket? Gemeinsame Regeln für den Installer (`prepare-template.mjs`)
 * und das Release-Paket (`build-release.mjs`).
 *
 * Aufgenommen wird nur, was Git verwaltet. So landet nichts im Paket, was zufällig im Ordner liegt – ein Export
 * (`sicherung.json` mit allen Inhalten), eine Installations-Datei mit Passwort, eine alte Datenbank.
 */
import { execFileSync } from 'node:child_process';

const SKIP = new Set(['node_modules', 'data', 'uploads', 'backups', '.papierkorb', 'dist', '.git', '.github', '.idea', '.vscode', '.claude', '.superpowers', 'graphify-out', 'coverage', 'packages', '.DS_Store', '.mcp.json', 'site', 'llms.txt']);

/**
 * Zweites Netz, falls so etwas doch einmal eingecheckt wird: jede .env-Variante, SQLite-Dateien (Benutzer,
 * Passwort-Hashes), Archive, Logs, Exporte, Sicherungskopien, Schlüssel.
 */
export const skip = (name) =>
  SKIP.has(name) ||
  /^\.env(\..*)?$/.test(name) ||
  /^data\..+/.test(name) ||
  /\.(sqlite|sqlite3|db)(-shm|-wal|-journal)?(\..*)?$/i.test(name) ||
  /\.(tgz|log|bak|sql|dump|pem|key|p12)$/i.test(name) ||
  /^elysium-export.*\.json$/i.test(name) ||
  /^id_(rsa|dsa|ecdsa|ed25519)/.test(name);

/** Interne Pläne und Entwürfe der Entwicklung – gehören nicht in eine Installation */
const INTERNAL = ['docs/superpowers/'];

export const wanted = (file) => !file.split('/').some(skip) && !INTERNAL.some((dir) => file.startsWith(dir));

const git = (repoDir, ...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const list = (repoDir, ...args) => git(repoDir, 'ls-files', '-z', ...args).split('\0').filter(Boolean);

/** Dateien, die Git noch nicht kennt (nicht ignoriert) und die ins Paket kämen. */
export const untrackedFiles = (repoDir) => list(repoDir, '--others', '--exclude-standard').filter(wanted).sort();

/** Alle Dateien des Pakets: relative POSIX-Pfade, sortiert. Mit `includeUntracked` auch neue, noch nicht eingecheckte. */
export function releaseFiles(repoDir, { includeUntracked = false } = {}) {
  const all = [...list(repoDir, '--cached'), ...(includeUntracked ? list(repoDir, '--others', '--exclude-standard') : [])];
  return [...new Set(all)].filter(wanted).sort();
}

/** Das installierte Projekt ist eine eigene Website, nicht das Elysium-CMS-Repo: ohne Installer-Eintrag und Repo-Angaben. `name` bleibt. */
export function cleanPackageJson(pkg) {
  const out = structuredClone(pkg);
  delete out.bin;
  delete out.repository;
  delete out.homepage;
  delete out.bugs;
  if (out.dependencies) {
    delete out.dependencies['@clack/prompts'];
    if (!Object.keys(out.dependencies).length) delete out.dependencies;
  }
  out.private = true;
  if (out.scripts) delete out.scripts['pack:installer']; // der Installer selbst gehört nicht ins Paket
  return out;
}
