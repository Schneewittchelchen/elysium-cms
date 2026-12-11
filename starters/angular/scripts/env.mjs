/**
 * Schreibt die Einstellungen aus der .env in den Quelltext: `node scripts/env.mjs`
 *
 * Eine Angular-App läuft nur im Browser und kennt keine Umgebungsvariablen. Deshalb liest dieses Skript vor
 * `npm run dev`, `npm run build` und `npm run typecheck` die Adresse des CMS und den Namen der Umgebung ein und legt
 * sie in src/app/elysium/env.ts ab (erzeugt, nicht eingecheckt). Die Einstellungen selbst stehen an einer Stelle:
 * in der .env (Vorlage: env.example) – dieselbe Datei liest auch `npm run types`.
 *
 * Reihenfolge: Umgebungsvariable (z. B. in einer CI) → .env.local → .env → Standardwert.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath: Der Ordner darf Leerzeichen oder Umlaute im Namen haben (und unter Windows auf einem Laufwerk liegen)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, 'src', 'app', 'elysium', 'env.ts');
const defaults = { NG_APP_ELYSIUM_URL: 'http://localhost:4000', NG_APP_ELYSIUM_ENV: '' };

/** Schlüssel=Wert-Zeilen einer .env-Datei; Kommentare und leere Zeilen zählen nicht, Anführungszeichen fallen weg */
function readEnvFile(name) {
  const file = path.join(root, name);
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    let value = match[2];
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '');
    out[match[1]] = value;
  }
  return out;
}

// Spätere Quellen gewinnen: .env < .env.local < Umgebungsvariable
const files = { ...readEnvFile('.env'), ...readEnvFile('.env.local') };
// Eine leere Umgebungsvariable zählt wie keine – sonst überdeckte sie still die .env
const pick = (key) => process.env[key] || (files[key] ?? defaults[key]);
const url = pick('NG_APP_ELYSIUM_URL') || defaults.NG_APP_ELYSIUM_URL;
const env = pick('NG_APP_ELYSIUM_ENV');

const code = `// Erzeugt von scripts/env.mjs aus der .env – nicht von Hand ändern, nicht einchecken.

/** Adresse des CMS (NG_APP_ELYSIUM_URL) */
export const ELYSIUM_URL = ${JSON.stringify(url)};
/** Umgebung dieses Frontends wie im CMS unter Einstellungen → Frontends (NG_APP_ELYSIUM_ENV) */
export const ELYSIUM_ENV = ${JSON.stringify(env)};
`;
// Nur bei einer Änderung schreiben – sonst baut der laufende Entwicklungsserver unnötig neu
if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== code) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, code);
}
console.log(`CMS: ${url}${env ? ` · Umgebung: ${env}` : ''}`);
