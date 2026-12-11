/**
 * Die Frontend-Vorlagen unter starters/ teilen sich ihren Kern: `node scripts/sync-starters.mjs`
 *
 * Kern (`elysium/core.ts`), Typen (`types/elysium.ts`), Aussehen (`assets/main.css`) und das Typen-Skript liegen
 * einmal unter starters/_shared und werden von hier in jede Vorlage kopiert – so bleibt jede Vorlage für sich
 * vollständig (kopieren, `npm install`, fertig), und eine Korrektur am Kern landet trotzdem in allen fünf.
 *
 * `--check` ändert nichts und meldet, welche Kopien abweichen (Exit-Code 1).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const STARTERS_DIR = path.join(repo, 'starters');
/** Vorlage → Ordner ihres Quelltexts */
export const STARTERS = { nuxt: 'app', next: 'src', react: 'src', vue: 'src', angular: 'src' };
/** Datei unter starters/_shared → Ziel in der Vorlage (`<src>` = Ordner des Quelltexts) */
export const SHARED = {
  'elysium/core.ts': '<src>/elysium/core.ts',
  'types/elysium.ts': '<src>/types/elysium.ts',
  'assets/main.css': '<src>/assets/main.css',
  'scripts/types.mjs': 'scripts/types.mjs',
};

/** Alle Kopien: wo die Quelle liegt und wohin sie gehört */
export function copies() {
  const out = [];
  for (const [starter, src] of Object.entries(STARTERS)) {
    for (const [from, to] of Object.entries(SHARED)) {
      out.push({ starter, from: path.join(STARTERS_DIR, '_shared', from), to: path.join(STARTERS_DIR, starter, to.replace('<src>', src)) });
    }
  }
  return out;
}

/** Kopien, die fehlen oder vom gemeinsamen Stand abweichen (Pfade relativ zum Repo) */
export function outdated() {
  return copies()
    .filter(({ from, to }) => !fs.existsSync(to) || !fs.readFileSync(from).equals(fs.readFileSync(to)))
    .map(({ to }) => path.relative(repo, to));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = outdated();
    if (stale.length) {
      console.error(`Diese Kopien weichen vom gemeinsamen Stand ab:\n${stale.map((f) => `  ${f}`).join('\n')}\nAbgleichen mit: node scripts/sync-starters.mjs`);
      process.exit(1);
    }
    console.log('Alle Vorlagen sind auf dem gemeinsamen Stand.');
  } else {
    let written = 0;
    for (const { starter, from, to } of copies()) {
      // Eine Vorlage, die es (noch) nicht gibt, wird nicht angelegt
      if (!fs.existsSync(path.join(STARTERS_DIR, starter, 'package.json'))) continue;
      if (fs.existsSync(to) && fs.readFileSync(from).equals(fs.readFileSync(to))) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      written++;
    }
    console.log(`Vorlagen abgeglichen: ${written} Datei(en) geschrieben.`);
  }
}
