import type { ContentTypeDef, FieldDef } from '@elysium/server/extension';
import type { Json } from './access';

/**
 * Übersetzt zwischen den Feldwerten des CMS und der einfachen Form, in der die KI Inhalte liest und schreibt.
 *
 * Seiten und Bilder nennt die KI über kurze Verweise („seite:12“, „medien:7“, „neu:1“, „bild:2“). Was sie nicht
 * sinnvoll liefern kann – verschachtelte Elemente, Verweise auf Datensätze –, bekommt sie gar nicht erst zu sehen;
 * es bleibt beim Überarbeiten, wie es ist.
 */

/** Mehr Typen blähen das Antwortformat auf, ohne das Ergebnis besser zu machen */
const MAX_TYPES = 10;
const MAX_REPEATER_ITEMS = 12;

// ---------------------------------------------------------------- Welche Typen und Felder eignen sich?

/**
 * ai      = die KI liest und schreibt den Wert
 * skip    = bleibt, wie es ist (bei neuen Elementen leer)
 * blocked = Pflichtfeld, das sich nicht füllen lässt → solche Elemente kann die KI nur behalten oder entfernen
 */
type Mode = 'ai' | 'skip' | 'blocked';

function fieldMode(f: FieldDef, nested = false): Mode {
  const unfillable: Mode = f.required ? 'blocked' : 'skip';
  switch (f.type) {
    case 'text':
    case 'textarea':
    case 'richtext':
    case 'number':
    case 'boolean':
    case 'date':
    case 'link':
    case 'media':
      return 'ai';
    case 'select':
      return f.options?.length ? 'ai' : unfillable;
    case 'repeater': {
      if (nested) return unfillable;
      const modes = (f.fields ?? []).map((sub) => fieldMode(sub, true));
      return modes.includes('blocked') || !modes.includes('ai') ? unfillable : 'ai';
    }
    default:
      return unfillable; // verschachtelte Elemente, Verweise auf Datensätze
  }
}

/**
 * Typen einer Art (Seitenelemente bzw. Datensätze), die die KI schreiben kann. `max` begrenzt die Auswahl für freie
 * Aufträge (dort stehen alle Typen im Antwortformat); Aktionen an einer vorhandenen Seite brauchen jeden Typ.
 */
export function usableTypes(types: ContentTypeDef[], kind: 'element' | 'record' = 'element', max = MAX_TYPES): ContentTypeDef[] {
  return types
    .filter((t) => t.kind === kind)
    .filter((t) => {
      const modes = t.fields.map((f) => fieldMode(f));
      return !modes.includes('blocked') && modes.includes('ai');
    })
    .slice(0, max);
}

// ---------------------------------------------------------------- Antwortformat (JSON-Schema)

const RICHTEXT_HINT = 'Fließtext als Folge von Absätzen, Zwischenüberschriften und Aufzählungen';
const RICHTEXT_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['kind', 'text', 'items'],
    properties: {
      kind: { type: 'string', enum: ['paragraph', 'heading', 'list'] },
      text: { type: 'string', description: 'Text des Absatzes bzw. der Überschrift (bei „list“ leer)' },
      items: { type: 'array', items: { type: 'string' }, description: 'Punkte der Aufzählung (nur bei „list“, sonst leer)' },
    },
  },
};
export const MEDIA_HINT = '„bild:N“ für das N-te neue Bild dieses Schritts, „medien:ID“ für ein vorhandenes Bild aus der Medienliste oder leer für kein Bild';
export const LINK_HINT = '„seite:ID“ für eine vorhandene Seite, „neu:N“ für die N-te neue Seite dieses Schritts, eine vollständige Adresse (https://…, mailto:…, tel:…) oder leer für keinen Link';

function describe(f: FieldDef, extra?: string): string {
  return [f.label, f.help, extra].filter(Boolean).join(' – ');
}

function fieldSchema(f: FieldDef): Json {
  switch (f.type) {
    case 'text':
    case 'textarea':
      return { type: 'string', description: describe(f, f.maxLength ? `höchstens ${f.maxLength} Zeichen` : f.type === 'text' ? 'einzeilig' : undefined) };
    case 'richtext':
      return { ...RICHTEXT_SCHEMA, description: describe(f, RICHTEXT_HINT) };
    case 'number': {
      const range = [f.min !== undefined ? `mindestens ${f.min}` : '', f.max !== undefined ? `höchstens ${f.max}` : ''].filter(Boolean).join(', ');
      return { type: 'number', description: describe(f, range || undefined) };
    }
    case 'boolean':
      return { type: 'boolean', description: describe(f) };
    case 'date':
      return { type: 'string', format: 'date', description: describe(f) };
    case 'link':
      return { type: 'string', description: describe(f, LINK_HINT) };
    case 'media':
      return { type: 'string', description: describe(f, `${f.required ? 'Pflicht – ' : ''}${MEDIA_HINT}`) };
    case 'select': {
      const options = f.options ?? [];
      const choice = { type: 'string', enum: options.map((o) => o.value) };
      const labels = options.map((o) => `${o.value} = ${o.label}`).join('; ');
      return f.multiple ? { type: 'array', items: choice, description: describe(f, labels) } : { ...choice, description: describe(f, labels) };
    }
    case 'repeater':
      return {
        type: 'array',
        description: describe(f, `Liste, höchstens ${Math.min(f.maxItems ?? MAX_REPEATER_ITEMS, MAX_REPEATER_ITEMS)} Einträge`),
        items: dataSchema(f.fields ?? [], true),
      };
    default:
      return { type: 'string' };
  }
}

function dataSchema(fields: FieldDef[], nested = false): Json {
  const ai = fields.filter((f) => fieldMode(f, nested) === 'ai');
  return {
    type: 'object',
    additionalProperties: false,
    required: ai.map((f) => f.key),
    properties: Object.fromEntries(ai.map((f) => [f.key, fieldSchema(f)])),
  };
}

/**
 * Ein Element im Antwortformat: `{ type, data }` – je Typ eine eigene Form. `extra` ergänzt Eigenschaften wie die ID
 * des Elements, das überarbeitet wird.
 */
export function elementSchema(types: ContentTypeDef[], extra: Record<string, Json> = {}): Json {
  // Ohne einen einzigen Typ: eine Form, die nichts Sinnvolles zulässt (das Format braucht trotzdem eine)
  if (!types.length) {
    return { type: 'object', additionalProperties: false, required: ['type'], properties: { type: { type: 'string', enum: ['kein-typ-vorhanden'] } } };
  }
  const variants = types.map((t) => ({
    type: 'object',
    description: [t.name, t.description].filter(Boolean).join(' – '),
    additionalProperties: false,
    required: [...Object.keys(extra), 'type', 'data'],
    properties: { ...extra, type: { type: 'string', enum: [t.key] }, data: dataSchema(t.fields) },
  }));
  return variants.length === 1 ? variants[0]! : { anyOf: variants };
}

// ---------------------------------------------------------------- Antwort der KI → Feldwerte des CMS

export interface FillContext {
  /** IDs der in diesem Schritt angelegten Seiten in der Reihenfolge der Antwort („neu:N“); undefined = nicht angelegt */
  newPageIds: (number | undefined)[];
  pageExists: (id: number) => boolean;
  /** IDs der in diesem Schritt angelegten Bilder („bild:N“); undefined = nicht angelegt */
  newImageIds: (number | undefined)[];
  imageExists: (id: number) => boolean;
}

type Kind = 'heading' | 'list' | 'paragraph';
const kindOf = (node: Json): Kind => (node.type === 'heading' ? 'heading' : node.type === 'bulletList' || node.type === 'orderedList' ? 'list' : 'paragraph');

/** Die KI sieht die Ausrichtung nicht. Bleibt der Aufbau gleich (z. B. beim Übersetzen), bleibt auch sie. */
function keepAlign(content: Json[], existing: unknown): Json[] {
  const before = (((existing as Json | null)?.content as Json[] | undefined) ?? []).filter((n) => plainText(n).trim());
  if (before.length !== content.length || before.some((n, i) => kindOf(n) !== kindOf(content[i]!))) return content;
  return content.map((node, i) => {
    const textAlign = (before[i]!.attrs as Json | undefined)?.textAlign;
    return textAlign && kindOf(node) !== 'list' ? { ...node, attrs: { ...(node.attrs as Json | undefined), textAlign } } : node;
  });
}

function toRichText(value: unknown, existing?: unknown): Json | null {
  const text = (s: string) => ({ type: 'text', text: s });
  const content: Json[] = [];
  for (const block of Array.isArray(value) ? value : []) {
    if (!block || typeof block !== 'object') continue;
    const b = block as { kind?: unknown; text?: unknown; items?: unknown };
    const line = typeof b.text === 'string' ? b.text.trim() : '';
    if (b.kind === 'list') {
      const items = (Array.isArray(b.items) ? b.items : []).filter((i): i is string => typeof i === 'string' && i.trim() !== '');
      if (items.length) {
        content.push({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [text(i.trim())] }] })) });
      }
    } else if (line) {
      content.push(b.kind === 'heading' ? { type: 'heading', attrs: { level: 2 }, content: [text(line)] } : { type: 'paragraph', content: [text(line)] });
    }
  }
  return content.length ? { type: 'doc', content: keepAlign(content, existing) } : null;
}

function toLink(f: FieldDef, v: unknown, fill: FillContext, existing: unknown): unknown {
  const s = typeof v === 'string' ? v.trim() : '';
  const ref = /^(seite|neu):\s*(\d+)$/i.exec(s);
  if (ref) {
    const pageId = ref[1]!.toLowerCase() === 'seite' ? Number(ref[2]) : fill.newPageIds[Number(ref[2]) - 1];
    if (pageId && fill.pageExists(pageId)) return { type: 'page', pageId, newTab: false };
  } else if (/^(https?:\/\/|mailto:|tel:)\S/i.test(s)) {
    return { type: 'url', url: s, newTab: false };
  } else if (s === '') {
    // Bewusst kein Link. Ist er Pflicht: Platzhalter, damit der Knopf im Beispiel zu sehen ist
    return f.required ? (existing ?? { type: 'url', url: '#', newTab: false }) : null;
  }
  // Ziel nicht auflösbar: den bisherigen Link lieber behalten als ihn zu verlieren
  return existing ?? (f.required ? { type: 'url', url: '#', newTab: false } : null);
}

function toMedia(f: FieldDef, v: unknown, fill: FillContext, existing: unknown): unknown {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s === '') return f.required ? (existing ?? null) : null;
  const ref = /^(medien|bild):\s*(\d+)$/i.exec(s);
  const id = ref ? (ref[1]!.toLowerCase() === 'medien' ? Number(ref[2]) : fill.newImageIds[Number(ref[2]) - 1]) : undefined;
  // Nicht auflösbar: das bisherige Bild lieber behalten als es zu verlieren
  return id && fill.imageExists(id) ? id : (existing ?? null);
}

function toValue(f: FieldDef, v: unknown, fill: FillContext, existing: unknown): unknown {
  switch (f.type) {
    case 'text':
    case 'textarea': {
      const max = f.maxLength ?? (f.type === 'text' ? 1_000 : 20_000);
      const s = typeof v === 'string' ? v.trim() : '';
      return (f.type === 'text' ? s.replace(/\s*\n\s*/g, ' ') : s).slice(0, max);
    }
    case 'richtext':
      return toRichText(v, existing);
    case 'number': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      return Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, v));
    }
    case 'boolean':
      return v === true;
    case 'date':
      return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null;
    case 'link':
      return toLink(f, v, fill, existing);
    case 'media':
      return toMedia(f, v, fill, existing);
    case 'select': {
      const allowed = (f.options ?? []).map((o) => o.value);
      if (f.multiple) {
        const picked = [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && allowed.includes(x)))];
        return picked.length || !f.required ? picked : allowed.slice(0, 1);
      }
      return typeof v === 'string' && allowed.includes(v) ? v : f.required ? (allowed[0] ?? null) : null;
    }
    case 'repeater': {
      const max = Math.min(f.maxItems ?? MAX_REPEATER_ITEMS, MAX_REPEATER_ITEMS);
      // Einträge behalten über ihre Position, was die KI nicht sieht
      const before = Array.isArray(existing) ? existing : [];
      return (Array.isArray(v) ? v : []).slice(0, max).map((item, i) => toObject(f.fields ?? [], item, fill, true, before[i]));
    }
    default:
      return undefined;
  }
}

function toObject(fields: FieldDef[], raw: unknown, fill: FillContext, nested: boolean, existing: unknown): Json {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Json) : {};
  const old = existing && typeof existing === 'object' && !Array.isArray(existing) ? (existing as Json) : null;
  const out: Json = {};
  for (const f of fields) {
    if (fieldMode(f, nested) === 'ai') out[f.key] = toValue(f, src[f.key], fill, old?.[f.key]);
    // Alles andere bleibt unangetastet (bei neuen Elementen setzt das CMS den leeren Wert)
    else if (old && f.key in old) out[f.key] = old[f.key];
  }
  return out;
}

/**
 * Rechnet die Daten eines Elements aus der Antwort in Feldwerte um (das CMS prüft sie beim Speichern noch einmal).
 * `existing` = bisherige Daten, wenn ein vorhandenes Element überarbeitet wird.
 */
export function toElementData(type: ContentTypeDef, raw: unknown, fill: FillContext, existing?: Json): Json {
  return toObject(type.fields, raw, fill, false, existing);
}

// ---------------------------------------------------------------- Feldwerte des CMS → Form für die KI

function plainText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as { type?: unknown; text?: unknown; content?: unknown };
  if (typeof n.text === 'string') return n.text;
  if (n.type === 'hardBreak') return ' ';
  return (Array.isArray(n.content) ? n.content : []).map(plainText).join('');
}

function fromRichText(doc: unknown): Json[] {
  const nodes = doc && typeof doc === 'object' && Array.isArray((doc as Json).content) ? ((doc as Json).content as Json[]) : [];
  const out: Json[] = [];
  for (const node of nodes) {
    if (node.type === 'bulletList' || node.type === 'orderedList') {
      const items = (Array.isArray(node.content) ? node.content : []).map(plainText).filter(Boolean);
      if (items.length) out.push({ kind: 'list', text: '', items });
    } else {
      const text = plainText(node).trim();
      if (text) out.push({ kind: node.type === 'heading' ? 'heading' : 'paragraph', text, items: [] });
    }
  }
  return out;
}

function fromValue(f: FieldDef, v: unknown): unknown {
  switch (f.type) {
    case 'text':
    case 'textarea':
      return typeof v === 'string' ? v : '';
    case 'richtext':
      return fromRichText(v);
    case 'number':
      return typeof v === 'number' ? v : 0;
    case 'boolean':
      return v === true;
    case 'date':
      return typeof v === 'string' ? v : '';
    case 'link': {
      const link = v && typeof v === 'object' ? (v as { type?: unknown; pageId?: unknown; url?: unknown }) : null;
      if (link?.type === 'page' && typeof link.pageId === 'number') return `seite:${link.pageId}`;
      return link?.type === 'url' && typeof link.url === 'string' ? link.url : '';
    }
    case 'media':
      return typeof v === 'number' ? `medien:${v}` : '';
    case 'select':
      return f.multiple ? (Array.isArray(v) ? v : []) : typeof v === 'string' ? v : '';
    case 'repeater':
      return (Array.isArray(v) ? v : []).slice(0, MAX_REPEATER_ITEMS).map((item) => fromObject(f.fields ?? [], item, true));
    default:
      return undefined;
  }
}

function fromObject(fields: FieldDef[], data: unknown, nested = false): Json {
  const src = data && typeof data === 'object' ? (data as Json) : {};
  const out: Json = {};
  for (const f of fields) if (fieldMode(f, nested) === 'ai') out[f.key] = fromValue(f, src[f.key]);
  return out;
}

/** Bezieht das Element seinen Inhalt von einem globalen Block? Dann wird er am Block gepflegt, nicht hier. */
export const isLinked = (el: { settings?: { blockId?: number | null } | null }): boolean => !!el.settings?.blockId;

/**
 * Ein vorhandenes Element so, wie die KI es liest. Elemente, die sie nicht schreiben kann (unbekannter Typ, nur
 * verschachtelte Elemente, globaler Block), erscheinen ohne Inhalt – sie lassen sich behalten oder entfernen, nicht ändern.
 */
export function describeElement(el: { id: number; type: string; data: Json; settings?: { blockId?: number | null } | null }, usable: Map<string, ContentTypeDef>): Json {
  if (isLinked(el)) return { id: el.id, type: el.type, hinweis: 'Inhalt nicht änderbar (globaler Block) – bleibt, wie er ist, oder wird entfernt' };
  const type = usable.get(el.type);
  if (!type) return { id: el.id, type: el.type, hinweis: 'Inhalt nicht änderbar – bleibt, wie er ist, oder wird entfernt' };
  return { id: el.id, type: el.type, data: fromObject(type.fields, el.data) };
}
