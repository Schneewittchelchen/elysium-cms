import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../core/context';
import { HttpError, notFound } from '../lib/errors';
import { RESIZABLE, parseImageParams, variant } from '../content/images';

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
    const ip = address.includes(':') ? address.split(':').slice(0, 4).join(':') : address;
    const now = Date.now();
    if (recent.size > 10_000) for (const [k, v] of recent) if (v.resetAt < now) recent.delete(k);
    const entry = recent.get(ip);
    if (!entry || entry.resetAt < now) return void recent.set(ip, { count: 1, resetAt: now + 60_000 });
    if (++entry.count > NEW_VARIANTS_PER_MINUTE) throw new HttpError(429, 'RATE_LIMITED', 'Zu viele Anfragen. Bitte warte einen Moment.');
  }

  app.get('/uploads/:file', async (req, reply) => {
    const { file } = req.params as { file: string };
    if (!FILENAME.test(file)) throw notFound('Datei nicht gefunden.');
    const media = ctx.media.getByFilename(file);
    if (!media || !fs.existsSync(ctx.media.filePath(media))) throw notFound('Datei nicht gefunden.');

    reply.header('X-Content-Type-Options', 'nosniff');
    const params = parseImageParams(req.query as Record<string, unknown>);
    if (params && RESIZABLE.has(media.mime)) {
      const v = await variant(media, ctx.media.filePath(media), ctx.media.variantsDir, params, () => countNewVariant(req.ip));
      // Varianten hängen vom Fokuspunkt ab → nicht ewig cachen
      return reply
        .type(v.mime)
        .header('Cache-Control', 'public, max-age=86400')
        .sendFile(path.basename(v.file), ctx.media.variantsDir, { cacheControl: false });
    }
    return reply
      .type(media.mime)
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .sendFile(file, ctx.config.uploadsDir, { cacheControl: false });
  });
}
