import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { sha256 } from '../lib/crypto';
import { checkApiToken } from '../auth/api-tokens';
import { HttpError, notFound } from '../lib/errors';
import { normalizePath, type DeliveryOptions } from '../content/delivery';
import { generateTypes } from '../content/typegen';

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
  /**
   * ETag für öffentliche Antworten: Wer die aktuelle Fassung schon hat (Browser, CDN, Build-Werkzeug), bekommt auf
   * die Nachfrage nur „304 Not Modified“ statt noch einmal das ganze JSON. Persönliche Antworten (Vorschau, Token,
   * Anmeldung) bleiben außen vor – sie werden ohnehin nie zwischengespeichert.
   */
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.method !== 'GET' || reply.statusCode !== 200 || typeof payload !== 'string') return payload;
    const url = req.url.split('?')[0]!;
    if (url !== '/page' && !url.startsWith('/page/') && !url.startsWith('/api/delivery/')) return payload;
    if (!String(reply.getHeader('cache-control') ?? '').startsWith('public')) return payload;
    const etag = `"${sha256(payload).slice(0, 32)}"`;
    reply.header('ETag', etag);
    const known = req.headers['if-none-match'];
    if (known && known.split(',').some((v) => v.trim().replace(/^W\//, '') === etag)) {
      reply.code(304);
      return '';
    }
    return payload;
  });

  /** Meldungen, wenn ein mitgeschickter Token nicht gilt (Regeln: checkApiToken – dieselben wie für Extensions) */
  const refused = {
    invalid: 'Ungültiger oder abgelaufener API-Token.',
    'preview-owner': 'Dieser Preview-Token gilt nicht mehr: Das Konto, das ihn angelegt hat, ist deaktiviert, gelöscht oder darf keine Entwürfe mehr sehen. Bitte einen neuen anlegen.',
    'agent-owner': 'Dieser Token gilt nicht mehr: Das Konto, das ihn angelegt hat, ist deaktiviert oder gelöscht.',
  } as const;

  /**
   * Prüft Zugriff und setzt passende Cache-Header: Antworten, die von Token oder Session
   * abhängen, dürfen nie in geteilten Caches (CDN, Proxy) landen. `scope`: Art des mitgeschickten (gültigen) Tokens.
   */
  function access(req: FastifyRequest, reply: FastifyReply): DeliveryOptions & { mounts: number[] | null; scope: string | null } {
    const token = checkApiToken(ctx.db, req.headers.authorization);
    if (token && !token.ok) throw new HttpError(401, 'INVALID_TOKEN', refused[token.reason]);
    const scope = token?.scope ?? null;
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
    reply.header('Vary', 'Authorization, Cookie, X-Elysium-Env');
    // Ohne ELYSIUM_PUBLIC_URL stammen die Medien-Adressen in der Antwort aus dem Host-Header der Anfrage. Hielte ein
    // CDN so eine Antwort fest, könnte jemand mit einem gefälschten Host fremde Adressen an alle Besucher verteilen.
    const shared = ctx.config.publicUrl ? ctx.settings.site().deliveryCacheSeconds : 0;
    reply.header(
      'Cache-Control',
      personalized || wantsPreview
        ? 'private, no-store'
        : shared > 0
          ? // CDNs dürfen eine Weile aus dem Zwischenspeicher antworten und im Hintergrund auffrischen; Browser fragen immer nach
            `public, max-age=0, s-maxage=${shared}, stale-while-revalidate=${shared}`
          : 'public, max-age=0, must-revalidate',
    );
    const envRaw = (typeof query.env === 'string' ? query.env : undefined) ?? req.headers['x-elysium-env'];
    const env = typeof envRaw === 'string' && envRaw.length <= 40 ? envRaw : undefined;
    const lang = typeof query.lang === 'string' && /^[a-z]{2}(-[a-z]{2})?$/.test(query.lang) ? query.lang : undefined;
    // Vorschau über die Anmeldung (ohne Preview-Token): Wer auf Seitenbereiche beschränkt ist, sieht nur dort Entwürfe.
    // (gilt für Seiteninhalte ebenso wie für Navigation, Routen und Verweise – siehe DeliveryOptions.mounts)
    const mounts = wantsPreview && scope !== 'preview' ? (req.auth?.user.pageMounts ?? null) : null;
    return { preview: wantsPreview, env, lang, baseUrl: ctx.config.publicUrl ?? `${req.protocol}://${req.host}`, mounts, scope };
  }

  const assertPreviewAllowed = (pageId: number, opts: { preview: boolean; mounts: number[] | null }) => {
    if (opts.preview && !ctx.pages.isWithin(pageId, opts.mounts)) {
      throw new HttpError(403, 'PREVIEW_FORBIDDEN', 'Diese Seite liegt außerhalb deines Bereichs.');
    }
  };

  /**
   * Basis-URL eines Frontends (für Sitemap/robots). Ohne Frontends: das Backend selbst. Ohne ausdrückliche Wahl nie
   * eine Website auf dem eigenen Rechner (der Installer trägt „Dev http://localhost:…“ ein) – die gehört in keine Sitemap.
   *
   * Eine andere als die Standard-Website gilt nur für `trusted` (gültiger Token für Auslieferung/Vorschau oder
   * angemeldet): Sonst verriete `?frontend=Staging` jedem die Adresse der Staging-Website. Websites auf dem eigenen
   * Rechner verraten nichts und bleiben frei wählbar. Ohne Berechtigung gilt die Standard-Website. `chosenOther`: Eine
   * andere Website wurde wegen der Berechtigung gewählt – die Antwort darf dann in keinen geteilten Cache.
   */
  function frontend(req: FastifyRequest, name: string | undefined, trusted: boolean) {
    const fronts = ctx.settings.site().frontends;
    const onThisMachine = (url: string) => {
      try {
        return /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)$|\.localhost$/i.test(new URL(url).hostname);
      } catch {
        return true;
      }
    };
    const standard = fronts.find((f) => f.name.toLowerCase() === 'live') || fronts.find((f) => !onThisMachine(f.url));
    const named = name ? fronts.find((f) => f.name.toLowerCase() === name.toLowerCase()) : undefined;
    const open = !!named && (named === standard || onThisMachine(named.url));
    const chosen = named && (open || trusted) ? named : standard;
    return { name: chosen?.name, base: (chosen?.url ?? ctx.config.publicUrl ?? `${req.protocol}://${req.host}`).replace(/\/+$/, ''), chosenOther: !!named && !open && chosen === named };
  }
  /** Darf diese Anfrage eine andere als die Standard-Website wählen? Mit Token für Auslieferung/Vorschau oder angemeldet. */
  const mayChooseFrontend = (req: FastifyRequest, scope: string | null) => scope === 'delivery' || scope === 'preview' || !!req.auth;

  app.get('/api/delivery/navigation', async (req, reply) => ctx.delivery.navigation(access(req, reply)));
  app.get('/api/delivery/routes', async (req, reply) => ctx.delivery.routes(access(req, reply)));

  // TypeScript-Typen für alles, was diese API liefert – erzeugt aus den Inhaltstypen
  app.get('/api/delivery/types.ts', async (req, reply) => {
    access(req, reply);
    return reply.type('text/plain; charset=utf-8').send(generateTypes(ctx.contentTypes.list()));
  });

  // Volltextsuche über alles Ausgelieferte: ?q=begriff (&lang=, &limit=)
  app.get('/api/delivery/search', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const opts = access(req, reply);
    const q = z.object({ q: z.string().trim().max(100).default(''), limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(req.query ?? {});
    const results = ctx.delivery.search(q.q, opts, q.limit);
    return { query: q.q, total: results.length, results };
  });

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
        // Externe Ziele stehen ausschließlich im JSON/X-Elysium-Redirect: Ein Frontend, das Weiterleitungen automatisch
        // folgt, würde sonst die Antwort eines fremden Servers als Seite rendern (und serverseitig beliebige Adressen abrufen).
        // Header vertragen nur ASCII – alles andere wird kodiert (im JSON steht das Ziel unverändert)
        const headerSafe = to.replace(/[^\x21-\x7e]/g, (c) => encodeURIComponent(c));
        reply.code(redirect.statusCode).header('X-Elysium-Redirect', headerSafe);
        // Die Umgebung (?env=) bleibt dran: Wer der Weiterleitung folgt, bekommt die Seite für dieselbe Website
        if (to.startsWith('/')) {
          const env = opts.env ? `${headerSafe.includes('?') ? '&' : '?'}env=${encodeURIComponent(opts.env)}` : '';
          reply.header('Location', `/page${headerSafe === '/' ? '' : headerSafe}${env}`);
        }
        return { redirect: { from: redirect.fromPath, to, status: redirect.statusCode } };
      }
    }
    reply.code(404);
    return { error: 'NOT_FOUND', message: 'Seite nicht gefunden.', path: normalizePath(raw) };
  };
  app.get('/page', byPath);
  app.get('/page/*', byPath);

  // Sitemap & robots.txt – das Frontend kann sie 1:1 durchreichen (?frontend=Staging für andere Umgebungen – außer
  // der Standard-Website und Websites auf dem eigenen Rechner nur mit Token oder angemeldet, siehe frontend())
  const sitemap = async (req: FastifyRequest, reply: FastifyReply) => {
    const { scope } = access(req, reply);
    const q = (req.query ?? {}) as Record<string, unknown>;
    reply.type('application/xml; charset=utf-8');
    // Die Sitemap gilt für genau ein Frontend → nur Seiten, die es in dieser Umgebung gibt
    const target = frontend(req, typeof q.frontend === 'string' ? q.frontend : undefined, mayChooseFrontend(req, scope));
    // Adresse aus dem Host-Header der Anfrage (kein Frontend, keine öffentliche URL): nicht zwischenspeichern.
    // (Mit Token oder Anmeldung setzt access() ohnehin „private, no-store“.)
    if (!target.name && !ctx.config.publicUrl) reply.header('Cache-Control', 'no-store');
    return ctx.delivery.sitemap(target.base, target.name);
  };
  const robots = async (req: FastifyRequest, reply: FastifyReply) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const wanted = typeof q.frontend === 'string' ? q.frontend : undefined;
    // robots.txt ist immer öffentlich: Ein ungültiger Token führt nicht zur Ablehnung, er berechtigt nur zu nichts
    const token = wanted ? checkApiToken(ctx.db, req.headers.authorization) : null;
    const { base, name, chosenOther } = frontend(req, wanted, mayChooseFrontend(req, token?.ok ? token.scope : null));
    // Ohne Frontend und ohne öffentliche URL stammt die Adresse aus dem Host-Header der Anfrage – das darf kein Cache
    // festhalten. Ebenso wenig die Antwort für eine andere Website, die nur mit Token/Anmeldung herauskommt.
    const fromRequest = !name && !ctx.config.publicUrl;
    if (wanted) reply.header('Vary', 'Authorization, Cookie');
    reply.type('text/plain; charset=utf-8').header('Cache-Control', chosenOther ? 'private, no-store' : fromRequest ? 'no-store' : 'public, max-age=3600');
    return ctx.settings.site().robotsTxt.replaceAll('{sitemap}', `${base}/sitemap.xml`);
  };
  app.get('/sitemap.xml', sitemap);
  app.get('/api/delivery/sitemap.xml', sitemap);
  app.get('/robots.txt', robots);
  app.get('/api/delivery/robots.txt', robots);

  // Die Domain selbst führt ins Backend
  app.get('/', async (_req, reply) => reply.redirect('/admin/'));
}
