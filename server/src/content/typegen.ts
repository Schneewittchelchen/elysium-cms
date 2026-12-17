import type { FrontendFramework } from '../core/settings';
import type { ContentTypeDef } from '../core/types';
import type { FieldDef } from './fields';

/**
 * Code für Frontends aus den Inhaltstypen: TypeScript-Typen für alles, was die Delivery-API liefert, und ein
 * Gerüst für die Komponente eines Elementtyps – passend zum Framework des Frontends und zu den Vorlagen unter
 * starters/. Beides spiegelt genau die Form, in der die Auslieferung die Felder ausgibt (siehe
 * DeliveryService.resolveFields) – leere oder unpassende Werte kommen als null.
 */

/** „text-image“ → „TextImage“ */
export function pascal(key: string): string {
  const name = key
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase() + p.slice(1))
    .join('');
  return /^[A-Za-z]/.test(name) ? name : `T${name}`;
}
const prop = (key: string) => (/^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key));
const literal = (v: string) => JSON.stringify(v);
// Text für Kommentare im erzeugten Code: ohne Zeilenumbrüche und ohne Zeichen, die einen Kommentar beenden (JS und HTML)
const commentText = (v: string) => v.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\*\//g, '* /').replace(/--/g, '–').replace(/</g, '‹').replace(/>/g, '›');

function fieldType(f: FieldDef, types: Map<string, ContentTypeDef>, indent: string): string {
  switch (f.type) {
    case 'text':
    case 'textarea':
    case 'date':
      return 'string | null';
    case 'richtext':
      return 'ElysiumRichText | null';
    case 'number':
      return 'number | null';
    case 'boolean':
      return 'boolean | null';
    case 'select': {
      const one = f.options?.length ? f.options.map((o) => literal(o.value)).join(' | ') : 'string';
      return f.multiple ? `(${one})[] | null` : `${one} | null`;
    }
    case 'link':
      return 'ElysiumLink | null';
    case 'media':
      return 'ElysiumMedia | null';
    case 'repeater':
      return `{\n${indent}  _uid?: string;\n${fieldLines(f.fields ?? [], types, `${indent}  `)}${indent}}[]`;
    case 'blocks': {
      const allowed = (f.allowedTypes ?? []).filter((k) => types.get(k)?.kind === 'element');
      return allowed.length ? `ElysiumBlock<${allowed.map(literal).join(' | ')}>[]` : 'ElysiumBlock[]';
    }
    case 'record': {
      const target = f.recordType && types.get(f.recordType)?.kind === 'record' ? `ElysiumRecord<${literal(f.recordType)}>` : 'ElysiumRecord';
      return f.multiple ? `${target}[]` : `${target} | null`;
    }
    default:
      return 'unknown';
  }
}

function fieldLines(fields: FieldDef[], types: Map<string, ContentTypeDef>, indent: string): string {
  return fields
    .map((f) => {
      const doc = commentText([f.label, f.help].filter(Boolean).join(' – '));
      return `${doc ? `${indent}/** ${doc} */\n` : ''}${indent}${prop(f.key)}: ${fieldType(f, types, indent)};\n`;
    })
    .join('');
}

const dataName = (t: ContentTypeDef) => `${pascal(t.key)}${t.kind === 'record' ? 'Record' : ''}Data`;

/** Eine Datei mit allen Typen – gedacht als `types/elysium.ts` im Frontend */
export function generateTypes(all: ContentTypeDef[]): string {
  const types = new Map(all.map((t) => [t.key, t]));
  const elements = all.filter((t) => t.kind === 'element');
  const records = all.filter((t) => t.kind === 'record');
  const map = (list: ContentTypeDef[]) => (list.length ? `\n${list.map((t) => `  ${prop(t.key)}: ${dataName(t)};\n`).join('')}` : '');

  return `// Erzeugt von Elysium CMS aus den Inhaltstypen – nicht von Hand ändern.
// Neu erzeugen: GET /api/delivery/types.ts (oder im Backend unter Inhaltstypen → „TypeScript-Typen“).

export interface ElysiumMedia {
  id: number;
  url: string;
  alt: string;
  mime: string;
  width: number | null;
  height: number | null;
  /** Fokuspunkt für Zuschnitte (0–1) */
  focus: { x: number; y: number };
  name: string;
}

export type ElysiumLink =
  | { type: 'page'; pageId: number; path: string; title: string; newTab: boolean }
  | { type: 'url'; url: string; newTab: boolean };

export interface ElysiumRichTextNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: ElysiumRichTextNode[];
}
export interface ElysiumRichText {
  type: 'doc';
  content?: ElysiumRichTextNode[];
}

// ---------------------------------------------------------------- Content-Elemente

${elements.map((t) => `/** ${commentText([t.name, t.description].filter(Boolean).join(' – '))} */\nexport interface ${dataName(t)} {\n${fieldLines(t.fields, types, '  ')}}\n`).join('\n')}
/** Schlüssel des Inhaltstyps → Form seiner Daten */
export interface ElysiumElementMap {${map(elements)}}
export type ElysiumElementType = keyof ElysiumElementMap;

/** Ein Element einer Seite – \`type\` entscheidet, welche Form \`data\` hat */
export type ElysiumElement<K extends ElysiumElementType = ElysiumElementType> = {
  [T in K]: { id: number; type: T; anchor?: string; data: ElysiumElementMap[T] };
}[K];

/** Ein verschachteltes Element (Feldart „Elemente“, z. B. in Spalten) */
export type ElysiumBlock<K extends ElysiumElementType = ElysiumElementType> = {
  [T in K]: { id: string; type: T; data: ElysiumElementMap[T] };
}[K];

// ---------------------------------------------------------------- Datensätze (Sammlungen)

${records.map((t) => `/** ${commentText([t.name, t.description].filter(Boolean).join(' – '))} */\nexport interface ${dataName(t)} {\n${fieldLines(t.fields, types, '  ')}}\n`).join('\n')}
export interface ElysiumRecordMap {${map(records)}}
export type ElysiumRecordType = keyof ElysiumRecordMap;

export type ElysiumRecord<K extends ElysiumRecordType = ElysiumRecordType> = {
  [T in K]: { id: number; type: T; title: string; publishedAt: string | null; updatedAt?: string; data: ElysiumRecordMap[T]; partial?: boolean };
}[K];

export interface ElysiumRecordList<K extends ElysiumRecordType = ElysiumRecordType> {
  type: { key: K; name: string };
  total: number;
  limit: number;
  offset: number;
  items: ElysiumRecord<K>[];
}

// ---------------------------------------------------------------- Seiten & Navigation

export interface ElysiumPageLink {
  id: number;
  title: string;
  path: string;
}

export interface ElysiumNavItem extends ElysiumPageLink {
  kind: 'page' | 'link' | 'folder';
  url?: string;
  newTab?: boolean;
  children: ElysiumNavItem[];
}

export interface ElysiumPage {
  id: number;
  title: string;
  slug: string;
  path: string;
  lang: string;
  alternates: { lang: string; path: string }[];
  kind: 'page' | 'link' | 'folder';
  status: 'draft' | 'published';
  meta: {
    seoTitle: string;
    seoDescription: string;
    noIndex: boolean;
    ogImage: ElysiumMedia | null;
    navTitle: string;
    /** Nur bei Seiten der Art „Link“ */
    url?: string | null;
    newTab?: boolean;
  };
  publishedAt: string | null;
  updatedAt: string;
  breadcrumbs: ElysiumPageLink[];
  children: ElysiumPageLink[];
  elements: ElysiumElement[];
}

/** Antwort von GET /page/… */
export interface ElysiumPageResponse {
  site: {
    name: string;
    /** @deprecated Immer leer: Die Adressen der Websites stehen nicht in öffentlichen Antworten. Wird entfernt. */
    frontends: { name: string; url: string }[];
    languages: { code: string; name: string }[];
    defaultLanguage: string;
  };
  page: ElysiumPage;
  /** Nur, wenn „Navigation mitliefern“ eingeschaltet ist */
  navigation?: ElysiumNavItem[];
}

/** Antwort von GET /api/delivery/search */
export interface ElysiumSearchResponse {
  query: string;
  total: number;
  results: ({ title: string; snippet: string; score: number } & ({ kind: 'page'; id: number; path: string; lang: string } | { kind: 'record'; id: number; type: ElysiumRecordType }))[];
}
`;
}

// ---------------------------------------------------------------- Vue-Gerüst für einen Elementtyp

function fieldMarkup(f: FieldDef, source: string, path: string, indent: string): string {
  const value = `${source}.${f.key}`;
  const field = `:data-elysium-field="\`${path}${f.key}\`"`;
  switch (f.type) {
    case 'text':
      return `${indent}<p v-if="${value}" ${field}>{{ ${value} }}</p>\n`;
    case 'textarea':
      return `${indent}<p v-if="${value}" class="multiline" ${field}>{{ ${value} }}</p>\n`;
    case 'richtext':
      return `${indent}<ElysiumRichText v-if="${value}" :doc="${value}" :field="\`${path}${f.key}\`" />\n`;
    case 'number':
    case 'date':
      return `${indent}<span v-if="${value} != null">{{ ${value} }}</span>\n`;
    case 'boolean':
      return `${indent}<!-- ${commentText(f.label)}: ${value} (true/false) -->\n`;
    case 'select':
      return `${indent}<!-- ${commentText(f.label)}: ${value}${f.options?.length ? ` (${commentText(f.options.map((o) => o.value).join(' | '))})` : ''} – z. B. als Klasse verwenden -->\n`;
    case 'link':
      return `${indent}<ElysiumLink v-if="${value}" :link="${value}">${commentText(f.label).replace(/[{}&]/g, ' ')}</ElysiumLink>\n`;
    case 'media':
      return `${indent}<ElysiumImage v-if="${value}" :image="${value}" :width="1200" />\n`;
    case 'repeater': {
      const item = 'item';
      const inner = (f.fields ?? []).map((sub) => fieldMarkup(sub, item, `${path}${f.key}.\${i}.`, `${indent}    `)).join('');
      return `${indent}<ul v-if="${value}?.length">\n${indent}  <li v-for="(${item}, i) in ${value}" :key="${item}._uid ?? i">\n${inner}${indent}  </li>\n${indent}</ul>\n`;
    }
    case 'blocks':
      return `${indent}<ElysiumElements :elements="${value} ?? []" nested :prefix="\`${path}${f.key}.\`" />\n`;
    case 'record':
      return f.multiple
        ? `${indent}<ul v-if="${value}?.length">\n${indent}  <li v-for="rec in ${value}" :key="rec.id">{{ rec.title }}</li>\n${indent}</ul>\n`
        : `${indent}<p v-if="${value}">{{ ${value}.title }}</p>\n`;
    default:
      return '';
  }
}

/**
 * Startpunkt für die Vue-Komponente eines Elementtyps: alle Felder sind schon angebunden (samt Pfaden für die
 * Inline-Bearbeitung in der Vorschau) – Aufbau und Gestaltung macht man danach selbst.
 */
export function generateVueComponent(type: ContentTypeDef, typesImport = '~/types/elysium'): string {
  const name = pascal(type.key);
  const first = type.fields.find((f) => f.type === 'text');
  const rest = type.fields.filter((f) => f !== first);
  const heading = first ? `    <h2 v-if="data.${first.key}" :data-elysium-field="\`\${fp ?? ''}${first.key}\`">{{ data.${first.key} }}</h2>\n` : '';
  return `<script setup lang="ts">
// Inhaltstyp „${commentText(type.name)}“ (${type.key}) – Gerüst aus Elysium CMS. In der Zuordnung eintragen: '${type.key}': ${name}
import type { ${dataName(type)} } from '${typesImport}';

/** fp: Feldpfad-Präfix – nur gesetzt, wenn das Element verschachtelt ist (für die Inline-Bearbeitung) */
defineProps<{ data: ${dataName(type)}; fp?: string }>();
</script>

<template>
  <section class="container el-${type.key}">
${heading}${rest.map((f) => fieldMarkup(f, 'data', "${fp ?? ''}", '    ')).join('')}  </section>
</template>

<style scoped>
.el-${type.key} {
}
</style>
`;
}

// ---------------------------------------------------------------- Angular-Gerüst für einen Elementtyp

/**
 * Text, der in einem Template steht (zwischen Tags oder in einem Kommentar): ohne Zeichen, die dort oder im
 * umgebenden Template-String eine Bedeutung haben
 */
const plainText = (v: string) => commentText(v).replace(/[{}&@`$\\]/g, ' ').replace(/\s+/g, ' ').trim();

interface AngularUse {
  image: boolean;
  link: boolean;
  richText: boolean;
  elements: boolean;
}

/** `path`: Ausdruck im Template, der den Feldpfad bis hierher ergibt, z. B. `fp()` oder `fp() + 'items.' + i + '.'` */
function angularMarkup(f: FieldDef, source: string, path: string, indent: string, use: AngularUse): string {
  const value = `${source}.${f.key}`;
  const field = `[attr.data-elysium-field]="${path} + '${f.key}'"`;
  const when = (condition: string, inner: string) => `${indent}@if (${condition}) {\n${inner}${indent}}\n`;
  switch (f.type) {
    case 'text':
      return when(value, `${indent}  <p ${field}>{{ ${value} }}</p>\n`);
    case 'textarea':
      return when(value, `${indent}  <p class="multiline" ${field}>{{ ${value} }}</p>\n`);
    case 'richtext':
      use.richText = true;
      return when(value, `${indent}  <elysium-rich-text [doc]="${value}" [field]="${path} + '${f.key}'" />\n`);
    case 'number':
    case 'date':
      return when(`${value} != null`, `${indent}  <span>{{ ${value} }}</span>\n`);
    case 'boolean':
      return `${indent}<!-- ${plainText(f.label)}: ${value} (true/false) -->\n`;
    case 'select':
      return `${indent}<!-- ${plainText(f.label)}: ${value}${f.options?.length ? ` (${plainText(f.options.map((o) => o.value).join(' | '))})` : ''} – z. B. als Klasse verwenden -->\n`;
    case 'link':
      use.link = true;
      return when(value, `${indent}  <a [elysiumLink]="${value}">${plainText(f.label)}</a>\n`);
    case 'media':
      use.image = true;
      return when(value, `${indent}  <elysium-image [image]="${value}" [width]="1200" />\n`);
    case 'repeater': {
      // Listen lassen sich nicht verschachteln – „item“ und „i“ gibt es deshalb nur einmal
      const inner = (f.fields ?? []).map((sub) => angularMarkup(sub, 'item', `${path} + '${f.key}.' + i + '.'`, `${indent}        `, use)).join('');
      return when(
        `${value}?.length`,
        `${indent}  <ul>\n${indent}    @for (item of ${value}; track item._uid ?? i; let i = $index) {\n${indent}      <li>\n${inner}${indent}      </li>\n${indent}    }\n${indent}  </ul>\n`,
      );
    }
    case 'blocks':
      use.elements = true;
      return `${indent}<elysium-elements [elements]="${value} ?? []" nested [prefix]="${path} + '${f.key}.'" />\n`;
    case 'record':
      return f.multiple
        ? when(`${value}?.length`, `${indent}  <ul>\n${indent}    @for (rec of ${value}; track rec.id) {\n${indent}      <li>{{ rec.title }}</li>\n${indent}    }\n${indent}  </ul>\n`)
        : // „as rec“: Hinter einem Signal-Aufruf (data()) merkt sich das Template sonst nicht, dass der Wert nicht null ist
          `${indent}@if (${value}; as rec) {\n${indent}  <p>{{ rec.title }}</p>\n${indent}}\n`;
    default:
      return '';
  }
}

/** Startpunkt für die Angular-Komponente eines Elementtyps – passend zur Vorlage starters/angular */
export function generateAngularComponent(type: ContentTypeDef): string {
  const name = `${pascal(type.key)}Element`;
  const first = type.fields.find((f) => f.type === 'text');
  const rest = type.fields.filter((f) => f !== first);
  const use: AngularUse = { image: false, link: false, richText: false, elements: false };
  const heading = first ? `    @if (data().${first.key}) {\n      <h2 [attr.data-elysium-field]="fp() + '${first.key}'">{{ data().${first.key} }}</h2>\n    }\n` : '';
  const body = rest.map((f) => angularMarkup(f, 'data()', 'fp()', '    ', use)).join('');
  const imports = [
    ...(use.elements ? ['forwardRef(() => ElysiumElements)'] : []),
    ...(use.image ? ['ElysiumImage'] : []),
    ...(use.link ? ['ElysiumLink'] : []),
    ...(use.richText ? ['ElysiumRichText'] : []),
  ];
  return `import { Component, ${use.elements ? 'forwardRef, ' : ''}input } from '@angular/core';
import type { ${dataName(type)} } from '../../../types/elysium';
${use.elements ? "import { ElysiumElements } from '../elements.component';\n" : ''}${use.image ? "import { ElysiumImage } from '../image.component';\n" : ''}${use.link ? "import { ElysiumLink } from '../link.component';\n" : ''}${use.richText ? "import { ElysiumRichText } from '../rich-text.component';\n" : ''}
// Inhaltstyp „${commentText(type.name)}“ (${type.key}) – Gerüst aus Elysium CMS. In elements.component.ts eintragen: '${type.key}': ${name}
/** fp: Feldpfad-Präfix – nur gesetzt, wenn das Element verschachtelt ist (für die Inline-Bearbeitung) */
@Component({
  selector: 'section[elysium-${type.key}]',
${imports.length ? `  imports: [${imports.join(', ')}],\n` : ''}  host: { class: 'container el-${type.key}' },
  template: \`
${heading}${body}  \`,
})
export class ${name} {
  readonly data = input.required<${dataName(type)}>();
  readonly fp = input('');
}
`;
}

// ---------------------------------------------------------------- React-Gerüst für einen Elementtyp (React und Next.js)

interface ReactUse {
  image: boolean;
  link: boolean;
  richText: boolean;
  elements: boolean;
}

/** `path`: Inhalt eines Template-Strings, der den Feldpfad bis hierher ergibt, z. B. `${fp}` oder `${fp}items.${i}.` */
function reactMarkup(f: FieldDef, source: string, path: string, indent: string, use: ReactUse): string {
  const value = `${source}.${f.key}`;
  const field = `data-elysium-field={\`${path}${f.key}\`}`;
  switch (f.type) {
    case 'text':
      return `${indent}{${value} && <p ${field}>{${value}}</p>}\n`;
    case 'textarea':
      return `${indent}{${value} && <p className="multiline" ${field}>{${value}}</p>}\n`;
    case 'richtext':
      use.richText = true;
      return `${indent}{${value} && <ElysiumRichText doc={${value}} field={\`${path}${f.key}\`} />}\n`;
    case 'number':
    case 'date':
      return `${indent}{${value} != null && <span>{${value}}</span>}\n`;
    case 'boolean':
      return `${indent}{/* ${commentText(f.label)}: ${value} (true/false) */}\n`;
    case 'select':
      return `${indent}{/* ${commentText(f.label)}: ${value}${f.options?.length ? ` (${commentText(f.options.map((o) => o.value).join(' | '))})` : ''} – z. B. als Klasse verwenden */}\n`;
    case 'link':
      use.link = true;
      return `${indent}{${value} && <ElysiumLink link={${value}}>${plainText(f.label)}</ElysiumLink>}\n`;
    case 'media':
      use.image = true;
      return `${indent}{${value} && <ElysiumImage image={${value}} width={1200} />}\n`;
    case 'repeater': {
      // Listen lassen sich nicht verschachteln – „item“ und „i“ gibt es deshalb nur einmal
      const inner = (f.fields ?? []).map((sub) => reactMarkup(sub, 'item', `${path}${f.key}.\${i}.`, `${indent}        `, use)).join('');
      return `${indent}{!!${value}?.length && (\n${indent}  <ul>\n${indent}    {${value}.map((item, i) => (\n${indent}      <li key={item._uid ?? i}>\n${inner}${indent}      </li>\n${indent}    ))}\n${indent}  </ul>\n${indent})}\n`;
    }
    case 'blocks':
      use.elements = true;
      return `${indent}<ElysiumElements elements={${value} ?? []} nested prefix={\`${path}${f.key}.\`} />\n`;
    case 'record':
      return f.multiple
        ? `${indent}{!!${value}?.length && (\n${indent}  <ul>\n${indent}    {${value}.map((rec) => (\n${indent}      <li key={rec.id}>{rec.title}</li>\n${indent}    ))}\n${indent}  </ul>\n${indent})}\n`
        : `${indent}{${value} && <p>{${value}.title}</p>}\n`;
    default:
      return '';
  }
}

/** Startpunkt für die React-Komponente eines Elementtyps – passend zu den Vorlagen starters/react und starters/next */
export function generateReactComponent(type: ContentTypeDef): string {
  const name = pascal(type.key);
  const first = type.fields.find((f) => f.type === 'text');
  const rest = type.fields.filter((f) => f !== first);
  const use: ReactUse = { image: false, link: false, richText: false, elements: false };
  const heading = first ? `      {data.${first.key} && <h2 data-elysium-field={\`\${fp}${first.key}\`}>{data.${first.key}}</h2>}\n` : '';
  const body = rest.map((f) => reactMarkup(f, 'data', '${fp}', '      ', use)).join('');
  return `import type { ${dataName(type)} } from '@/types/elysium';
${use.elements ? "import { ElysiumElements, type ElysiumElementProps } from '@/components/elysium/Elements';" : "import type { ElysiumElementProps } from '@/components/elysium/Elements';"}
${use.image ? "import { ElysiumImage } from '@/components/elysium/Image';\n" : ''}${use.link ? "import { ElysiumLink } from '@/components/elysium/Link';\n" : ''}${use.richText ? "import { ElysiumRichText } from '@/components/elysium/RichText';\n" : ''}
// Inhaltstyp „${commentText(type.name)}“ (${type.key}) – Gerüst aus Elysium CMS. In Elements.tsx eintragen: '${type.key}': ${name}
/**
 * fp: Feldpfad-Präfix – nur gesetzt, wenn das Element verschachtelt ist (für die Inline-Bearbeitung).
 * attrs: Anker und Markierung für die Vorschau – gehören auf den äußersten Knoten.
 */
export default function ${name}({ data, fp = '', attrs }: ElysiumElementProps<${dataName(type)}>) {
  return (
    <section {...attrs} className="container el-${type.key}">
${heading}${body}    </section>
  );
}
`;
}

// ---------------------------------------------------------------- Gerüst je Framework

export interface ComponentScaffold {
  /** Dateiname der Komponente */
  file: string;
  code: string;
  framework: FrontendFramework;
  /** Ordner in der Frontend-Vorlage, in den die Datei gehört */
  folder: string;
}

/** Wohin die Komponente eines Inhaltstyps in der Vorlage des jeweiligen Frameworks gehört */
const SCAFFOLD_FOLDER: Record<FrontendFramework, string> = {
  nuxt: 'app/components/elysium/elements',
  next: 'src/components/elysium/elements',
  react: 'src/components/elysium/elements',
  vue: 'src/components/elysium/elements',
  angular: 'src/app/elysium/elements',
};

/** Startpunkt für die Komponente eines Elementtyps im Framework des Frontends */
export function generateComponent(type: ContentTypeDef, framework: FrontendFramework): ComponentScaffold {
  const folder = SCAFFOLD_FOLDER[framework];
  switch (framework) {
    case 'vue':
      return { file: `${pascal(type.key)}.vue`, code: generateVueComponent(type, '@/types/elysium'), framework, folder };
    case 'react':
    case 'next':
      return { file: `${pascal(type.key)}.tsx`, code: generateReactComponent(type), framework, folder };
    case 'angular':
      return { file: `${type.key}.component.ts`, code: generateAngularComponent(type), framework, folder };
    default:
      return { file: `${pascal(type.key)}.vue`, code: generateVueComponent(type), framework: 'nuxt', folder: SCAFFOLD_FOLDER.nuxt };
  }
}
