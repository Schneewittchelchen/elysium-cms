import type { FieldDef } from './types';

/**
 * Ein Element in einer Zeile: woran man es wiedererkennt (Titel), ein kurzer Auszug, das erste Bild – und was noch fehlt.
 * Funktioniert für jeden Inhaltstyp anhand seiner Felder.
 */
export interface ElementSummary {
  title: string;
  detail: string;
  mediaId: number | null;
  /** Pflichtfelder, die noch leer sind */
  missing: string[];
}

function plain(doc: unknown): string {
  if (!doc || typeof doc !== 'object') return '';
  const node = doc as { text?: string; content?: unknown[]; type?: string };
  if (typeof node.text === 'string') return node.text;
  const inner = (node.content ?? []).map(plain).join('');
  return ['paragraph', 'heading', 'listItem'].includes(node.type ?? '') ? `${inner} ` : inner;
}

const filled = (v: unknown) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0);
const oneLine = (text: string, max: number) => {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
};

export function summarize(fields: FieldDef[], data: Record<string, unknown>): ElementSummary {
  const texts = fields
    .filter((f) => f.type === 'text' || f.type === 'textarea' || f.type === 'richtext')
    .map((f) => ({ field: f, text: f.type === 'richtext' ? plain(data[f.key]) : String(data[f.key] ?? '') }))
    .filter((t) => t.text.trim());
  // Titel: das erste ausgefüllte einzeilige Textfeld – sonst der Anfang des ersten Textes
  const head = texts.find((t) => t.field.type === 'text') ?? texts[0];
  const rest = texts.find((t) => t !== head && !/button|cta|label/i.test(t.field.key));

  let detail = rest ? oneLine(rest.text, 160) : '';
  let mediaId: number | null = null;
  for (const f of fields) {
    const v = data[f.key];
    if (f.type === 'media' && typeof v === 'number') mediaId ??= v;
    if (f.type === 'repeater' && Array.isArray(v)) {
      if (!detail && v.length) detail = `${v.length} × ${f.label}`;
      for (const item of v as Record<string, unknown>[]) {
        for (const sub of f.fields ?? []) if (sub.type === 'media' && typeof item[sub.key] === 'number') mediaId ??= item[sub.key] as number;
      }
    }
    if (f.type === 'blocks' && Array.isArray(v) && v.length && !detail) detail = `${f.label}: ${v.length === 1 ? '1 Element' : `${v.length} Elemente`}`;
  }
  return {
    title: head ? oneLine(head.text, 120) : '',
    detail,
    mediaId,
    missing: fields.filter((f) => f.required && !filled(data[f.key])).map((f) => f.label),
  };
}
