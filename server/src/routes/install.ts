import { databaseInfo } from '../db/connection';
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { safeEqual } from '../lib/crypto';
import { conflict, HttpError } from '../lib/errors';
import { installInputSchema, performInstall } from '../core/install';
import { createSession } from '../auth/session';
import { setSessionCookie } from './helpers';

const tokenSchema = z.object({ token: z.string().min(1).max(200) });

const installSchema = installInputSchema.extend({ token: z.string().min(1).max(200) });

function writable(dir: string) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export async function installRoutes(app: FastifyInstance, ctx: AppContext) {
  const limit = { rateLimit: { max: 20, timeWindow: '1 minute' } };

  const assertToken = (token: string) => {
    if (ctx.settings.isInstalled()) throw conflict('Elysium CMS ist bereits installiert.');
    if (!ctx.install.token || !safeEqual(token, ctx.install.token)) {
      throw new HttpError(403, 'INVALID_INSTALL_TOKEN', 'Der Installations-Token stimmt nicht. Du findest ihn in der Server-Konsole.');
    }
  };

  app.get('/api/install/status', async () => ({ installed: ctx.settings.isInstalled() }));

  app.post('/api/install/verify', { config: limit }, async (req) => {
    const { token } = tokenSchema.parse(req.body);
    assertToken(token);
    const major = Number(process.versions.node.split('.')[0]);
    const database = databaseInfo(ctx.db);
    const checks = [
      { key: 'node', label: 'Node.js ≥ 22', ok: major >= 22, detail: `v${process.versions.node}` },
      { key: 'sqlite', label: database.name, ok: true, detail: `v${database.version}` },
      { key: 'data', label: 'Datenverzeichnis beschreibbar', ok: writable(ctx.config.dataDir), detail: ctx.config.dataDir },
      { key: 'uploads', label: 'Upload-Verzeichnis beschreibbar', ok: writable(ctx.config.uploadsDir), detail: ctx.config.uploadsDir },
      {
        key: 'extensions',
        label: 'Extensions gefunden',
        ok: true,
        detail: `${ctx.extensions.list().length} im Ordner ${ctx.config.extensionsDir}`,
      },
    ];
    return { ok: checks.every((c) => c.ok), checks };
  });

  app.post('/api/install', { config: limit }, async (req, reply) => {
    // Erst der Token, dann der Rest: Die Adresse bleibt nach der Installation erreichbar, und Fremde sollen hier nichts auslösen
    assertToken(tokenSchema.parse(req.body).token);
    const input = installSchema.parse(req.body);
    const userId = await performInstall(ctx, input);
    const token = createSession(ctx.db, userId, req.ip, req.headers['user-agent'] ?? null);
    setSessionCookie(req, reply, token);
    return { ok: true };
  });
}
