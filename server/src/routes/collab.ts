import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { authOf, guard } from '../auth/guard';
import { parseId } from './helpers';

/**
 * Gemeinsames Arbeiten an einer Seite:
 *  - Anwesenheit: Wer hat die Seite gerade im Editor offen? (nur im Speicher, verfällt von selbst)
 *  - Kommentare:  Notizen an der Seite oder an einem ihrer Elemente, zum Abhaken
 *
 * Beides sieht, wer die Seite sehen darf (Recht „Seiten ansehen“ und – falls eingeschränkt – der eigene Seitenbereich).
 */
const PRESENCE_TTL_MS = 30_000;
const MAX_COMMENTS_PER_PAGE = 500;

export async function collabRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, pages } = ctx;

  const assertPage = (req: FastifyRequest, pageId: number) => {
    const page = pages.require(pageId);
    if (!pages.isWithin(page.id, authOf(req).user.pageMounts)) throw forbidden('Diese Seite liegt außerhalb deines Bereichs.');
    return page;
  };

  // ---------------------------------------------------------------- Anwesenheit
  /** Seite → Benutzer → zuletzt gemeldet */
  const present = new Map<number, Map<number, { name: string; seen: number }>>();
  const sweep = (pageId: number) => {
    const here = present.get(pageId);
    if (!here) return;
    const limit = Date.now() - PRESENCE_TTL_MS;
    for (const [userId, entry] of here) if (entry.seen < limit) here.delete(userId);
    if (here.size === 0) present.delete(pageId);
  };
  const openComments = db.prepare('SELECT COUNT(*) AS n FROM comments WHERE page_id = ? AND resolved_at IS NULL');

  /** Lebenszeichen des Editors (alle paar Sekunden): meldet die eigene Anwesenheit und liefert, wer sonst noch da ist */
  app.post('/api/admin/pages/:id/presence', { preHandler: guard('pages.view') }, async (req) => {
    const auth = authOf(req);
    const page = assertPage(req, parseId(req));
    const { leave } = z.object({ leave: z.boolean().optional() }).parse(req.body ?? {});
    if (leave) present.get(page.id)?.delete(auth.user.id);
    else {
      if (!present.has(page.id)) present.set(page.id, new Map());
      present.get(page.id)!.set(auth.user.id, { name: auth.user.name, seen: Date.now() });
    }
    sweep(page.id);
    const others = [...(present.get(page.id) ?? [])].filter(([userId]) => userId !== auth.user.id).map(([userId, entry]) => ({ id: userId, name: entry.name }));
    return { others, openComments: (openComments.get(page.id) as { n: number }).n };
  });

  // ---------------------------------------------------------------- Kommentare
  type Row = { id: number; page_id: number; element_id: number | null; author_id: number | null; author: string | null; body: string; created_at: string; resolved_at: string | null; resolver: string | null };
  const list = (pageId: number, req: FastifyRequest) => {
    const auth = authOf(req);
    const onPage = new Set(ctx.elements.forPage(pageId).map((e) => e.id));
    return (
      db
        .prepare(
          `SELECT c.id, c.page_id, c.element_id, c.author_id, a.name AS author, c.body, c.created_at, c.resolved_at, r.name AS resolver
             FROM comments c LEFT JOIN users a ON a.id = c.author_id LEFT JOIN users r ON r.id = c.resolved_by
            WHERE c.page_id = ? ORDER BY c.created_at`,
        )
        .all(pageId) as Row[]
    ).map((c) => ({
      id: c.id,
      body: c.body,
      // Das Element kann inzwischen gelöscht sein – dann gilt der Kommentar der Seite
      elementId: c.element_id !== null && onPage.has(c.element_id) ? c.element_id : null,
      author: c.author,
      createdAt: c.created_at,
      resolvedAt: c.resolved_at,
      resolvedBy: c.resolver,
      /** Löschen darf, wer ihn geschrieben hat – oder wer alles darf */
      canDelete: c.author_id === auth.user.id || auth.can('*'),
    }));
  };

  app.get('/api/admin/pages/:id/comments', { preHandler: guard('pages.view') }, async (req) => list(assertPage(req, parseId(req)).id, req));

  app.post('/api/admin/pages/:id/comments', { preHandler: guard('pages.view'), config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const auth = authOf(req);
    const page = assertPage(req, parseId(req));
    const input = z.object({ body: z.string().trim().min(1, 'Der Kommentar ist leer').max(2000), elementId: z.number().int().positive().nullable().optional() }).parse(req.body);
    if (input.elementId != null && ctx.elements.get(input.elementId)?.pageId !== page.id) throw badRequest('Dieses Element gehört nicht zu dieser Seite.');
    const count = (db.prepare('SELECT COUNT(*) AS n FROM comments WHERE page_id = ?').get(page.id) as { n: number }).n;
    if (count >= MAX_COMMENTS_PER_PAGE) throw badRequest(`Mehr als ${MAX_COMMENTS_PER_PAGE} Kommentare pro Seite sind nicht möglich – bitte erledigte löschen.`);
    db.prepare('INSERT INTO comments (page_id, element_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)').run(page.id, input.elementId ?? null, auth.user.id, input.body, now());
    return list(page.id, req);
  });

  const commentOf = (req: FastifyRequest) => {
    const row = db.prepare('SELECT id, page_id, author_id FROM comments WHERE id = ?').get(parseId(req)) as { id: number; page_id: number; author_id: number | null } | undefined;
    if (!row) throw notFound('Kommentar nicht gefunden.');
    assertPage(req, row.page_id);
    return row;
  };

  /** Abhaken bzw. wieder öffnen – das darf jede Person, die die Seite sieht */
  app.patch('/api/admin/comments/:id', { preHandler: guard('pages.view') }, async (req) => {
    const auth = authOf(req);
    const row = commentOf(req);
    const { resolved } = z.object({ resolved: z.boolean() }).parse(req.body);
    db.prepare('UPDATE comments SET resolved_at = ?, resolved_by = ? WHERE id = ?').run(resolved ? now() : null, resolved ? auth.user.id : null, row.id);
    return list(row.page_id, req);
  });

  app.delete('/api/admin/comments/:id', { preHandler: guard('pages.view') }, async (req) => {
    const auth = authOf(req);
    const row = commentOf(req);
    if (row.author_id !== auth.user.id && !auth.can('*')) throw forbidden('Löschen kann einen Kommentar nur, wer ihn geschrieben hat.');
    db.prepare('DELETE FROM comments WHERE id = ?').run(row.id);
    return list(row.page_id, req);
  });
}
