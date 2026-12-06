/**
 * Läuft vor `npm publish`/`npm pack`: kopiert das Elysium-CMS-Projekt nach ./template,
 * damit `npx create-elysium-cms` es ohne Git-Zugriff anlegen kann.
 *
 * Kopiert wird nur, was Git verwaltet. So landet nichts im Paket, was zufällig im Ordner liegt – ein Export
 * (`sicherung.json` mit allen Inhalten), eine Installations-Datei mit Passwort, eine alte Datenbank.
 * Gibt es Dateien, die Git noch nicht kennt, oder nicht eingecheckte Änderungen, bricht das Skript ab; mit
 * ELYSIUM_PACK_DIRTY=1 packt es trotzdem (dann mit den neuen, nicht ignorierten Dateien) und listet sie auf.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..');
const repo = path.resolve(pkg, '..', '..');
const target = path.join(pkg, 'template');
const SKIP = new Set(['node_modules', 'data', 'uploads', 'backups', '.papierkorb', 'dist', '.git', '.idea', '.vscode', '.claude', 'graphify-out', 'coverage', 'packages', '.DS_Store', '.mcp.json', 'site']);
/**
 * Zweites Netz, falls so etwas doch einmal eingecheckt wird: jede .env-Variante, SQLite-Dateien (Benutzer,
 * Passwort-Hashes), Archive, Logs, Exporte, Sicherungskopien, Schlüssel.
 */
const skip = (name) =>
  SKIP.has(name) ||
  /^\.env(\..*)?$/.test(name) ||
  /^data\..+/.test(name) ||
  /\.(sqlite|sqlite3|db)(-shm|-wal|-journal)?(\..*)?$/i.test(name) ||
  /\.(tgz|log|bak|sql|dump|pem|key|p12)$/i.test(name) ||
  /^elysium-export.*\.json$/i.test(name) ||
  /^id_(rsa|dsa|ecdsa|ed25519)/.test(name);

const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const list = (...args) => git('ls-files', '-z', ...args).split('\0').filter(Boolean);

let tracked;
try {
  tracked = list('--cached');
} catch {
  console.error('Vorlage nicht erstellt: Dafür wird Git gebraucht (das Paket enthält nur, was Git verwaltet).');
  process.exit(1);
}
const untracked = list('--others', '--exclude-standard');
const dirty = git('status', '--porcelain').trim() !== '';
const allowDirty = process.env.ELYSIUM_PACK_DIRTY === '1';
if (dirty && !allowDirty) {
  console.error('Vorlage nicht erstellt: Es gibt nicht eingecheckte Änderungen oder Dateien, die Git noch nicht kennt.');
  console.error('Erst committen (dann enthält das Paket genau diesen Stand) – oder bewusst mit ELYSIUM_PACK_DIRTY=1 packen.');
  process.exit(1);
}

const wanted = (file) => !file.split('/').some(skip);
const files = [...tracked, ...(allowDirty ? untracked : [])].filter(wanted);
if (allowDirty && untracked.filter(wanted).length) {
  console.warn('Achtung – diese Dateien kennt Git noch nicht, sie kommen mit ins Paket:');
  for (const f of untracked.filter(wanted)) console.warn(`  ${f}`);
}

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
let copied = 0;
for (const file of files) {
  const from = path.join(repo, file);
  // gelöscht, aber noch nicht eingecheckt – oder kein normales File (Verweis): auslassen
  const stat = fs.lstatSync(from, { throwIfNoEntry: false });
  if (!stat?.isFile()) continue;
  const to = path.join(target, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  copied++;
}
// npm veröffentlicht keine .gitignore-Dateien – unter anderem Namen mitschicken
for (const file of ['.gitignore']) {
  const from = path.join(target, file);
  if (fs.existsSync(from)) fs.renameSync(from, path.join(target, `_${file.slice(1)}`));
}
console.log(`Template vorbereitet: ${target} (${copied} Dateien)`);
