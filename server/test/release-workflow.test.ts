import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT_DIR } from '../src/config';

/**
 * Release-Workflow: Bauen und Testen laufen ohne Schreibrecht, nur der kleine
 * Veröffentlichungs-Job darf das Release ändern (und führt dabei keine npm-Pakete aus).
 */
const yml = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'release.yml'), 'utf8');
const lines = yml.split('\n');

/** Text eines Jobs: von `  name:` bis zum nächsten Job auf gleicher Einrückung. */
function job(name: string): string {
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start < 0) return '';
  let end = start + 1;
  while (end < lines.length && !/^ {2}\S/.test(lines[end]) && !/^\S/.test(lines[end])) end++;
  return lines.slice(start, end).join('\n');
}
/** Kopfbereich vor `jobs:` (dort gelten Rechte für alle Jobs). */
const head = yml.slice(0, yml.indexOf('\njobs:'));
/** Ausführbare Zeilen ohne Kommentare. */
const code = (s: string) =>
  s
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');

describe('Release-Workflow', () => {
  it('gibt global kein Schreibrecht', () => {
    expect(code(head)).not.toMatch(/contents:\s*write/);
  });

  it('baut und testet nur mit Leserecht und ohne gespeicherten Token', () => {
    const build = code(job('build'));
    expect(build).not.toBe('');
    expect(build).toMatch(/permissions:\s*\n\s+contents:\s*read/);
    expect(build).not.toMatch(/contents:\s*write/);
    expect(build).toMatch(/persist-credentials:\s*false/);
    expect(build).toMatch(/npm ci/);
    expect(build).toMatch(/actions\/upload-artifact@/);
    // „Alle Jobs erneut ausführen“ scheitert nicht am schon vorhandenen Artefakt
    expect(build).toMatch(/overwrite:\s*true/);
    // Kein Token für gh im Build-Job
    expect(build).not.toMatch(/GH_TOKEN|github\.token|secrets\./);
  });

  it('veröffentlicht in einem eigenen Job ohne npm und ohne Checkout', () => {
    const publish = code(job('publish'));
    expect(publish).not.toBe('');
    // Veröffentlicht wird nur das signierte Paket
    expect(publish).toMatch(/needs:\s*sign/);
    expect(publish).toMatch(/name:\s*release-signed/);
    expect(publish).toMatch(/contents:\s*write/);
    expect(publish).toMatch(/actions\/download-artifact@/);
    expect(publish).not.toMatch(/\bnpm\b|\bnpx\b|\bnode\b/);
    expect(publish).not.toMatch(/actions\/checkout@|actions\/setup-node@/);
  });

  it('signiert das Manifest in einem eigenen Job: sieht das Secret, installiert nichts und darf nichts veröffentlichen', () => {
    const sign = code(job('sign'));
    expect(sign).not.toBe('');
    expect(sign).toMatch(/needs:\s*build/);
    expect(sign).toMatch(/permissions:\s*\n\s+contents:\s*read/);
    expect(sign).not.toMatch(/contents:\s*write/);
    expect(sign).toMatch(/persist-credentials:\s*false/);
    expect(sign).toMatch(/ELYSIUM_RELEASE_SIGNING_KEY:\s*\$\{\{\s*secrets\.ELYSIUM_RELEASE_SIGNING_KEY\s*\}\}/);
    expect(sign).toMatch(/node scripts\/sign-release\.mjs out/);
    // Geprüft wird gegen den Schlüssel des vorigen Releases – dafür braucht der Job alle Tags (kein flacher Klon)
    expect(sign).toMatch(/fetch-depth:\s*0/);
    expect(sign).not.toMatch(/\bnpm\b|\bnpx\b|GH_TOKEN|github\.token/);
    // Das Secret sieht nur dieser Job
    for (const other of ['build', 'publish']) expect(code(job(other))).not.toMatch(/ELYSIUM_RELEASE_SIGNING_KEY/);
  });

  it('überschreibt keine Dateien eines bereits veröffentlichten Releases', () => {
    const publish = code(job('publish'));
    // Prüft vor dem Hochladen, ob das Release noch ein Entwurf ist und schon Dateien hat
    expect(publish).toMatch(/isDraft/);
    expect(publish).toMatch(/assets/);
    const guard = publish.indexOf('isDraft');
    const upload = publish.indexOf('gh release upload');
    expect(upload).toBeGreaterThan(guard);
  });

  it('bindet alle Actions an einen festen Commit', () => {
    const uses = [...code(yml).matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });
});
