import type { ContentTypeDef } from '../core/types';
import type { FieldDef } from './fields';

/**
 * Code für Frontends aus den Inhaltstypen: TypeScript-Typen für alles, was die Delivery-API liefert, und ein
 * Vue-Gerüst für die Komponente eines Elementtyps. Beides spiegelt genau die Form, in der die Auslieferung die
 * Felder ausgibt (siehe DeliveryService.resolveFields) – leere oder unpassende Werte kommen als null.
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
    .filter((f) => !f.internal) // wird nie ausgeliefert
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
  site: { name: string; frontends: { name: string; url: string }[]; languages: { code: string; name: string }[]; defaultLanguage: string };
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
export function generateVueComponent(type: ContentTypeDef): string {
  const name = pascal(type.key);
  const delivered = type.fields.filter((f) => !f.internal);
  const first = delivered.find((f) => f.type === 'text');
  const rest = delivered.filter((f) => f !== first);
  const heading = first ? `    <h2 v-if="data.${first.key}" :data-elysium-field="\`\${fp ?? ''}${first.key}\`">{{ data.${first.key} }}</h2>\n` : '';
  return `<script setup lang="ts">
// Inhaltstyp „${commentText(type.name)}“ (${type.key}) – Gerüst aus Elysium CMS. In der Zuordnung eintragen: '${type.key}': ${name}
import type { ${dataName(type)} } from '~/types/elysium';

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
