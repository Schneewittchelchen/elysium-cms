// Sammelt alle übersetzbaren Texte der Oberfläche (dieselbe Erkennung wie beim Bauen) und vergleicht sie mit den
// Wörterbüchern unter src/locales. Aufruf: `npm run i18n` – zeigt je Sprache, was fehlt und was überzählig ist.
// Mit `--write <datei>` landet die Liste der Texte als JSON in der Datei (z. B. zum Übersetzen).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTranslatable, transform } from '../i18n/transform.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src');
const i18nModule = path.join(src, 'lib', 'i18n.ts');

const files = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (isTranslatable(full)) files.push(full);
  }
})(src);

const where = new Map();
let failed = 0;
for (const file of files.sort()) {
  try {
    const result = transform(fs.readFileSync(file, 'utf8'), file, i18nModule);
    for (const key of result?.keys ?? []) if (!where.has(key)) where.set(key, path.relative(src, file));
  } catch (err) {
    failed++;
    console.error(`Nicht lesbar: ${path.relative(root, file)} – ${err.message}`);
  }
}
const keys = [...where.keys()].sort((a, b) => a.localeCompare(b, 'de'));
console.log(`${files.length} Dateien, ${keys.length} Texte${failed ? `, ${failed} Dateien nicht lesbar` : ''}`);

const out = process.argv.indexOf('--write');
if (out !== -1 && process.argv[out + 1]) {
  fs.writeFileSync(process.argv[out + 1], JSON.stringify(Object.fromEntries(keys.map((k) => [k, where.get(k)])), null, 1));
  console.log(`Liste geschrieben: ${process.argv[out + 1]}`);
}

const locales = path.join(src, 'locales');
for (const name of fs.existsSync(locales) ? fs.readdirSync(locales).filter((f) => f.endsWith('.json') && !f.endsWith('.server.json') && !f.endsWith('.docs.json')) : []) {
  // Die Texte der Dokumentation stehen je Sprache in einer eigenen Datei (<kürzel>.docs.json)
  const docsFile = path.join(locales, name.replace(/\.json$/, '.docs.json'));
  const dict = { ...JSON.parse(fs.readFileSync(path.join(locales, name), 'utf8')), ...(fs.existsSync(docsFile) ? JSON.parse(fs.readFileSync(docsFile, 'utf8')) : {}) };
  const missing = keys.filter((k) => !(k in dict));
  const unused = Object.keys(dict).filter((k) => !where.has(k));
  console.log(`${name}: ${Object.keys(dict).length} Einträge, ${missing.length} Texte ohne Übersetzung, ${unused.length} überzählig`);
  if (process.argv.includes('--missing')) for (const k of missing) console.log(`  fehlt: ${JSON.stringify(k)}  (${where.get(k)})`);
}
process.exit(failed ? 1 : 0);
