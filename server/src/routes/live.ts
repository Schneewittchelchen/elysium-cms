import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppContext } from '../core/context';
import type { PageRecord } from '../core/types';
import { clientNetwork } from '../lib/net';

/**
 * Live-Updates fürs Frontend: ein dauerhaft offener Kanal (Server-Sent Events), über den Elysium CMS meldet, sobald sich
 * für Besucher etwas ändert – eine Seite veröffentlicht, zurückgezogen, verschoben, umbenannt oder gelöscht wird.
 * Das Frontend lädt dann die betroffenen Daten neu, statt auf den nächsten Seitenaufruf oder das Ende eines Caches zu warten.
 *
 * Gemeldet wird nur, *dass* sich etwas geändert hat (Ereignis, Seite, Pfad) – nie Inhalte. Deshalb genügt der Kanal
 * ohne Anmeldung, solange die Auslieferung öffentlich ist; ist sie es nicht, gibt es ihn nicht.
 */
const MAX_CLIENTS = 500;
const MAX_PER_CLIENT = 8;
/** Je IPv6-/48-Netz: Ein Anschluss bekommt oft viele /64-Netze und hätte sonst je /64 eigene 8 Plätze (wie bei der Anmelde-Bremse) */
const MAX_PER_NETWORK = 32;
const HEARTBEAT_MS = 25_000;
const PUBLIC_EVENTS: Record<string, string> = {
  'page:afterPublish': 'publish',
  'page:afterUnpublish': 'unpublish',
  'page:afterUpdate': 'update',
  'page:afterMove': 'move',
  'page:afterDelete': 'delete',
};

export async function liveRoutes(app: FastifyInstance, ctx: AppContext) {
  const clients = new Set<{ reply: FastifyReply; ip: string; network: string }>();

  /** War die Seite (jetzt zurückgezogen oder gelöscht) bis eben für alle öffentlich? Im Zeitfenster, in jeder Umgebung, Elternseite sichtbar */
  const wasPublic = (page: PageRecord) =>
    !page.environments.length &&
    (!page.unpublishAt || Date.parse(page.unpublishAt) > Date.now()) &&
    (!page.publishAt || Date.parse(page.publishAt) <= Date.now()) && (page.parentId === null || ctx.delivery.currentPath(page.parentId) !== null);

  ctx.extensions.onAny((event, payload) => {
    const kind = PUBLIC_EVENTS[event];
    if (!kind || clients.size === 0) return;
    const { page, path } = (payload ?? {}) as { page?: PageRecord; path?: string };
    // Entwürfe sind für Besucher unsichtbar – Änderungen daran gehen niemanden außerhalb etwas an
    if (page && kind !== 'publish' && kind !== 'unpublish' && page.status !== 'published') return;
    // Seite und Pfad nur nennen, wenn Besucher sie sehen (bzw. bis eben sehen konnten) – sonst verriete der Kanal
    // Adressen geplanter Seiten oder solcher unter einem Entwurf. Das Ereignis selbst kommt trotzdem (Frontend lädt neu).
    const shown = !page || (kind === 'unpublish' || kind === 'delete' ? wasPublic(page) : !!ctx.delivery.findById(page.id, false));
    const where = shown ? (path ?? (page && ctx.pages.exists(page.id) ? ctx.pages.pathOf(page.id) : null)) : null;
    const data = JSON.stringify({ event: kind, pageId: shown ? (page?.id ?? null) : null, path: where });
    for (const client of clients) client.reply.raw.write(`event: change\ndata: ${data}\n\n`);
  });

  const heartbeat = setInterval(() => {
    for (const client of clients) client.reply.raw.write(': ping\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref();
  app.addHook('onClose', async () => {
    clearInterval(heartbeat);
    for (const client of clients) client.reply.raw.end();
    clients.clear();
  });

  app.get('/api/delivery/events', async (req, reply) => {
    if (!ctx.settings.site().deliveryPublic) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Live-Updates gibt es nur, wenn die Auslieferung öffentlich ist (Einstellungen).' });
    }
    // Je Anschluss, nicht je Adresse: Ein IPv6-Anschluss hat beliebig viele Adressen (wie bei den übrigen Zählern)
    const source = clientNetwork(req.ip);
    const network = clientNetwork(req.ip, 48);
    const mine = [...clients].filter((c) => c.ip === source).length;
    const nearby = [...clients].filter((c) => c.network === network).length;
    if (clients.size >= MAX_CLIENTS || mine >= MAX_PER_CLIENT || nearby >= MAX_PER_NETWORK) {
      return reply.code(429).header('Retry-After', '30').send({ error: 'RATE_LIMITED', message: 'Zu viele offene Verbindungen.' });
    }
    // Ab hier schreibt die Route selbst – die schon gesetzten Kopfzeilen (CORS, Sicherheit) nimmt sie mit
    reply.hijack();
    reply.raw.writeHead(200, {
      ...(reply.getHeaders() as Record<string, string>),
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      // nginx und andere Proxys sollen nichts zurückhalten
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write('retry: 5000\n: verbunden\n\n');
    const client = { reply, ip: source, network };
    clients.add(client);
    req.raw.on('close', () => clients.delete(client));
  });
}
