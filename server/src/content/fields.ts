import { z } from 'zod';
import { isPlainObject, isSafeUrl, tidyAddress } from '../lib/text';
import { invalidFields } from '../lib/errors';
import { sanitizeRichText, richTextIsEmpty } from './richtext';

export const FIELD_TYPES = [
  'text',
  'textarea',
  'richtext',
  'number',
  'boolean',
  'select',
  'date',
  'link',
  'media',
  'repeater',
  'blocks',
  'record',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FieldOption {
  value: string;
  label: string;
}

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  help?: string;
  placeholder?: string;
  maxLength?: number;
  min?: number;
  max?: number;
  options?: FieldOption[];
  multiple?: boolean;
  /** Für Text-Felder in Extension-Einstellungen: als Passwortfeld anzeigen. */
  secret?: boolean;
  /**
   * Für geheime Felder: Das gespeicherte Geheimnis gehört zu diesen Einstellungen (z. B. Anbieter und Adresse).
   * Ändert sich eine davon, wird es nicht weiterverwendet, sondern muss neu eingetragen werden – so geht ein
   * Schlüssel nie an ein Ziel, für das er nicht eingetragen wurde.
   */
  secretFor?: string[];
  /** Unterfelder eines Repeaters (eine Ebene, keine verschachtelten Repeater). */
  fields?: FieldDef[];
  maxItems?: number;
  /** Für „blocks“: erlaubte Inhaltstypen (leer = alle) */
  allowedTypes?: string[];
  /** Für „record“: Datensatz-Typ, auf den verwiesen wird */
  recordType?: string;
}

const keySchema = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,49}$/, 'Schlüssel: Buchstabe am Anfang, danach Buchstaben, Ziffern oder _');

const baseFieldSchema = z.object({
  key: keySchema,
  label: z.string().trim().min(1, 'Bezeichnung fehlt').max(100),
  type: z.enum(FIELD_TYPES),
  required: z.boolean().optional(),
  help: z.string().max(300).optional(),
  placeholder: z.string().max(200).optional(),
  maxLength: z.number().int().positive().max(100_000).optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  options: z
    .array(z.object({ value: z.string().trim().min(1).max(100), label: z.string().trim().min(1).max(100) }))
    .max(200)
    .optional(),
  multiple: z.boolean().optional(),
  secret: z.boolean().optional(),
  secretFor: z.array(keySchema).max(20).optional(),
  maxItems: z.number().int().positive().max(500).optional(),
  allowedTypes: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,49}$/)).max(100).optional(),
  recordType: z.string().regex(/^[a-z][a-z0-9-]{1,49}$/).optional(),
});

export const fieldDefSchema = baseFieldSchema.extend({
  fields: z.array(baseFieldSchema).max(50).optional(),
});

export const fieldListSchema = z.array(fieldDefSchema).max(100);

/** Prüft die Struktur einer Feldliste über das reine Schema hinaus. */
export function assertValidFieldDefs(fields: FieldDef[], nested = false): void {
  const errors: Record<string, string> = {};
  const seen = new Set<string>();
  fields.forEach((f, i) => {
    const at = `${i}`;
    if (seen.has(f.key)) errors[`${at}.key`] = `Schlüssel „${f.key}“ ist doppelt vergeben`;
    seen.add(f.key);
    if (f.type === 'select' && (!f.options || f.options.length === 0)) {
      errors[`${at}.options`] = 'Auswahlfelder brauchen mindestens eine Option';
    }
    if (f.options) {
      const values = new Set<string>();
      for (const o of f.options) {
        if (values.has(o.value)) errors[`${at}.options`] = `Option „${o.value}“ ist doppelt`;
        values.add(o.value);
      }
    }
    if (f.type === 'record' && !f.recordType) errors[`${at}.recordType`] = 'Wähle, auf welche Datensätze verwiesen wird';
    if (f.min !== undefined && f.max !== undefined && f.min > f.max) {
      errors[`${at}.min`] = 'Minimum ist größer als Maximum';
    }
    if (f.type === 'repeater') {
      if (nested) errors[`${at}.type`] = 'Repeater können nicht verschachtelt werden';
      else if (!f.fields || f.fields.length === 0) errors[`${at}.fields`] = 'Repeater brauchen mindestens ein Unterfeld';
      else {
        try {
          assertValidFieldDefs(f.fields, true);
        } catch (err) {
          const sub = (err as { details?: { fields?: Record<string, string> } }).details?.fields ?? {};
          for (const [k, v] of Object.entries(sub)) errors[`${at}.fields.${k}`] = v;
        }
      }
    } else if (f.type === 'blocks' && nested) {
      errors[`${at}.type`] = 'Verschachtelte Elemente gehen nicht innerhalb eines Repeaters';
    } else if (f.fields && f.fields.length > 0) {
      errors[`${at}.fields`] = 'Nur Repeater haben Unterfelder';
    }
  });
  if (Object.keys(errors).length > 0) throw invalidFields(errors);
}

// ---------------------------------------------------------------------------
// Werte normalisieren & validieren
// ---------------------------------------------------------------------------

export interface ValueContext {
  mediaExists(id: number): boolean;
  pageExists(id: number): boolean;
  /** Felder eines Inhaltstyps (für verschachtelte Elemente) */
  typeFields?(key: string): FieldDef[] | null;
  /** Existiert ein Datensatz (dieses Typs)? */
  recordExists?(id: number, type?: string): boolean;
  /**
   * Nur für den Import: Was den Regeln des Feldes von heute nicht entspricht (zu lang, zu viele Einträge, Zahl außerhalb),
   * bleibt trotzdem stehen, solange es die allgemeinen Obergrenzen einhält – es war vorher auch online. Was sich nicht
   * übernehmen lässt (unbekannte Auswahl, falsche Art von Wert), wird durch den leeren Wert ersetzt und hier gemeldet.
   */
  onLost?(label: string): void;
}

export interface NestedBlock {
  _uid: string;
  type: string;
  data: Record<string, unknown>;
}

/** Wie tief Elemente ineinander verschachtelt werden dürfen. */
export const MAX_BLOCK_DEPTH = 3;
/** Verweise auf Datensätze pro Feld (ohne eigenes „maxItems“) – jede Auslieferung löst sie auf */
export const MAX_RECORD_REFS = 100;

export type LinkValue =
  | { type: 'page'; pageId: number; newTab?: boolean }
  | { type: 'url'; url: string; newTab?: boolean };

const DEFAULT_MAX_LENGTH: Partial<Record<FieldType, number>> = { text: 1_000, textarea: 20_000 };
const REQUIRED = 'Pflichtfeld';

/**
 * Normalisiert Eingabedaten anhand der Felddefinitionen.
 * Unbekannte Schlüssel werden verworfen, Fehler pro Feldpfad gesammelt.
 */
export function normalizeData(
  fields: FieldDef[],
  input: unknown,
  ctx: ValueContext,
): Record<string, unknown> {
  const errors: Record<string, string> = {};
  const out = normalizeObject(fields, input, ctx, errors, '', 0);
  if (Object.keys(errors).length > 0) throw invalidFields(errors);
  return out;
}

function normalizeObject(
  fields: FieldDef[],
  input: unknown,
  ctx: ValueContext,
  errors: Record<string, string>,
  prefix: string,
  depth: number,
): Record<string, unknown> {
  const src = isPlainObject(input) ? input : {};
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const value = Object.hasOwn(src, field.key) ? src[field.key] : undefined;
    out[field.key] = normalizeValue(field, value, ctx, errors, prefix + field.key, depth);
  }
  return out;
}

const isBlank = (v: unknown) => v === undefined || v === null || v === '';

function normalizeValue(
  f: FieldDef,
  v: unknown,
  ctx: ValueContext,
  errors: Record<string, string>,
  path: string,
  depth: number,
): unknown {
  const fail = (msg: string, fallback: unknown) => {
    errors[path] = msg;
    if (!ctx.onLost) return fallback;
    if (!isBlank(v) && !(Array.isArray(v) && !v.length)) ctx.onLost(f.label);
    return emptyValue(f);
  };
  /** Wie `fail`, der Import behält den Wert aber */
  const soft = (msg: string, value: unknown) => {
    errors[path] = msg;
    return value;
  };

  switch (f.type) {
    case 'text':
    case 'textarea': {
      if (isBlank(v)) return f.required ? fail(REQUIRED, '') : '';
      if (typeof v !== 'string') return fail('Text erwartet', '');
      const max = f.maxLength ?? DEFAULT_MAX_LENGTH[f.type] ?? 1_000;
      if (v.length > max) return v.length <= (DEFAULT_MAX_LENGTH[f.type] ?? 1_000) ? soft(`Höchstens ${max} Zeichen`, v) : fail(`Höchstens ${max} Zeichen`, v);
      if (f.required && v.trim() === '') return fail(REQUIRED, v);
      return v;
    }
    case 'richtext': {
      if (isBlank(v)) return f.required ? fail(REQUIRED, null) : null;
      const doc = sanitizeRichText(v);
      if (!doc) return fail('Ungültiger Richtext', null);
      if (JSON.stringify(doc).length > 500_000) return fail('Inhalt ist zu groß', null);
      if (f.required && richTextIsEmpty(doc)) return fail(REQUIRED, doc);
      return doc;
    }
    case 'number': {
      if (isBlank(v)) return f.required ? fail(REQUIRED, null) : null;
      const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(',', '.')) : NaN;
      if (!Number.isFinite(n)) return fail('Zahl erwartet', null);
      if (f.min !== undefined && n < f.min) return (Number.isSafeInteger(Math.trunc(n)) ? soft : fail)(`Mindestens ${f.min}`, n);
      if (f.max !== undefined && n > f.max) return (Number.isSafeInteger(Math.trunc(n)) ? soft : fail)(`Höchstens ${f.max}`, n);
      return n;
    }
    case 'boolean':
      return v === true || v === 'true' || v === 1;
    case 'select': {
      const allowed = new Set((f.options ?? []).map((o) => o.value));
      if (f.multiple) {
        const list = Array.isArray(v) ? v : isBlank(v) ? [] : [v];
        const clean = [...new Set(list.filter((x): x is string => typeof x === 'string'))];
        if (clean.some((x) => !allowed.has(x))) return fail('Ungültige Auswahl', []);
        if (f.required && clean.length === 0) return fail(REQUIRED, []);
        return clean;
      }
      if (isBlank(v)) return f.required ? fail(REQUIRED, null) : null;
      if (typeof v !== 'string' || !allowed.has(v)) return fail('Ungültige Auswahl', null);
      return v;
    }
    case 'date': {
      if (isBlank(v)) return f.required ? fail(REQUIRED, null) : null;
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) {
        return fail('Datum im Format JJJJ-MM-TT erwartet', null);
      }
      return v;
    }
    case 'link': {
      if (isBlank(v)) return f.required ? fail(REQUIRED, null) : null;
      if (!isPlainObject(v)) return fail('Ungültiger Link', null);
      const newTab = v.newTab === true;
      if (v.type === 'page') {
        const id = Number(v.pageId);
        if (!Number.isInteger(id) || !ctx.pageExists(id)) return fail('Seite existiert nicht', null);
        return { type: 'page', pageId: id, newTab } satisfies LinkValue;
      }
      if (v.type === 'url') {
        const url = typeof v.url === 'string' ? tidyAddress(v.url) : '';
        if (/^(mailto:|tel:)?$/i.test(url)) return f.required ? fail(REQUIRED, null) : null;
        if (!isSafeUrl(url)) return fail(/^tel:/i.test(url) ? 'Telefonnummer: nur Ziffern, +, Leerzeichen, Klammern, / und -' : /^mailto:/i.test(url) ? 'E-Mail-Adresse ohne Leerzeichen angeben' : 'URL muss mit http(s)://, mailto:, tel: oder / beginnen', null);
        return { type: 'url', url, newTab } satisfies LinkValue;
      }
      return fail('Ungültiger Link', null);
    }
    case 'media': {
      if (isBlank(v)) return f.required ? fail(REQUIRED, null) : null;
      const id = Number(v);
      if (!Number.isInteger(id) || !ctx.mediaExists(id)) return fail('Datei existiert nicht', null);
      return id;
    }
    case 'blocks':
      return normalizeBlocks(f, v, ctx, errors, path, depth);
    case 'record': {
      // Verweis(e) auf Datensätze: eine ID bzw. Liste von IDs
      const raw = f.multiple ? (Array.isArray(v) ? v : isBlank(v) ? [] : [v]) : isBlank(v) ? [] : [v];
      const ids = [...new Set(raw.map((x) => Number(x)))];
      if (ids.some((id) => !Number.isInteger(id) || id <= 0 || !ctx.recordExists?.(id, f.recordType))) {
        return fail('Datensatz existiert nicht', f.multiple ? [] : null);
      }
      const maxItems = f.maxItems ?? MAX_RECORD_REFS;
      if (ids.length > maxItems) {
        if (ctx.onLost && f.multiple && ids.length <= MAX_RECORD_REFS) return soft(`Höchstens ${maxItems} Einträge`, ids);
        return fail(`Höchstens ${maxItems} Einträge`, f.multiple ? [] : null);
      }
      if (f.required && ids.length === 0) return fail(REQUIRED, f.multiple ? [] : null);
      return f.multiple ? ids : (ids[0] ?? null);
    }
    case 'repeater': {
      const list = Array.isArray(v) ? v : [];
      if (f.required && list.length === 0) return fail('Mindestens ein Eintrag', []);
      if (f.maxItems && list.length > f.maxItems) {
        if (!ctx.onLost || list.length > 500) return fail(`Höchstens ${f.maxItems} Einträge`, []);
        errors[path] = `Höchstens ${f.maxItems} Einträge`;
      }
      if (list.length > 500) return fail('Zu viele Einträge', []);
      return list.map((item, i) => {
        const normalized = normalizeObject(f.fields ?? [], item, ctx, errors, `${path}.${i}.`, depth);
        const uid =
          isPlainObject(item) && typeof item._uid === 'string' && /^[a-zA-Z0-9]{1,24}$/.test(item._uid)
            ? item._uid
            : Math.random().toString(36).slice(2, 12);
        return { _uid: uid, ...normalized };
      });
    }
  }
}

/** Wie normalizeData, wirft aber nicht – für die Live-Vorschau mit halb ausgefüllten Formularen. */
export function normalizeDataLoose(fields: FieldDef[], input: unknown, ctx: ValueContext): Record<string, unknown> {
  return normalizeObject(fields, input, ctx, {}, '', 0);
}

/** Normalisiert verschachtelte Elemente: [{ _uid, type, data }] */
function normalizeBlocks(
  f: FieldDef,
  v: unknown,
  ctx: ValueContext,
  errors: Record<string, string>,
  path: string,
  depth: number,
): NestedBlock[] {
  const list = Array.isArray(v) ? v : [];
  if (f.required && list.length === 0) errors[path] = 'Mindestens ein Element';
  if (f.maxItems && list.length > f.maxItems) errors[path] = `Höchstens ${f.maxItems} Elemente`;
  if (depth >= MAX_BLOCK_DEPTH && list.length) {
    errors[path] = `Elemente können höchstens ${MAX_BLOCK_DEPTH} Ebenen tief verschachtelt werden`;
    ctx.onLost?.(f.label);
    return [];
  }
  const out: NestedBlock[] = [];
  list.slice(0, 200).forEach((item, i) => {
    if (!isPlainObject(item) || typeof item.type !== 'string') {
      errors[`${path}.${i}`] = 'Ungültiges Element';
      return;
    }
    if (f.allowedTypes?.length && !f.allowedTypes.includes(item.type)) {
      errors[`${path}.${i}`] = `Inhaltstyp „${item.type}“ ist hier nicht erlaubt`;
      ctx.onLost?.(`${f.label} (${item.type})`);
      return;
    }
    const fields = ctx.typeFields?.(item.type);
    if (!fields) {
      errors[`${path}.${i}`] = `Inhaltstyp „${item.type}“ existiert nicht`;
      ctx.onLost?.(`${f.label} (${item.type})`);
      return;
    }
    const uid = typeof item._uid === 'string' && /^[a-zA-Z0-9]{1,24}$/.test(item._uid) ? item._uid : Math.random().toString(36).slice(2, 12);
    out.push({ _uid: uid, type: item.type, data: normalizeObject(fields, item.data, ctx, errors, `${path}.${i}.data.`, depth + 1) });
  });
  return out;
}

/** Leerer Wert eines Feldes */
export function emptyValue(f: FieldDef): unknown {
  return f.type === 'text' || f.type === 'textarea'
    ? ''
    : f.type === 'boolean'
      ? false
      : f.type === 'repeater' || f.type === 'blocks' || ((f.type === 'select' || f.type === 'record') && f.multiple)
        ? []
        : null;
}

const PLACEHOLDER_TEXT = 'Hier steht dein Text. Klick hinein und schreib los.';

/**
 * Platzhalter für ein neues Element, das in der Vorschau angelegt wird: Texte sind vorbelegt, damit das Element sofort
 * zu sehen ist und sich an Ort und Stelle überschreiben lässt (ein leeres Element rendern viele Frontends gar nicht).
 * Links zeigen vorläufig auf die Startseite – ohne Ziel blenden Frontends einen Button meist gar nicht ein.
 * Bilder und Auswahlen bleiben leer.
 */
export function placeholderData(fields: FieldDef[], depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.type === 'text') out[f.key] = f.label.slice(0, f.maxLength ?? 200);
    else if (f.type === 'textarea') out[f.key] = PLACEHOLDER_TEXT.slice(0, f.maxLength ?? 2000);
    else if (f.type === 'richtext') out[f.key] = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: PLACEHOLDER_TEXT }] }] };
    else if (f.type === 'link') out[f.key] = { type: 'url', url: '/', newTab: false };
    else if (f.type === 'repeater' && depth < 2) {
      const count = Math.min(2, f.maxItems ?? 2);
      out[f.key] = Array.from({ length: count }, () => placeholderData(f.fields ?? [], depth + 1));
    } else out[f.key] = emptyValue(f);
  }
  return out;
}

/** Erzeugt die Default-Werte für ein neues Element. */
export function emptyData(fields: FieldDef[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) out[f.key] = emptyValue(f);
  return out;
}
