import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../core/context';
import { notFound } from '../lib/errors';
import { RESIZABLE, parseImageParams, variant } from '../content/images';

const FILENAME = /^[A-Za-z0-9]{8,40}\.(jpg|png|gif|webp|avif|pdf|mp4)$/;

/**
 * /uploads/<datei>                 → Original (mit Range-Support für Videos)
 * /uploads/<datei>?w=800&format=webp → Bild-Variante, um den Fokuspunkt zugeschnitten
 */
export async function uploadRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/uploads/:file', async (req, reply) => {
    const { file } = req.params as { file: string };
    if (!FILENAME.test(file)) throw notFound('Datei nicht gefunden.');
    const media = ctx.media.getByFilename(file);
    if (!media || !fs.existsSync(ctx.media.filePath(media))) throw notFound('Datei nicht gefunden.');

    reply.header('X-Content-Type-Options', 'nosniff');
    const params = parseImageParams(req.query as Record<string, unknown>);
    if (params && RESIZABLE.has(media.mime)) {
      const v = await variant(media, ctx.media.filePath(media), ctx.media.variantsDir, params);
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
