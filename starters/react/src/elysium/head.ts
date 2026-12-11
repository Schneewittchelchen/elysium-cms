/**
 * Kopfangaben der Seite – ohne Bibliothek, direkt im Dokument: Titel, Beschreibung, Robots, Open Graph,
 * `<html lang>` und je Sprachfassung ein `<link rel="alternate" hreflang>`.
 * Alles, was hier entsteht, trägt `data-elysium-head` – so wird es beim nächsten Seitenwechsel sauber ersetzt.
 */
export interface HeadTags {
  title: string;
  lang?: string;
  description?: string;
  robots?: string;
  ogTitle?: string;
  ogImage?: string;
  alternates?: { lang: string; path: string }[];
}

const MARK = 'data-elysium-head';

function add(tag: 'meta' | 'link', attrs: Record<string, string>) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  el.setAttribute(MARK, '');
  document.head.append(el);
}

export function applyHead(head: HeadTags): void {
  document.title = head.title;
  if (head.lang) document.documentElement.lang = head.lang;
  for (const el of document.head.querySelectorAll(`[${MARK}]`)) el.remove();
  if (head.description) add('meta', { name: 'description', content: head.description });
  if (head.robots) add('meta', { name: 'robots', content: head.robots });
  if (head.ogTitle) add('meta', { property: 'og:title', content: head.ogTitle });
  if (head.description) add('meta', { property: 'og:description', content: head.description });
  if (head.ogImage) add('meta', { property: 'og:image', content: head.ogImage });
  for (const alt of head.alternates ?? []) add('link', { rel: 'alternate', hreflang: alt.lang, href: alt.path });
}
