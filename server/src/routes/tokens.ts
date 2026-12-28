import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { authOf, guard } from '../auth/guard';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { ALL } from '../auth/permissions';
import { randomToken, sha256 } from '../lib/crypto';
import { parseId } from './helpers';
import { currentPasswordCheck } from './auth';

/** API-Tokens */
export async function tokenRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const assertCurrentPassword = currentPasswordCheck(ctx);

  /**
   * Wessen Tokens jemand sieht und widerrufen darf: Administratoren (alle Rechte) alle, sonst nur die eigenen. Fremde
   * Tokens – etwa der Agent-Token eines Administrators oder der Delivery-Token der Website – bleiben so unangetastet.
   */
  const tokenScope = (req: FastifyRequest) => {
    const auth = authOf(req);
    return auth.can(ALL) ? { sql: '1 = 1', params: [] as number[] } : { sql: 'api_tokens.created_by = ?', params: [auth.user.id] };
  };

  app.get('/api/admin/tokens', { preHandler: guard('tokens.manage') }, async (req) => {
    const own = tokenScope(req);
    return (
      db
        .prepare(
          `SELECT api_tokens.id, api_tokens.name, token_prefix, scope, last_used_at, expires_at, api_tokens.created_at, u.name AS creator
           FROM api_tokens LEFT JOIN users u ON u.id = api_tokens.created_by WHERE ${own.sql} ORDER BY api_tokens.created_at DESC`,
        )
        .all(...own.params) as { id: number; name: string; token_prefix: string; scope: string; last_used_at: string | null; expires_at: string | null; created_at: string; creator: string | null }[]
    ).map((t) => ({
      id: t.id,
      name: t.name,
      prefix: t.token_prefix,
      scope: t.scope,
      lastUsedAt: t.last_used_at,
      expiresAt: t.expires_at,
      createdAt: t.created_at,
      creator: t.creator,
    }));
  });

  app.post('/api/admin/tokens', { preHandler: guard('tokens.manage') }, async (req) => {
    const input = z
      .object({
        name: z.string().trim().min(1, 'Name fehlt').max(80),
        scope: z.enum(['delivery', 'preview', 'mcp', 'mcp-read']),
        expiresInDays: z.number().int().min(1).max(3650).nullable().default(null),
        currentPassword: z.string().max(200).default(''),
      })
      .parse(req.body);
    if (input.scope === 'preview' && !authOf(req).can('pages.view')) {
      throw forbidden('Preview-Tokens zeigen Entwürfe – dafür brauchst du das Recht „Seiten ansehen“.');
    }
    // Ein Preview-Token gilt für alle Seiten – wer nur einen Teilbereich sehen darf, käme damit an fremde Entwürfe.
    if (input.scope === 'preview' && authOf(req).user.pageMounts !== null) {
      throw forbidden('Preview-Tokens zeigen Entwürfe aller Seiten – dein Zugriff ist auf einen Seitenbereich beschränkt.');
    }
    // Ein Token gilt dauerhaft und ohne zweiten Faktor – wie bei Passkeys soll ihn eine gekaperte Sitzung allein nicht anlegen können.
    if (!input.currentPassword) throw badRequest('Zum Anlegen eines Tokens bitte das aktuelle Passwort eingeben.');
    await assertCurrentPassword(authOf(req).user.id, input.currentPassword);
    const token = `mdt_${randomToken(32)}`;
    const expiresAt = input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString() : null;
    const res = db
      .prepare('INSERT INTO api_tokens (name, token_hash, token_prefix, scope, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(input.name, sha256(token), token.slice(0, 10), input.scope, expiresAt, authOf(req).user.id, now());
    ctx.audit(req, 'token.create', 'token', Number(res.lastInsertRowid), `API-Token „${input.name}“ (${input.scope}) erstellt`);
    // Der Klartext wird genau einmal ausgegeben und nirgends gespeichert.
    return { id: Number(res.lastInsertRowid), token };
  });

  app.delete('/api/admin/tokens/:id', { preHandler: guard('tokens.manage') }, async (req) => {
    const id = parseId(req);
    const own = tokenScope(req);
    // Ohne Kurznamen für die Tabelle: Den kennt MariaDB 10.11 in DELETE nicht
    const res = db.prepare(`DELETE FROM api_tokens WHERE id = ? AND ${own.sql}`).run(id, ...own.params);
    if (res.changes === 0) throw notFound('Token nicht gefunden.');
    ctx.audit(req, 'token.delete', 'token', id, `API-Token #${id} widerrufen`);
    return { ok: true };
  });
}
