import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import type { PageRecord } from '../core/types';
import { now } from '../db/connection';
import { authOf, guard } from '../auth/guard';
import { widgetViewSchema } from './modules';
import { visitScope } from './visits';

/** Übersicht aus Widgets, Notiz und Aktivitätsprotokoll */
export async function dashboardRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  //   GET /api/admin/dashboard         → was der Benutzer gewählt hat (mit Daten) und was es sonst noch gibt
  //   PUT /api/admin/dashboard/layout  → Auswahl und Reihenfolge speichern (je Benutzer)

  /**
   * Größen der Widgets – wie bei Widgets auf dem Handy feste Formate in einem Raster, damit alles lückenlos sitzt:
   * s = klein (2 von 6 Spalten, eine Reihe), m = mittel (4 Spalten, eine Reihe), l = groß (4 Spalten, zwei Reihen).
   * Jede Größe zeigt anders viel: klein nur das Wichtigste, groß die ausführliche Fassung. Welche Größen es gibt,
   * legt jedes Widget selbst fest (`sizes`).
   */
  const SIZES = ['s', 'm', 'l'] as const;
  type Size = (typeof SIZES)[number];
  interface WidgetDef {
    key: string;
    title: string;
    description: string;
    /** Größe, mit der das Widget hinzugefügt wird */
    size: Size;
    /** Größen, die das Widget sinnvoll darstellen kann */
    sizes: readonly Size[];
    /** Name der Extension, die das Widget mitbringt */
    source?: string;
    allowed: (auth: ReturnType<typeof authOf>) => boolean;
    data: (req: FastifyRequest) => unknown | Promise<unknown>;
  }
  /** Platz im Raster: x = Spalte (0–5), y = Reihe. Fehlt er (ältere Auswahl), sucht die Übersicht den nächsten freien. */
  const DEFAULT_LAYOUT: { key: string; size: Size; x: number; y: number }[] = [
    { key: 'stats', size: 'm', x: 0, y: 0 },
    { key: 'shortcuts', size: 's', x: 4, y: 0 },
    { key: 'recent', size: 'l', x: 0, y: 1 },
    { key: 'changes', size: 's', x: 4, y: 1 },
    { key: 'activity', size: 's', x: 4, y: 2 },
  ];

  /** Seiten aus dem Bereich des Benutzers (wie im Seitenbaum), ohne Ordner */
  const visiblePages = (req: FastifyRequest) => {
    const mounts = authOf(req).user.pageMounts;
    return ctx.pages.all().filter((p) => p.kind !== 'folder' && ctx.pages.isWithin(p.id, mounts));
  };
  const pageList = (req: FastifyRequest, keep: (p: PageRecord) => boolean, limit: number) => {
    const paths = ctx.pages.paths();
    const editors = new Map((db.prepare('SELECT p.id, u.name FROM pages p JOIN users u ON u.id = p.updated_by').all() as { id: number; name: string }[]).map((r) => [r.id, r.name]));
    const rows = visiblePages(req)
      .filter(keep)
      .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
    return {
      total: rows.length,
      pages: rows.slice(0, limit).map((p) => ({
        id: p.id,
        title: p.title,
        status: p.status,
        kind: p.kind,
        isHome: p.isHome,
        contentChanged: p.contentChanged,
        updatedAt: p.updatedAt,
        editor: editors.get(p.id) ?? null,
        path: paths.get(p.id) ?? '/',
      })),
    };
  };
  const count = (sql: string) => (db.prepare(sql).get() as { c: number }).c;
  const noteKey = (req: FastifyRequest) => `dashboard.note.${authOf(req).user.id}`;

  const builtinWidgets: WidgetDef[] = [
    {
      key: 'stats',
      title: 'Kennzahlen',
      description: 'Seiten, Entwürfe, Elemente und Dateien auf einen Blick.',
      size: 'm',
      sizes: ['s', 'm'],
      allowed: (auth) => auth.can('pages.view'),
      data: (req) => {
        // Wer auf Seitenbereiche beschränkt ist, sieht auch nur deren Zahlen
        const pages = visiblePages(req);
        const ids = new Set(pages.map((p) => p.id));
        const elements = (db.prepare('SELECT page_id FROM content_elements').all() as { page_id: number }[]).filter((e) => ids.has(e.page_id)).length;
        return {
          pages: pages.length,
          published: pages.filter((p) => p.status === 'published').length,
          drafts: pages.filter((p) => p.status === 'draft').length,
          elements,
          media: authOf(req).can('media.view') ? count('SELECT COUNT(*) AS c FROM media') : null,
        };
      },
    },
    {
      key: 'shortcuts',
      title: 'Schnellzugriff',
      description: 'Die häufigsten Handgriffe als Knöpfe: neue Seite, Dateien hochladen, visuell bearbeiten …',
      size: 's',
      sizes: ['s', 'm'],
      allowed: () => true,
      data: () => null,
    },
    {
      key: 'recent',
      title: 'Zuletzt bearbeitet',
      description: 'Die Seiten, an denen zuletzt gearbeitet wurde.',
      size: 'l',
      sizes: ['s', 'm', 'l'],
      allowed: (auth) => auth.can('pages.view'),
      data: (req) => pageList(req, () => true, 12),
    },
    {
      key: 'changes',
      title: 'Noch nicht veröffentlicht',
      description: 'Entwürfe und Seiten mit Änderungen, die noch nicht live sind.',
      size: 'm',
      sizes: ['s', 'm', 'l'],
      allowed: (auth) => auth.can('pages.view'),
      data: (req) => pageList(req, (p) => p.status === 'draft' || p.contentChanged, 12),
    },
    {
      key: 'scheduled',
      title: 'Geplant',
      description: 'Seiten, die zu einem festen Zeitpunkt online oder offline gehen.',
      size: 's',
      sizes: ['s', 'm', 'l'],
      allowed: (auth) => auth.can('pages.view'),
      data: (req) => {
        const nowIso = now();
        const paths = ctx.pages.paths();
        return visiblePages(req)
          .flatMap((p) => [
            ...(p.publishAt && p.publishAt > nowIso ? [{ id: p.id, title: p.title, path: paths.get(p.id) ?? '/', at: p.publishAt, what: 'online' as const }] : []),
            ...(p.unpublishAt && p.unpublishAt > nowIso ? [{ id: p.id, title: p.title, path: paths.get(p.id) ?? '/', at: p.unpublishAt, what: 'offline' as const }] : []),
          ])
          .sort((x, y) => x.at.localeCompare(y.at))
          .slice(0, 12);
      },
    },
    {
      key: 'seo',
      title: 'Ohne SEO-Angaben',
      description: 'Veröffentlichte Seiten, denen SEO-Titel oder -Beschreibung fehlen.',
      size: 's',
      sizes: ['s', 'm', 'l'],
      allowed: (auth) => auth.can('pages.view'),
      data: (req) => {
        const paths = ctx.pages.paths();
        const rows = visiblePages(req)
          .filter((p) => p.kind === 'page' && p.status === 'published' && (!p.meta.seoTitle?.trim() || !p.meta.seoDescription?.trim()))
          .map((p) => {
            // `lacks` zum Übersetzen in der Oberfläche; `missing` bleibt für bestehende Abnehmer
            const lacks = [...(!p.meta.seoTitle?.trim() ? ['title' as const] : []), ...(!p.meta.seoDescription?.trim() ? ['description' as const] : [])];
            return { id: p.id, title: p.title, path: paths.get(p.id) ?? '/', lacks, missing: lacks.map((l) => (l === 'title' ? 'Titel' : 'Beschreibung')).join(' und ') };
          });
        return { total: rows.length, pages: rows.slice(0, 12) };
      },
    },
    {
      key: 'activity',
      title: 'Aktivität',
      description: 'Was zuletzt im Backend passiert ist.',
      size: 'm',
      sizes: ['s', 'm', 'l'],
      allowed: (auth) => auth.can('audit.view'),
      data: () => recentAudit(10, 0),
    },
    {
      key: 'media',
      title: 'Neueste Dateien',
      description: 'Die zuletzt hochgeladenen Bilder und Dokumente.',
      size: 'm',
      sizes: ['s', 'm', 'l'],
      allowed: (auth) => auth.can('media.view'),
      data: () => ctx.media.list({ limit: 12, offset: 0 }).items.map((m) => ({ id: m.id, url: m.url, name: m.originalName, mime: m.mime, alt: m.alt })),
    },
    {
      key: 'visits',
      title: 'Besucher',
      description: 'Wie viele Besucher die Website in den letzten 30 Tagen hatte – mittel und groß mit dem Verlauf je Tag.',
      size: 'm',
      sizes: ['s', 'm', 'l'],
      allowed: (auth) => auth.can('stats.view'),
      data: () => {
        const s = ctx.visits.summary('30d');
        return { hasData: s.hasData, totals: s.totals, previous: s.previous, series: s.series };
      },
    },
    {
      key: 'visitPages',
      title: 'Meistbesuchte Seiten',
      description: 'Welche Seiten in den letzten 30 Tagen am häufigsten aufgerufen wurden.',
      size: 's',
      sizes: ['s', 'm'],
      allowed: (auth) => auth.can('stats.view'),
      data: (req) => {
        // In den Editor führt nur, was im eigenen Bereich liegt – die Zahlen der öffentlichen Website sieht jeder
        const s = ctx.visits.summary('30d', new Date(), visitScope(ctx, authOf(req).user.pageMounts));
        return { hasData: s.hasData, pages: s.pages.slice(0, 6) };
      },
    },
    {
      key: 'alt',
      title: 'Bilder ohne Alt-Text',
      description: 'Wie viele Bilder noch keine Beschreibung für Screenreader und Suchmaschinen haben.',
      size: 's',
      sizes: ['s'],
      allowed: (auth) => auth.can('media.view'),
      data: () => ({
        missing: count("SELECT COUNT(*) AS c FROM media WHERE mime LIKE 'image/%' AND trim(alt) = ''"),
        images: count("SELECT COUNT(*) AS c FROM media WHERE mime LIKE 'image/%'"),
      }),
    },
    {
      key: 'records',
      title: 'Sammlungen',
      description: 'Deine Datensatz-Sammlungen (News, Produkte …) mit der Zahl ihrer Einträge.',
      size: 's',
      sizes: ['s', 'm'],
      allowed: (auth) => auth.can('pages.view'),
      data: () => {
        const counts = ctx.records.counts();
        return ctx.contentTypes
          .list()
          .filter((t) => t.kind === 'record' && t.menu !== false)
          .map((t) => ({ key: t.key, name: t.name, count: counts.get(t.key) ?? 0 }));
      },
    },
    {
      key: 'trash',
      title: 'Papierkorb',
      description: 'Was zuletzt gelöscht wurde und sich noch wiederherstellen lässt.',
      size: 's',
      sizes: ['s', 'm'],
      allowed: (auth) => auth.can('pages.view'),
      data: (req) => {
        const mounts = authOf(req).user.pageMounts;
        const entries = ctx.trash.list().filter((e) => e.kind === 'record' || mounts === null || (e.parentId !== null && ctx.pages.exists(e.parentId) && ctx.pages.isWithin(e.parentId, mounts)));
        return { total: entries.length, entries: entries.slice(0, 4).map((e) => ({ id: e.id, title: e.title, kind: e.kind, deletedAt: e.deletedAt })) };
      },
    },
    {
      key: 'backups',
      title: 'Sicherung',
      description: 'Wann zuletzt gesichert wurde und ob die tägliche Sicherung läuft.',
      size: 's',
      sizes: ['s'],
      allowed: (auth) => auth.can('settings.manage'),
      data: () => {
        const list = ctx.backups.list();
        const last = list[0];
        return { auto: ctx.backups.settings().auto, count: list.length, last: last ? { createdAt: last.createdAt, kind: last.kind, bytes: last.dbBytes + last.fileBytes, pages: last.pages } : null };
      },
    },
    {
      key: 'webhooks',
      title: 'Webhooks',
      description: 'Ob die letzten Benachrichtigungen an deine Webhooks angekommen sind.',
      size: 's',
      sizes: ['s', 'm'],
      allowed: (auth) => auth.can('settings.manage'),
      data: () => ctx.webhooks.list().map((h) => ({ id: h.id, name: h.name, active: h.active, last: h.last ? { ok: h.last.ok, at: h.last.at, error: h.last.error } : null })),
    },
    {
      key: 'team',
      title: 'Team',
      description: 'Wer zuletzt im Backend war.',
      size: 's',
      sizes: ['s', 'm'],
      allowed: (auth) => auth.can('users.manage'),
      data: () =>
        (
          db
            .prepare('SELECT u.id, u.name, MAX(s.last_seen_at) AS seen FROM users u LEFT JOIN sessions s ON s.user_id = u.id WHERE u.is_active = 1 GROUP BY u.id ORDER BY seen DESC NULLS LAST, u.name LIMIT 6')
            .all() as { id: number; name: string; seen: string | null }[]
        ).map((u) => ({ id: u.id, name: u.name, seenAt: u.seen })),
    },
    {
      key: 'note',
      title: 'Notiz',
      description: 'Ein Zettel nur für dich – für To-dos oder Dinge, die du nicht vergessen willst.',
      size: 's',
      sizes: ['s', 'm', 'l'],
      allowed: () => true,
      data: (req) => ({ text: ctx.settings.get<string>(noteKey(req), '') }),
    },
    {
      key: 'delivery',
      title: 'Inhalte abrufen',
      description: 'Die Adresse der Delivery-API zum Kopieren – für die Entwicklung des Frontends.',
      size: 'm',
      sizes: ['m'],
      allowed: () => true,
      data: () => null,
    },
  ];

  const moduleUser = (req: FastifyRequest) => {
    const auth = authOf(req);
    const mounts = auth.user.pageMounts;
    return {
      user: {
        id: auth.user.id,
        name: auth.user.name,
        email: auth.user.email,
        can: (p: string) => auth.can(p),
        pageAllowed: (pageId: number | null) => (pageId === null ? mounts === null : ctx.pages.exists(pageId) && ctx.pages.isWithin(pageId, mounts)),
      },
    };
  };

  /** Alle Widgets, die dieser Benutzer verwenden darf – eingebaute und die eingeschalteter Extensions */
  const widgetsFor = (req: FastifyRequest): WidgetDef[] => {
    const auth = authOf(req);
    const fromExtensions: WidgetDef[] = ctx.extensions.dashboardWidgets().map(({ extension, extensionTitle, widget }) => ({
      key: `ext:${extension}:${widget.key}`,
      title: widget.title.slice(0, 80),
      description: (widget.description ?? '').slice(0, 200),
      size: widget.size === 'full' ? 'l' : 'm',
      sizes: ['m', 'l'],
      source: extensionTitle,
      allowed: (a) => !widget.permission || a.can(widget.permission),
      data: async () => {
        try {
          return widgetViewSchema.parse(await widget.view(moduleUser(req)));
        } catch (err) {
          req.log.error({ err, extension, widget: widget.key }, 'Dashboard-Widget der Extension fehlgeschlagen');
          return { blocks: [{ type: 'text', text: 'Dieses Widget lässt sich gerade nicht anzeigen. Details stehen im Server-Protokoll.', tone: 'warning' }] };
        }
      },
    }));
    return [...builtinWidgets, ...fromExtensions].filter((w) => w.allowed(auth));
  };
  const layoutKey = (req: FastifyRequest) => `dashboard.layout.${authOf(req).user.id}`;
  /** Die gewünschte Größe – sofern das Widget sie kennt, sonst seine Standardgröße */
  const sizeOf = (def: WidgetDef, size: unknown): Size => (def.sizes.includes(size as Size) ? (size as Size) : def.size);

  app.get('/api/admin/dashboard', { preHandler: guard() }, async (req) => {
    const available = widgetsFor(req);
    const stored = ctx.settings.get<unknown>(layoutKey(req), null);
    // Ohne eigene Auswahl: die Standard-Zusammenstellung. Was es nicht mehr gibt (Extension aus, Recht weg), fällt still heraus.
    const wanted: { key: string; size?: unknown; x?: unknown; y?: unknown }[] = Array.isArray(stored)
      ? stored.map((item) => (typeof item === 'string' ? { key: item } : (item as { key: string; size?: unknown }))).filter((item) => item && typeof item.key === 'string')
      : DEFAULT_LAYOUT;
    const cell = (v: unknown, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null);
    const layout = wanted.flatMap((item) => {
      const def = available.find((w) => w.key === item.key);
      return def ? [{ key: def.key, size: sizeOf(def, item.size), x: cell(item.x, 5), y: cell(item.y, 500) }] : [];
    });
    const data: Record<string, unknown> = {};
    for (const item of layout) data[item.key] = await available.find((w) => w.key === item.key)!.data(req);
    return {
      layout,
      custom: Array.isArray(stored),
      available: available.map((w) => ({ key: w.key, title: w.title, description: w.description, size: w.size, sizes: w.sizes, source: w.source ?? null })),
      data,
    };
  });

  // Hinweise zum Betrieb für die Übersicht – nur für die, die sich um die Installation kümmern.
  // `proxy`: Ein Proxy sitzt davor, dem nicht vertraut wird (ELYSIUM_TRUST_PROXY fehlt, siehe ProxyCheck).
  app.get('/api/admin/notices', { preHandler: guard('settings.manage') }, async () => ({ proxy: ctx.proxyCheck.hint }));

  app.put('/api/admin/dashboard/layout', { preHandler: guard() }, async (req) => {
    const input = z
      .object({ widgets: z.array(z.object({ key: z.string().max(120), size: z.enum(SIZES), x: z.number().int().min(0).max(5), y: z.number().int().min(0).max(500) })).max(40).nullable() })
      .parse(req.body);
    if (input.widgets === null) {
      // Zurück zur Standard-Zusammenstellung
      db.prepare('DELETE FROM settings WHERE key = ?').run(layoutKey(req));
      return { ok: true };
    }
    const defs = new Map(widgetsFor(req).map((w) => [w.key, w]));
    const seen = new Set<string>();
    ctx.settings.set(
      layoutKey(req),
      input.widgets.filter((w) => defs.has(w.key) && !seen.has(w.key) && !!seen.add(w.key)).map((w) => ({ key: w.key, size: sizeOf(defs.get(w.key)!, w.size), x: w.x, y: w.y })),
    );
    return { ok: true };
  });

  // Widget „Notiz“: ein Zettel je Benutzer
  app.put('/api/admin/dashboard/note', { preHandler: guard() }, async (req) => {
    const { text } = z.object({ text: z.string().max(5000) }).parse(req.body);
    ctx.settings.set(noteKey(req), text);
    return { ok: true };
  });

  const recentAudit = (limit: number, offset: number) =>
    (
      db
        .prepare(
          `SELECT a.id, a.action, a.entity, a.entity_id, a.summary, a.ip, a.created_at, u.name AS user
           FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ? OFFSET ?`,
        )
        .all(limit, offset) as { id: number; action: string; entity: string; entity_id: string; summary: string; ip: string; created_at: string; user: string | null }[]
    ).map((a) => ({ id: a.id, action: a.action, entity: a.entity, entityId: a.entity_id, summary: a.summary, ip: a.ip, createdAt: a.created_at, user: a.user }));

  app.get('/api/admin/audit', { preHandler: guard('audit.view') }, async (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }).parse(req.query);
    return recentAudit(q.limit, q.offset);
  });
}
