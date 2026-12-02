/**
 * Läuft vor `npm publish`: kopiert das Mediend-Projekt nach ./template,
 * damit `npx create-mediend` es ohne Git-Zugriff anlegen kann.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..');
const repo = path.resolve(pkg, '..', '..');
const target = path.join(pkg, 'template');
const SKIP = new Set(['node_modules', 'data', 'uploads', 'backups', '.papierkorb', 'dist', '.git', '.idea', '.vscode', '.claude', 'graphify-out', 'coverage', 'packages', '.DS_Store']);
/**
 * Nichts Vertrauliches veröffentlichen: neben den festen Namen auch jede .env-Variante (.env.production …),
 * SQLite-Dateien (Benutzer, Passwort-Hashes – egal in welchem Ordner), Archive und Logs.
 */
const skip = (name) => SKIP.has(name) || /^\.env(\..*)?$/.test(name) || /\.(sqlite|sqlite3|db)(-shm|-wal|-journal)?$/i.test(name) || /\.(tgz|log)$/i.test(name);

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
// Eintrag für Eintrag kopieren – das Ziel liegt im Repo selbst (packages/…), cpSync auf das Repo würde das ablehnen.
for (const entry of fs.readdirSync(repo)) {
  if (skip(entry)) continue;
  fs.cpSync(path.join(repo, entry), path.join(target, entry), {
    recursive: true,
    filter: (src) => !skip(path.basename(src)),
  });
}
// npm veröffentlicht keine .gitignore-Dateien – unter anderem Namen mitschicken
for (const file of ['.gitignore']) {
  const from = path.join(target, file);
  if (fs.existsSync(from)) fs.renameSync(from, path.join(target, `_${file.slice(1)}`));
}
console.log(`Template vorbereitet: ${target}`);
