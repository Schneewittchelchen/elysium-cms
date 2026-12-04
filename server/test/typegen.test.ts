import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

/** Aus den Inhaltstypen erzeugter Code fürs Frontend: muss gültiges, strenges TypeScript sein und zur Auslieferung passen. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

/** Prüft Dateien mit dem TypeScript-Compiler (strict) und gibt die Fehlermeldungen zurück */
function check(files: Record<string, string>): string[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mediend-types-'));
  try {
    for (const [name, code] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), code);
    const program = ts.createProgram(Object.keys(files).map((f) => path.join(dir, f)), { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true });
    return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('TypeScript-Typen und Vue-Gerüst', () => {
  it('erzeugt Typen, die zu dem passen, was die Delivery-API liefert', async () => {
    t = await createTestApp({ demo: true });
    const res = await t.req({ method: 'GET', url: '/api/delivery/types.ts' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    const types = res.body;
    expect(types).toContain('export interface TextImageData {');
    expect(types).toContain("imagePosition: \"left\" | \"right\" | null;");
    expect(types).toContain("'text-image': TextImageData;".replace(/'/g, '"'));

    // Eine echte Seite aus der Auslieferung muss ohne Typfehler in die erzeugten Typen passen …
    const page = (await t.req({ method: 'GET', url: '/page' })).body;
    const usage = `import type { MediendPageResponse, MediendElement } from './mediend';
const res: MediendPageResponse = ${page};
function headline(el: MediendElement): string | null {
  // … und der Typ entscheidet über die Form der Daten
  if (el.type === 'hero') return el.data.headline;
  if (el.type === 'text-image') return el.data.image ? el.data.image.url : null;
  return null;
}
export const first = res.page.elements.map(headline);
`;
    expect(check({ 'mediend.ts': types, 'usage.ts': usage })).toEqual([]);
    // … ein falscher Zugriff fällt auf
    expect(check({ 'mediend.ts': types, 'bad.ts': `import type { MediendElement } from './mediend';\nexport const f = (el: MediendElement) => (el.type === 'hero' ? el.data.gibtEsNicht : null);\n` }).join(' ')).toContain('gibtEsNicht');
  // Der TypeScript-Compiler braucht hier einige Sekunden – unter Last mehr als das übliche Zeitlimit
  }, 30_000);

  it('liefert für einen Elementtyp ein Vue-Gerüst mit allen Feldern', async () => {
    t = await createTestApp({ demo: true });
    const res = (await t.req({ method: 'GET', url: '/api/admin/content-types/text-image/component', cookie: t.token })).json() as { file: string; code: string };
    expect(res.file).toBe('TextImage.vue');
    expect(res.code).toContain("import type { TextImageData } from '~/types/mediend';");
    expect(res.code).toContain('<h2 v-if="data.headline" :data-mediend-field="`${fp ?? \'\'}headline`">{{ data.headline }}</h2>');
    expect(res.code).toContain('<MediendRichText v-if="data.body" :doc="data.body" :field="`${fp ?? \'\'}body`" />');
    expect(res.code).toContain('<MediendImage v-if="data.image" :image="data.image" :width="1200" />');
    // Listen und verschachtelte Elemente
    const faq = (await t.req({ method: 'GET', url: '/api/admin/content-types/faq/component', cookie: t.token })).json() as { code: string };
    expect(faq.code).toContain('v-for="(item, i) in data.items" :key="item._uid ?? i"');
    const columns = (await t.req({ method: 'GET', url: '/api/admin/content-types/columns/component', cookie: t.token })).json() as { code: string };
    expect(columns.code).toContain('<MediendElements :elements="data.left ?? []" nested :prefix="`${fp ?? \'\'}left.`" />');
  });
});
