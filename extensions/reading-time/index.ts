import { defineExtension } from '@elysium/server/extension';

/**
 * Beispiel-Extension, die alle Erweiterungspunkte einmal zeigt:
 *  - eigener Inhaltstyp aus Code („Zitat“)
 *  - Transform der Delivery-Antwort (Lesezeit pro Seite)
 *  - eigene Berechtigung + eigene API-Route
 */
export default defineExtension({
  name: 'reading-time',
  title: 'Lesezeit & Zitate',
  version: '1.0.0',
  description: 'Ergänzt jede ausgelieferte Seite um eine geschätzte Lesezeit und bringt den Inhaltstyp „Zitat“ mit.',
  author: 'Elysium CMS',
  settings: [
    { key: 'wordsPerMinute', label: 'Wörter pro Minute', type: 'number', min: 50, max: 1000, placeholder: '200' },
  ],
  setup(ctx) {
    ctx.registerContentType({
      key: 'quote',
      name: 'Zitat',
      description: 'Ein hervorgehobenes Zitat mit Quelle.',
      icon: 'Quotes',
      fields: [
        { key: 'quote', label: 'Zitat', type: 'textarea', required: true, maxLength: 600 },
        { key: 'author', label: 'Quelle / Person', type: 'text' },
        { key: 'role', label: 'Funktion', type: 'text' },
      ],
    });

    const countWords = (value: unknown): number => {
      if (typeof value === 'string') return value.split(/\s+/).filter(Boolean).length;
      if (Array.isArray(value)) return value.reduce((n: number, v) => n + countWords(v), 0);
      if (value && typeof value === 'object') {
        return Object.entries(value).reduce((n, [k, v]) => (k === 'url' || k === 'type' || k === '_uid' ? n : n + countWords(v)), 0);
      }
      return 0;
    };

    ctx.transform('delivery:page', (page) => {
      const wpm = Number(ctx.settings<{ wordsPerMinute?: number }>().wordsPerMinute) || 200;
      const words = page.elements.reduce((n, el) => n + countWords(el.data), 0);
      return { ...page, readingTime: { words, minutes: Math.max(1, Math.round(words / wpm)) } };
    });

    const statsPermission = ctx.registerPermission('stats', 'Lesezeit-Statistik ansehen');

    ctx.routes((app, { guard, pageAllowed }) => {
      // GET /api/ext/reading-time/stats – nur Seiten, die der Benutzer sehen darf (Seitenbereiche)
      app.get('/stats', { preHandler: guard(statsPermission) }, async (req) => {
        const rows = ctx.db
          .prepare("SELECT p.id, p.title, e.data FROM pages p JOIN content_elements e ON e.page_id = p.id WHERE p.kind = 'page'")
          .all() as { id: number; title: string; data: string }[];
        const perPage = new Map<number, { id: number; title: string; words: number }>();
        for (const r of rows) {
          if (!pageAllowed(req, r.id)) continue;
          const entry = perPage.get(r.id) ?? { id: r.id, title: r.title, words: 0 };
          entry.words += countWords(JSON.parse(r.data));
          perPage.set(r.id, entry);
        }
        return [...perPage.values()].sort((a, b) => b.words - a.words);
      });
    });
  },
});
