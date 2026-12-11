import { onBeforeUnmount, watchEffect } from 'vue';

/** Was eine Seite in den `<head>` schreibt. Leere Werte lässt sie weg. */
export interface HeadTags {
  title?: string;
  lang?: string;
  /** `name` für description/robots, `property` für Open Graph */
  meta?: { name?: string; property?: string; content?: string }[];
  alternates?: { lang: string; path: string }[];
}

/**
 * Kopfangaben einer Seite: Titel, Meta-Tags, Sprache und Sprachfassungen. Ohne zusätzliche Bibliothek – die App
 * läuft nur im Browser, also genügt es, das Dokument direkt anzupassen. Die Funktion wird bei jeder Änderung der
 * Daten neu ausgewertet; eigene Tags räumt sie dabei und beim Verlassen der Seite wieder ab.
 */
export function useHead(source: () => HeadTags) {
  let own: Element[] = [];
  const clear = () => {
    for (const el of own) el.remove();
    own = [];
  };

  const stop = watchEffect(() => {
    const head = source();
    clear();
    if (head.title !== undefined) document.title = head.title;
    if (head.lang) document.documentElement.lang = head.lang;
    for (const tag of head.meta ?? []) {
      if (!tag.content) continue;
      const el = document.createElement('meta');
      if (tag.property) el.setAttribute('property', tag.property);
      else if (tag.name) el.setAttribute('name', tag.name);
      el.setAttribute('content', tag.content);
      own.push(el);
    }
    for (const alt of head.alternates ?? []) {
      const el = document.createElement('link');
      el.setAttribute('rel', 'alternate');
      el.setAttribute('hreflang', alt.lang);
      el.setAttribute('href', alt.path);
      own.push(el);
    }
    document.head.append(...own);
  });

  onBeforeUnmount(() => {
    stop();
    clear();
  });
}
