/**
 * Holt die TypeScript-Typen aus dem CMS: `npm run types`
 *
 * Das CMS erzeugt sie aus deinen Inhaltstypen (GET /api/delivery/types.ts). Nach jeder Änderung an den Inhaltstypen
 * einfach neu abrufen – danach kennt der Editor jedes Feld jedes Elements.
 *
 * Die Adresse des CMS kommt aus dem Aufruf (`npm run types -- https://cms.example.com`), sonst aus der Variable
 * ELYSIUM_URL, sonst aus der .env dieses Projekts (jede Zeile, die auf ELYSIUM_URL=… endet), sonst localhost:4000.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath: Der Ordner darf Leerzeichen oder Umlaute im Namen haben (und unter Windows auf einem Laufwerk liegen)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fromEnvFile() {
  for (const name of ['.env.local', '.env']) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    const match = fs.readFileSync(file, 'utf8').match(/^\s*[A-Z_]*ELYSIUM_URL\s*=\s*["']?([^"'\s#]+)/m);
    if (match) return match[1];
  }
  return undefined;
}

// „||“: Eine leere Angabe zählt wie keine
const url = (process.argv[2] || process.env.ELYSIUM_URL || fromEnvFile() || 'http://localhost:4000').replace(/\/+$/, '');
// Nuxt legt den Quelltext unter app/ ab, alle anderen Vorlagen unter src/
const source = fs.existsSync(path.join(root, 'app', 'elysium')) ? 'app' : 'src';
const target = path.join(root, source, 'types', 'elysium.ts');

let res;
try {
  res = await fetch(`${url}/api/delivery/types.ts`);
} catch {
  console.error(`Das CMS unter ${url} ist nicht erreichbar. Läuft es? Andere Adresse: npm run types -- https://cms.example.com`);
  process.exit(1);
}
if (!res.ok) {
  console.error(`Das CMS unter ${url} hat die Typen nicht geliefert (Antwort ${res.status}). Ist die Auslieferung nur mit Token erlaubt, lade die Datei im Backend unter Bausteine → Inhaltstypen → „TypeScript-Typen“ herunter.`);
  process.exit(1);
}
const code = await res.text();
if (!code.includes('export interface ElysiumPageResponse')) {
  console.error(`Die Antwort von ${url} sieht nicht nach den Typen von Elysium CMS aus – nichts geändert.`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, code);
console.log(`Typen aktualisiert: ${path.relative(root, target)} (von ${url})`);
