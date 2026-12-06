import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../core/context';
import { HttpError, notFound } from '../lib/errors';
import { RESIZABLE, parseImageParams, variant } from '../content/images';
import { clientNetwork } from '../lib/net';

const FILENAME = /^[A-Za-z0-9]{8,40}\.(jpg|png|gif|webp|avif|pdf|mp4)$/;

/** Neue Varianten pro IP und Minute (bereits erzeugte zählen nicht – die kosten nichts). */
const NEW_VARIANTS_PER_MINUTE = 240;
/**
 * /uploads/<datei>                 → Original (mit Range-Support für Videos)
 * /uploads/<datei>?w=800&format=webp → Bild-Variante, um den Fokuspunkt zugeschnitten
 */
export async function uploadRoutes(app: FastifyInstance, ctx: AppContext) {
  // Zähler gehört zu dieser Server-Instanz
  const recent = new Map<string, { count: number; resetAt: number }>();
  function countNewVariant(address: string) {
    // IPv6: Ein Anschluss hat ein ganzes /64-Netz – die ersten vier Blöcke zählen als ein Absender
    // (ausgeschrieben – in der Kurzschreibweise „2001:db8::1“ stünden an vierter Stelle schon Teile der Geräteadresse)
    const ip = clientNetwork(address);
    const now = Date.now();
    if (recent.size > 10_000) for (const [k, v] of recent) if (v.resetAt < now) recent.delete(k);
    const entry = recent.get(ip);
    if (!entry || entry.resetAt < now) return void recent.set(ip, { count: 1, resetAt: now + 60_000 });
    if (++entry.count > NEW_VARIANTS_PER_MINUTE) throw new HttpError(429, 'RATE_LIMITED', 'Zu viele Anfragen. Bitte warte einen Moment.');
  }

  /** So viele neue Varianten darf ein Anschluss gleichzeitig in Arbeit haben (eine Seite voller Bilder passt hinein) */
  const MAX_PENDING_PER_CLIENT = 30;
  const pending = new Map<string, number>();

  app.get('/uploads/:file', async (req, reply) => {
    const { file } = req.params as { file: string };
    if (!FILENAME.test(file)) throw notFound('Datei nicht gefunden.');
    const media = ctx.media.getByFilename(file);
    if (!media || !fs.existsSync(ctx.media.filePath(media))) throw notFound('Datei nicht gefunden.');

    reply.header('X-Content-Type-Options', 'nosniff');
    // Hochgeladene Dateien darf jede Website einbetten (z. B. die Speisekarte als PDF im iframe des Frontends) –
    // für das Backend selbst bleibt das Einbetten verboten
    reply.removeHeader('X-Frame-Options');
    const csp = reply.getHeader('Content-Security-Policy');
    if (typeof csp === 'string') reply.header('Content-Security-Policy', csp.replace(/frame-ancestors [^;]*/, 'frame-ancestors *'));
    const params = parseImageParams(req.query as Record<string, unknown>);
    if (params && RESIZABLE.has(media.mime)) {
      // Gerechnet wird nacheinander (mit begrenzter Warteschlange): Ein einzelner Anschluss darf sie nicht allein füllen,
      // sonst bekämen alle anderen für neue Bildgrößen Fehler.
      const client = clientNetwork(req.ip);
      let counted = false;
      try {
        const v = await variant(media, ctx.media.filePath(media), ctx.media.variantsDir, params, () => {
          countNewVariant(req.ip);
          const n = pending.get(client) ?? 0;
          if (n >= MAX_PENDING_PER_CLIENT) throw new HttpError(429, 'RATE_LIMITED', 'Zu viele Anfragen. Bitte warte einen Moment.');
          pending.set(client, n + 1);
          counted = true;
        }, client);
        // Varianten hängen vom Fokuspunkt ab → nicht ewig cachen
        return reply
          .type(v.mime)
          .header('Cache-Control', 'public, max-age=86400')
          .sendFile(path.basename(v.file), ctx.media.variantsDir, { cacheControl: false });
      } finally {
        if (counted) {
          const n = (pending.get(client) ?? 1) - 1;
          if (n > 0) pending.set(client, n);
          else pending.delete(client);
        }
      }
    }
    return reply
      .type(media.mime)
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .sendFile(file, ctx.config.uploadsDir, { cacheControl: false });
  });
}
