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
const SKIP = new Set(['node_modules', 'data', 'dist', '.git', '.idea', '.vscode', 'coverage', 'packages', '.env', '.DS_Store']);

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
// Eintrag für Eintrag kopieren – das Ziel liegt im Repo selbst (packages/…), cpSync auf das Repo würde das ablehnen.
for (const entry of fs.readdirSync(repo)) {
  if (SKIP.has(entry)) continue;
  fs.cpSync(path.join(repo, entry), path.join(target, entry), {
    recursive: true,
    filter: (src) => !SKIP.has(path.basename(src)),
  });
}
// npm veröffentlicht keine .gitignore-Dateien – unter anderem Namen mitschicken
for (const file of ['.gitignore']) {
  const from = path.join(target, file);
  if (fs.existsSync(from)) fs.renameSync(from, path.join(target, `_${file.slice(1)}`));
}
console.log(`Template vorbereitet: ${target}`);
