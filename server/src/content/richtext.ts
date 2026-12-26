import { isPlainObject, isSafeUrl, tidyAddress } from '../lib/text';

/**
 * Richtext wird als ProseMirror/TipTap-JSON gespeichert – nie als HTML.
 * Beim Speichern wird der Baum gegen eine Whitelist neu aufgebaut, sodass
 * nur bekannte Knoten, Marks und Attribute übrig bleiben.
 */

type Json = Record<string, unknown>;

/** Ausrichtung von Absätzen und Überschriften – ohne Angabe steht der Text am Anfang der Zeile */
const align = (a: Json): Json | undefined => (a.textAlign === 'center' || a.textAlign === 'end' ? { textAlign: a.textAlign } : undefined);

const NODE_ATTRS: Record<string, (attrs: Json) => Json | undefined> = {
  doc: () => undefined,
  paragraph: align,
  text: () => undefined,
  hardBreak: () => undefined,
  horizontalRule: () => undefined,
  blockquote: () => undefined,
  bulletList: () => undefined,
  listItem: () => undefined,
  orderedList: (a) => (typeof a.start === 'number' && a.start > 1 ? { start: Math.floor(a.start) } : undefined),
  heading: (a) => ({ level: [1, 2, 3, 4, 5, 6].includes(a.level as number) ? (a.level as number) : 2, ...align(a) }),
  codeBlock: (a) =>
    typeof a.language === 'string' && /^[a-z0-9+#-]{1,20}$/i.test(a.language) ? { language: a.language } : undefined,
};

const MARKS: Record<string, (attrs: Json) => Json | undefined | false> = {
  bold: () => undefined,
  italic: () => undefined,
  underline: () => undefined,
  strike: () => undefined,
  code: () => undefined,
  link: (a) => {
    const href = typeof a.href === 'string' ? tidyAddress(a.href) : '';
    if (!isSafeUrl(href)) return false;
    return { href, target: a.target === '_blank' ? '_blank' : null };
  },
};

const MAX_DEPTH = 20;
const own = (list: object, key: string) => Object.prototype.hasOwnProperty.call(list, key);

function cleanNode(node: unknown, depth: number): Json | null {
  if (!isPlainObject(node) || typeof node.type !== 'string' || depth > MAX_DEPTH) return null;
  // Nur eigene Einträge der Liste: Sonst gälte z. B. „constructor“ als erlaubter Typ – mit beliebigen Attributen
  const attrFn = own(NODE_ATTRS, node.type) ? NODE_ATTRS[node.type] : undefined;
  if (!attrFn) return null;

  const out: Json = { type: node.type };
  const attrs = attrFn(isPlainObject(node.attrs) ? node.attrs : {});
  if (attrs) out.attrs = attrs;

  if (node.type === 'text') {
    if (typeof node.text !== 'string' || node.text.length === 0) return null;
    out.text = node.text;
    if (Array.isArray(node.marks)) {
      const marks: Json[] = [];
      for (const m of node.marks) {
        if (!isPlainObject(m) || typeof m.type !== 'string' || !own(MARKS, m.type) || !MARKS[m.type]) continue;
        const markAttrs = MARKS[m.type](isPlainObject(m.attrs) ? m.attrs : {});
        if (markAttrs === false) continue;
        marks.push(markAttrs ? { type: m.type, attrs: markAttrs } : { type: m.type });
      }
      if (marks.length) out.marks = marks;
    }
    return out;
  }

  if (Array.isArray(node.content)) {
    const content = node.content.map((c) => cleanNode(c, depth + 1)).filter((c): c is Json => c !== null);
    if (content.length) out.content = content;
  }
  return out;
}

export function sanitizeRichText(value: unknown): Json | null {
  if (!isPlainObject(value) || value.type !== 'doc') return null;
  return cleanNode(value, 0);
}

export function richTextToPlain(doc: unknown): string {
  if (!isPlainObject(doc)) return '';
  if (doc.type === 'text' && typeof doc.text === 'string') return doc.text;
  if (!Array.isArray(doc.content)) return '';
  const sep = ['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock'].includes(doc.type as string) ? '\n' : '';
  return doc.content.map(richTextToPlain).join('') + sep;
}

export function richTextIsEmpty(doc: unknown): boolean {
  return richTextToPlain(doc).trim() === '';
}
