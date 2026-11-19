import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { sha256 } from '../lib/crypto';
import { HttpError, notFound } from '../lib/errors';
import { normalizePath, type DeliveryOptions } from '../content/delivery';

/**
 * Delivery-API – bewusst simpel:
 *
 *   GET /page                    → Startseite (Standardsprache)
 *   GET /page/produkte           → Seite „Produkte“
 *   GET /page/en/products        → Englische Fassung
 *   GET /api/delivery/navigation | /routes | /pages/:id | /redirects
 *   GET /sitemap.xml, /robots.txt
 *
 * Veröffentlichte Seiten sind (je nach Einstellung) öffentlich. Entwürfe gibt es mit
 * `?preview=1` und einem Preview-Token (Authorization: Bearer mdt_…) oder als angemeldeter Redakteur.
 */
export async function deliveryRoutes(app: FastifyInstance, ctx: AppContext) {
  // „Zuletzt verwendet“ höchstens einmal pro Minute schreiben – nicht bei jeder einzelnen Anfrage
  const touchToken = ctx.db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)');

  /**
   * Prüft Zugriff und setzt passende Cache-Header: Antworten, die von Token oder Session
   * abhängen, dürfen nie in geteilten Caches (CDN, Proxy) landen.
   */
  function access(req: FastifyRequest, reply: FastifyReply): DeliveryOptions & { mounts: number[] | null } {
    const header = req.headers.authorization;
    let scope: string | null = null;
    if (header?.startsWith('Bearer ')) {
      const token = header.slice(7).trim();
      const row = ctx.db
        .prepare('SELECT id, scope, expires_at FROM api_tokens WHERE token_hash = ?')
        .get(sha256(token)) as { id: number; scope: string; expires_at: string | null } | undefined;
      if (!row || (row.expires_at && Date.parse(row.expires_at) < Date.now())) {
        throw new HttpError(401, 'INVALID_TOKEN', 'Ungültiger oder abgelaufener API-Token.');
      }
      scope = row.scope;
      touchToken.run(now(), row.id, new Date(Date.now() - 60_000).toISOString());
    }
    const sessionPreview = !!req.auth?.can('pages.view');
    if (!scope && !sessionPreview && !ctx.settings.site().deliveryPublic) {
      throw new HttpError(401, 'TOKEN_REQUIRED', 'Für die Delivery-API wird ein API-Token benötigt.');
    }
    const query = (req.query ?? {}) as Record<string, unknown>;
    const wantsPreview = ['1', 'true'].includes(String(query.preview ?? ''));
    if (wantsPreview && scope !== 'preview' && !sessionPreview) {
      throw new HttpError(403, 'PREVIEW_FORBIDDEN', 'Für die Vorschau wird ein Preview-Token benötigt.');
    }
    const personalized = !!scope || !!req.auth || !ctx.settings.site().deliveryPublic;
    reply.header('Vary', 'Authorization, Cookie, X-Mediend-Env');
    reply.header('Cache-Control', personalized || wantsPreview ? 'private, no-store' : 'public, max-age=0, must-revalidate');
    const envRaw = (typeof query.env === 'string' ? query.env : undefined) ?? req.headers['x-mediend-env'];
    const env = typeof envRaw === 'string' && envRaw.length <= 40 ? envRaw : undefined;
    const lang = typeof query.lang === 'string' && /^[a-z]{2}(-[a-z]{2})?$/.test(query.lang) ? query.lang : undefined;
    // Vorschau über die Anmeldung (ohne Preview-Token): Wer auf Seitenbereiche beschränkt ist, sieht nur dort Entwürfe.
    // (gilt für Seiteninhalte ebenso wie für Navigation, Routen und Verweise – siehe DeliveryOptions.mounts)
    const mounts = wantsPreview && scope !== 'preview' ? (req.auth?.user.pageMounts ?? null) : null;
    return { preview: wantsPreview, env, lang, baseUrl: ctx.config.publicUrl ?? `${req.protocol}://${req.host}`, mounts };
  }

  const assertPreviewAllowed = (pageId: number, opts: { preview: boolean; mounts: number[] | null }) => {
    if (opts.preview && !ctx.pages.isWithin(pageId, opts.mounts)) {
      throw new HttpError(403, 'PREVIEW_FORBIDDEN', 'Diese Seite liegt außerhalb deines Bereichs.');
    }
  };

  /** Basis-URL eines Frontends (für Sitemap/robots). Ohne Frontends: das Backend selbst. */
  function frontend(req: FastifyRequest, name?: string) {
    const fronts = ctx.settings.site().frontends;
    const chosen =
      (name && fronts.find((f) => f.name.toLowerCase() === name.toLowerCase())) ||
      fronts.find((f) => f.name.toLowerCase() === 'live') ||
      fronts[0];
    return { name: chosen?.name, base: (chosen?.url ?? ctx.config.publicUrl ?? `${req.protocol}://${req.host}`).replace(/\/+$/, '') };
  }

  app.get('/api/delivery/navigation', async (req, reply) => ctx.delivery.navigation(access(req, reply)));
  app.get('/api/delivery/routes', async (req, reply) => ctx.delivery.routes(access(req, reply)));

  // Datensätze (News, Produkte …): Liste (neueste zuerst, ?limit=&offset=) und einzeln
  app.get('/api/delivery/records/:type', async (req, reply) => {
    const opts = access(req, reply);
    const { type } = z.object({ type: z.string().max(60) }).parse(req.params);
    const q = z
      .object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) })
      .parse(req.query ?? {});
    const list = ctx.delivery.recordList(type, opts, q);
    if (!list) throw notFound(`Datensatz-Typ „${type}“ gibt es nicht.`);
    return list;
  });

  app.get('/api/delivery/records/:type/:id', async (req, reply) => {
    const opts = access(req, reply);
    const { type, id } = z.object({ type: z.string().max(60), id: z.coerce.number().int().positive() }).parse(req.params);
    const rec = ctx.delivery.record(type, id, opts);
    if (!rec) throw notFound('Datensatz nicht gefunden.');
    return rec;
  });

  app.get('/api/delivery/pages/:id', async (req, reply) => {
    const opts = access(req, reply);
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    const page = ctx.delivery.findById(id, opts.preview, opts.lang, opts.env, opts.mounts);
    if (!page) throw notFound('Seite nicht gefunden.');
    assertPreviewAllowed(page.id, opts);
    return ctx.delivery.render(page, opts);
  });

  // Alle Weiterleitungen – z. B. für next.config.js oder Netlify _redirects
  app.get('/api/delivery/redirects', async (req, reply) => {
    const { env } = access(req, reply);
    const pathOf = ctx.delivery.pathResolver(env); // ein Seitenbaum pro Sprache statt einer pro Weiterleitung
    return ctx.redirects
      .list()
      .map((r) => ({
        from: r.fromPath,
        to: r.toUrl ?? (r.toPageId ? pathOf(r.toPageId, r.toLang || undefined) : null),
        status: r.statusCode,
      }))
      .filter((r) => r.to);
  });

  // Seiten per Pfad: /page = Startseite, /page/produkte = Seite „Produkte“, /page/en/… = Englisch
  const byPath = async (req: FastifyRequest, reply: FastifyReply) => {
    const raw = req.url.split('?')[0]!.replace(/^\/page/, '') || '/';
    const opts = access(req, reply);
    const found = ctx.delivery.findByPath(raw, opts.preview, opts.env, opts.mounts);
    if (found) {
      assertPreviewAllowed(found.page.id, opts);
      return ctx.delivery.render(found.page, { ...opts, lang: found.lang });
    }

    // Keine Seite → Weiterleitung?
    const redirect = ctx.redirects.find(raw);
    if (redirect) {
      const to = redirect.toUrl ?? (redirect.toPageId ? ctx.delivery.currentPath(redirect.toPageId, redirect.toLang || undefined, opts.env) : null);
      if (to) {
        ctx.redirects.hit(redirect.id);
        // Nur interne Ziele bekommen einen Location-Header (dieselbe API, der Client landet beim neuen Seiten-JSON).
        // Externe Ziele stehen ausschließlich im JSON/X-Mediend-Redirect: Ein Frontend, das Weiterleitungen automatisch
        // folgt, würde sonst die Antwort eines fremden Servers als Seite rendern (und serverseitig beliebige Adressen abrufen).
        // Header vertragen nur ASCII – alles andere wird kodiert (im JSON steht das Ziel unverändert)
        const headerSafe = to.replace(/[^\x21-\x7e]/g, (c) => encodeURIComponent(c));
        reply.code(redirect.statusCode).header('X-Mediend-Redirect', headerSafe);
        if (to.startsWith('/')) reply.header('Location', `/page${headerSafe === '/' ? '' : headerSafe}`);
        return { redirect: { from: redirect.fromPath, to, status: redirect.statusCode } };
      }
    }
    reply.code(404);
    return { error: 'NOT_FOUND', message: 'Seite nicht gefunden.', path: normalizePath(raw) };
  };
  app.get('/page', byPath);
  app.get('/page/*', byPath);

  // Sitemap & robots.txt – das Frontend kann sie 1:1 durchreichen (?frontend=Staging für andere Umgebungen)
  const sitemap = async (req: FastifyRequest, reply: FastifyReply) => {
    access(req, reply);
    const q = (req.query ?? {}) as Record<string, unknown>;
    reply.type('application/xml; charset=utf-8');
    // Die Sitemap gilt für genau ein Frontend → nur Seiten, die es in dieser Umgebung gibt
    const target = frontend(req, typeof q.frontend === 'string' ? q.frontend : undefined);
    return ctx.delivery.sitemap(target.base, target.name);
  };
  const robots = async (req: FastifyRequest, reply: FastifyReply) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const { base, name } = frontend(req, typeof q.frontend === 'string' ? q.frontend : undefined);
    // Ohne Frontend und ohne öffentliche URL stammt die Adresse aus dem Host-Header der Anfrage – das darf kein Cache festhalten
    const fromRequest = !name && !ctx.config.publicUrl;
    reply.type('text/plain; charset=utf-8').header('Cache-Control', fromRequest ? 'no-store' : 'public, max-age=3600');
    return ctx.settings.site().robotsTxt.replaceAll('{sitemap}', `${base}/sitemap.xml`);
  };
  app.get('/sitemap.xml', sitemap);
  app.get('/api/delivery/sitemap.xml', sitemap);
  app.get('/robots.txt', robots);
  app.get('/api/delivery/robots.txt', robots);

  // Die Domain selbst führt ins Backend
  app.get('/', async (_req, reply) => reply.redirect('/admin/'));
}
