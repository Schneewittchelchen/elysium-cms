import type { ExtensionContext } from '@elysium/server/extension';
import type { JournalEntry } from './store';

/**
 * Nimmt einen Auftrag zurück: Die protokollierten Schritte werden in umgekehrter Reihenfolge rückgängig gemacht.
 * Was sich nicht zurücknehmen lässt (z. B. weil eine angelegte Seite inzwischen veröffentlicht wurde), bleibt
 * stehen und wird gemeldet – der Rest wird trotzdem zurückgenommen.
 */
export function undoRun(ctx: Pick<ExtensionContext, 'content' | 'db' | 'log'>, journal: JournalEntry[], userId: number): { undone: number; kept: string[] } {
  const kept: string[] = [];
  let undone = 0;
  const { pages, elements, media, records, contentTypes, trash } = ctx.content;

  // Angelegte Seiten, die inzwischen veröffentlicht sind, bleiben – und mit ihnen ihre Elemente
  const staying = new Set(journal.filter((e) => e.t === 'page.create' && pages.get(e.id)?.status === 'published').map((e) => (e as { id: number }).id));
  const pageOf = (elementId: number) => (ctx.db.prepare('SELECT page_id FROM content_elements WHERE id = ?').get(elementId) as { page_id: number } | undefined)?.page_id;

  ctx.db.transaction(() => {
    for (const entry of [...journal].reverse()) {
      try {
        switch (entry.t) {
          case 'page.create': {
            const page = pages.get(entry.id);
            if (!page) break; // schon gelöscht
            if (page.status === 'published') {
              kept.push(`Die Seite „${page.title}“ ist inzwischen veröffentlicht und bleibt.`);
              break;
            }
            // Eigene Unterseiten des Auftrags sind hier schon weg – was noch darunter liegt, stammt von jemand anderem
            if (ctx.db.prepare('SELECT 1 FROM pages WHERE parent_id = ?').get(entry.id)) {
              kept.push(`Unter der Seite „${page.title}“ liegen inzwischen andere Seiten – sie bleibt.`);
              break;
            }
            pages.delete(entry.id, { userId });
            undone++;
            break;
          }
          case 'page.update':
            if (!pages.get(entry.id)) break;
            pages.update(entry.id, { title: entry.title, meta: { seoTitle: entry.seoTitle, seoDescription: entry.seoDescription } }, { userId });
            undone++;
            break;
          case 'page.delete':
            trash.restore(entry.trashId);
            undone++;
            break;
          case 'element.create':
            if (!elementExists(ctx, entry.id) || staying.has(pageOf(entry.id)!)) break;
            elements.delete(entry.id, { userId });
            undone++;
            break;
          case 'element.update':
            if (!elementExists(ctx, entry.id)) break;
            elements.update(entry.id, entry.data, { userId });
            undone++;
            break;
          case 'element.reset': {
            const id = Number(entry.snapshot.row.id);
            if (elementExists(ctx, id)) elements.delete(id, { userId });
            elements.restore(entry.snapshot, { userId });
            undone++;
            break;
          }
          case 'element.delete':
            elements.restore(entry.snapshot, { userId });
            undone++;
            break;
          case 'order': {
            const present = new Set(elements.forPage(entry.pageId).map((el) => el.id));
            entry.ids.filter((id) => present.has(id)).forEach((id, i) => elements.move(id, i, { userId }));
            undone++;
            break;
          }
          case 'image.create':
            if (!media.get(entry.id)) break;
            // Der veröffentlichte Stand einer Seite (oder ein anderer Inhalt) kann das Bild noch zeigen
            if (media.usage(entry.id).length) {
              kept.push(`Ein Bild wird noch verwendet und bleibt in den Medien: „${media.get(entry.id)!.originalName}“.`);
              break;
            }
            media.delete(entry.id);
            undone++;
            break;
          case 'type.create':
            if (!contentTypes.list().some((t) => t.key === entry.key)) break;
            contentTypes.delete(entry.key);
            undone++;
            break;
          case 'record.create':
            if (!records.get(entry.id)) break;
            records.delete(entry.id, { userId });
            undone++;
            break;
        }
      } catch (err) {
        const e = err as { statusCode?: unknown; message?: unknown } | null;
        if (typeof e?.statusCode === 'number' && e.statusCode < 500) kept.push(String(e.message ?? 'Ein Schritt ließ sich nicht zurücknehmen.'));
        else {
          ctx.log.error({ err, step: entry.t }, 'Seiten-Assistent: Schritt ließ sich nicht zurücknehmen');
          kept.push('Ein Schritt ließ sich nicht zurücknehmen (Details im Server-Protokoll).');
        }
      }
    }
  })();
  return { undone, kept };
}

function elementExists(ctx: Pick<ExtensionContext, 'db'>, id: number): boolean {
  return !!ctx.db.prepare('SELECT 1 FROM content_elements WHERE id = ?').get(id);
}
