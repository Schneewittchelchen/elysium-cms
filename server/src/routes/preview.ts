import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { ROOT_DIR } from '../config';

const DEMO_DIR = path.join(ROOT_DIR, 'server', 'demo');
const FILES: Record<string, string> = { 'app.js': 'application/javascript', 'style.css': 'text/css', 'index.html': 'text/html' };

/**
 * /bridge.js – Skript für Frontends (Live-Vorschau im Editor)
 * /live.js   – Skript für Frontends (meldet Besuchern, wenn etwas veröffentlicht wurde)
 * /visits.js – Skript für Frontends (meldet Seitenaufrufe für die Besucherstatistik)
 * /demo/…    – kleines Demo-Frontend, das die Delivery-API nutzt
 *
 * Beide dürfen im Editor-iframe laufen (frame-ancestors), alles andere bleibt unrahmbar.
 */
export async function previewRoutes(app: FastifyInstance) {
  const send = (reply: FastifyReply, name: string) => {
    const file = path.join(DEMO_DIR, name);
    if (!fs.existsSync(file)) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Nicht gefunden.' });
    reply.removeHeader('X-Frame-Options');
    return reply
      .type(`${FILES[name] ?? 'application/javascript'}; charset=utf-8`)
      .header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: blob: http: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors *",
      )
      .header('Cache-Control', 'no-cache')
      .send(fs.readFileSync(file));
  };

  app.get('/bridge.js', async (_req, reply) => send(reply, 'bridge.js'));
  // Live-Updates für Besucher (siehe routes/live.ts) – das kleine Skript dazu
  app.get('/live.js', async (_req, reply) => send(reply, 'live.js'));
  // Besucherstatistik (siehe routes/visits.ts)
  app.get('/visits.js', async (_req, reply) => send(reply, 'visits.js'));
  app.get('/demo', async (_req, reply) => reply.redirect('/demo/'));
  app.get('/demo/*', async (req, reply) => {
    const name = (req.params as { '*': string })['*'];
    // Object.hasOwn: „constructor“ & Co. sind keine Dateien
    return send(reply, Object.hasOwn(FILES, name) && name !== 'index.html' ? name : 'index.html');
  });
}
