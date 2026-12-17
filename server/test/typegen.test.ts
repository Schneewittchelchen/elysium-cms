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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-types-'));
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
    // site.frontends bleibt im Typ (immer leer, veraltet) – Frontends, die es lesen, kompilieren weiter
    expect(types).toMatch(/@deprecated[^\n]*\n\s*frontends: \{ name: string; url: string \}\[\];/);

    // Eine echte Seite aus der Auslieferung muss ohne Typfehler in die erzeugten Typen passen …
    const page = (await t.req({ method: 'GET', url: '/page' })).body;
    const usage = `import type { ElysiumPageResponse, ElysiumElement } from './elysium';
const res: ElysiumPageResponse = ${page};
function headline(el: ElysiumElement): string | null {
  // … und der Typ entscheidet über die Form der Daten
  if (el.type === 'hero') return el.data.headline;
  if (el.type === 'text-image') return el.data.image ? el.data.image.url : null;
  return null;
}
export const first = res.page.elements.map(headline);
`;
    expect(check({ 'elysium.ts': types, 'usage.ts': usage })).toEqual([]);
    // … ein falscher Zugriff fällt auf
    expect(check({ 'elysium.ts': types, 'bad.ts': `import type { ElysiumElement } from './elysium';\nexport const f = (el: ElysiumElement) => (el.type === 'hero' ? el.data.gibtEsNicht : null);\n` }).join(' ')).toContain('gibtEsNicht');
  // Der TypeScript-Compiler braucht hier einige Sekunden – unter Last mehr als das übliche Zeitlimit
  }, 30_000);

  it('liefert für einen Elementtyp ein Vue-Gerüst mit allen Feldern', async () => {
    t = await createTestApp({ demo: true });
    const res = (await t.req({ method: 'GET', url: '/api/admin/content-types/text-image/component', cookie: t.token })).json() as { file: string; code: string };
    expect(res.file).toBe('TextImage.vue');
    expect(res.code).toContain("import type { TextImageData } from '~/types/elysium';");
    expect(res.code).toContain('<h2 v-if="data.headline" :data-elysium-field="`${fp ?? \'\'}headline`">{{ data.headline }}</h2>');
    expect(res.code).toContain('<ElysiumRichText v-if="data.body" :doc="data.body" :field="`${fp ?? \'\'}body`" />');
    expect(res.code).toContain('<ElysiumImage v-if="data.image" :image="data.image" :width="1200" />');
    // Listen und verschachtelte Elemente
    const faq = (await t.req({ method: 'GET', url: '/api/admin/content-types/faq/component', cookie: t.token })).json() as { code: string };
    expect(faq.code).toContain('v-for="(item, i) in data.items" :key="item._uid ?? i"');
    const columns = (await t.req({ method: 'GET', url: '/api/admin/content-types/columns/component', cookie: t.token })).json() as { code: string };
    expect(columns.code).toContain('<ElysiumElements :elements="data.left ?? []" nested :prefix="`${fp ?? \'\'}left.`" />');
  });

  type Scaffold = { file: string; code: string; framework: string; folder: string };
  const scaffold = async (key: string, framework?: string) => {
    const res = await t.req({ method: 'GET', url: `/api/admin/content-types/${key}/component${framework ? `?framework=${framework}` : ''}`, cookie: t.token });
    return { status: res.statusCode, body: res.json() as Scaffold };
  };

  it('erzeugt das Gerüst für das Framework des Frontends – ohne Angabe für das in den Einstellungen gewählte', async () => {
    t = await createTestApp({ demo: true });
    // Ohne Einstellung bleibt es beim bisherigen Gerüst (Nuxt)
    expect((await scaffold('text-image')).body).toMatchObject({ file: 'TextImage.vue', framework: 'nuxt', folder: 'app/components/elysium/elements' });

    const vue = (await scaffold('text-image', 'vue')).body;
    expect(vue).toMatchObject({ file: 'TextImage.vue', framework: 'vue', folder: 'src/components/elysium/elements' });
    expect(vue.code).toContain("import type { TextImageData } from '@/types/elysium';");
    expect(vue.code).toContain('<ElysiumRichText v-if="data.body" :doc="data.body" :field="`${fp ?? \'\'}body`" />');

    expect((await scaffold('text-image', 'svelte')).status).toBe(422);

    // Das Framework steht in den Einstellungen der Website …
    const settings = (await t.req({ method: 'GET', url: '/api/admin/settings', cookie: t.token })).json() as Record<string, unknown>;
    expect(settings.framework).toBe('nuxt');
    expect((await t.req({ method: 'PUT', url: '/api/admin/settings', cookie: t.token, payload: { ...settings, framework: 'svelte' } })).statusCode).toBe(422);
    expect((await t.req({ method: 'PUT', url: '/api/admin/settings', cookie: t.token, payload: { ...settings, framework: 'vue' } })).statusCode).toBe(200);
    // … und gilt dann, wenn nichts anderes gewünscht ist
    expect((await scaffold('text-image')).body).toMatchObject({ framework: 'vue', folder: 'src/components/elysium/elements' });
    expect((await scaffold('text-image', 'nuxt')).body.code).toContain("from '~/types/elysium';");
  });

  it('erzeugt für Angular eine Komponente, deren Host die Section selbst ist', async () => {
    t = await createTestApp({ demo: true });
    const faq = (await scaffold('faq', 'angular')).body;
    expect(faq).toMatchObject({ file: 'faq.component.ts', framework: 'angular', folder: 'src/app/elysium/elements' });
    expect(faq.code).toContain("selector: 'section[elysium-faq]'");
    expect(faq.code).toContain("import type { FaqData } from '../../../types/elysium';");
    expect(faq.code).toContain('export class FaqElement {');
    expect(faq.code).toContain('@for (item of data().items; track item._uid ?? i; let i = $index) {');
    expect(faq.code).toContain(`<p [attr.data-elysium-field]="fp() + 'items.' + i + '.' + 'question'">{{ item.question }}</p>`);
    // Nur einbinden, was die Komponente braucht
    expect(faq.code).not.toContain('imports:');
    const columns = (await scaffold('columns', 'angular')).body.code;
    expect(columns).toContain('imports: [forwardRef(() => ElysiumElements)],');
    expect(columns).toContain(`<elysium-elements [elements]="data().left ?? []" nested [prefix]="fp() + 'left.'" />`);
    const hero = (await scaffold('hero', 'angular')).body.code;
    expect(hero).toContain('imports: [ElysiumImage, ElysiumLink],');
    expect(hero).toContain('<a [elysiumLink]="data().ctaLink">Button-Link</a>');
  });

  it('erzeugt für React und Next.js dieselbe Komponente', async () => {
    t = await createTestApp({ demo: true });
    const faq = (await scaffold('faq', 'react')).body;
    expect(faq).toMatchObject({ file: 'Faq.tsx', framework: 'react', folder: 'src/components/elysium/elements' });
    expect(faq.code).toContain("import type { FaqData } from '@/types/elysium';");
    expect(faq.code).toContain("export default function Faq({ data, fp = '', attrs }: ElysiumElementProps<FaqData>) {");
    // Anker und Markierung für die Vorschau liegen auf dem äußersten Knoten
    expect(faq.code).toContain('<section {...attrs} className="container el-faq">');
    expect(faq.code).toContain('{data.headline && <h2 data-elysium-field={`${fp}headline`}>{data.headline}</h2>}');
    expect(faq.code).toContain('{data.items.map((item, i) => (');
    expect(faq.code).toContain('<li key={item._uid ?? i}>');
    expect(faq.code).toContain('{item.question && <p data-elysium-field={`${fp}items.${i}.question`}>{item.question}</p>}');
    const columns = (await scaffold('columns', 'react')).body.code;
    expect(columns).toContain("import { ElysiumElements, type ElysiumElementProps } from '@/components/elysium/Elements';");
    expect(columns).toContain('<ElysiumElements elements={data.left ?? []} nested prefix={`${fp}left.`} />');
    const hero = (await scaffold('hero', 'react')).body.code;
    expect(hero).toContain("import { ElysiumLink } from '@/components/elysium/Link';");
    expect(hero).toContain('{data.ctaLink && <ElysiumLink link={data.ctaLink}>Button-Link</ElysiumLink>}');
    const next = (await scaffold('hero', 'next')).body;
    expect(next).toMatchObject({ file: 'Hero.tsx', framework: 'next', folder: 'src/components/elysium/elements' });
    expect(next.code).toBe(hero);
  });

  it('lässt sich von Bezeichnungen nicht aus dem Gerüst bringen', async () => {
    t = await createTestApp({ demo: true });
    const tricky = '`${process.exit(1)}` {{ boese }} */ --> </script> @if C:\\u00zz\\1\\n';
    const res = await t.req({
      method: 'POST',
      url: '/api/admin/content-types',
      cookie: t.token,
      payload: {
        key: 'tricky',
        name: tricky,
        description: tricky,
        kind: 'element',
        fields: [
          { key: 'title', label: tricky, type: 'text' },
          { key: 'link', label: tricky, type: 'link' },
          { key: 'flag', label: tricky, type: 'boolean' },
          { key: 'rows', label: tricky, type: 'repeater', fields: [{ key: 'text', label: tricky, type: 'text' }, { key: 'kind', label: tricky, type: 'select', options: [{ value: 'a', label: tricky }] }] },
        ],
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    const ng = (await scaffold('tricky', 'angular')).body.code;
    // Genau ein Template-String, nichts darin wird ausgewertet oder beendet ihn vorzeitig
    // (die Kommentarzeile über der Komponente darf die Bezeichnung wörtlich nennen)
    const code = ng.split('\n').filter((line) => !line.startsWith('// ')).join('\n');
    expect(code.split('`').length - 1).toBe(2);
    expect(code).not.toContain('${');
    expect(code).not.toContain('{{ boese }}');
    expect(code).not.toContain('*/ -->');
    expect(code).not.toContain('</script>');
    // Das „@if“ aus der Bezeichnung öffnet keinen Block: Es steht nur dort, wo das Gerüst selbst eine Bedingung setzt
    expect(code).not.toMatch(/boese.*@/);
    expect(ng).toContain(`[attr.data-elysium-field]="fp() + 'rows.' + i + '.' + 'text'"`);

    // React: Die Bezeichnung steht nur in Kommentaren und als Text – nie als Ausdruck oder Tag
    const react = (await scaffold('tricky', 'react')).body.code;
    const outsideComments = react.replace(/\{\/\*.*?\*\/\}/g, '').split('\n').filter((line) => !line.startsWith('// ')).join('\n');
    expect(outsideComments).not.toContain('${process');
    expect(outsideComments).not.toContain('{{');
    expect(outsideComments).not.toContain('</script');

    // Und was herauskommt, ist in jedem Framework gültiger Code
    const syntaxErrors = (file: string, source: string) =>
      (ts.transpileModule(source, { fileName: file, reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ES2022 } }).diagnostics ?? []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '));
    expect(syntaxErrors('Tricky.tsx', react)).toEqual([]);
    expect(syntaxErrors('tricky.component.ts', ng)).toEqual([]);
    for (const key of ['hero', 'text-image', 'faq', 'gallery', 'columns', 'cta']) {
      expect(syntaxErrors('X.tsx', (await scaffold(key, 'react')).body.code), key).toEqual([]);
      expect(syntaxErrors('x.component.ts', (await scaffold(key, 'angular')).body.code), key).toEqual([]);
    }
  });

  it('merkt sich das Framework, das bei der Installation gewählt wurde', async () => {
    t = await createTestApp({ install: false });
    const res = await t.req({
      method: 'POST',
      url: '/api/install',
      payload: { token: 'test-install-token', site: { name: 'Testseite', framework: 'vue' }, admin: { name: 'Ada Admin', email: 'ada@example.com', password: 'sehr-geheim-123' }, demoContent: true },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(t.ctx.settings.site().framework).toBe('vue');
  });
});
