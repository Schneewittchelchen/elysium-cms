import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import type { PageRecord } from '../core/types';
import { now } from '../db/connection';
import { authOf, guard } from '../auth/guard';
import { HttpError, badRequest, conflict, forbidden, invalidFields, notFound } from '../lib/errors';
import { ALL } from '../auth/permissions';
import { assertValidFieldDefs, fieldListSchema, normalizeData, type FieldDef } from '../content/fields';
import { EXTENSION_EVENTS, generateExtension, validateDraft, type ExtensionDraft } from '../extensions/template';
import { randomToken, sha256 } from '../lib/crypto';
import { siteSettingsSchema } from '../core/settings';
import { MAX_UPLOAD_BYTES, cleanMediaName } from '../content/media';
import { mediaUsage } from '../content/usage';
import { adminSearch } from '../content/search';
import { WEBHOOK_EVENTS } from '../core/webhooks';
import { widgetViewSchema } from './modules';
import { assertExportSize, exportContent, importContent } from '../content/transfer';
import { parseId } from './helpers';
import { visitScope } from './visits';
import { currentPasswordCheck } from './auth';
import { APP_VERSION } from '../lib/version';

export const SECRET_PLACEHOLDER = '••••••••';

export async function systemRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const assertCurrentPassword = currentPasswordCheck(ctx);

  /**
   * Eigenes Logo/Favicon als fertige Bild-Adressen (Uploads sind ohnehin öffentlich). Gibt es die Datei nicht
   * mehr, gilt wieder der Elysium-CMS-Standard. Das Favicon wird immer als PNG ausgeliefert, das Logo verkleinert.
   */
  const branding = () => {
    const site = ctx.settings.site();
    const image = (id: number | null) => {
      const m = id ? ctx.media.get(id) : null;
      return m && m.mime.startsWith('image/') ? m : null;
    };
    const logo = image(site.logo);
    const favicon = image(site.favicon);
    return {
      logoUrl: logo ? `${logo.url}?h=160&fit=inside` : null,
      faviconUrl: favicon ? `${favicon.url}?w=180&h=180&fit=inside&format=png` : null,
    };
  };

  // Öffentlich: nur das Nötigste für Login-Seite & Wizard.
  app.get('/api/meta', async () => ({
    installed: ctx.settings.isInstalled(),
    siteName: ctx.settings.isInstalled() ? ctx.settings.site().name : null,
    brandColor: ctx.settings.site().brandColor,
    ...branding(),
    version: APP_VERSION,
    // Mail-Versand eingerichtet und eingeschaltet: Davon hängt ab, ob die Anmeldeseite „Passwort vergessen?“ zeigt
    mail: ctx.mail.available(),
  }));

  // Für alle Angemeldeten: Basisinfos zur Website (z. B. Frontend-Links im Editor)
  app.get('/api/admin/site', { preHandler: guard() }, async () => {
    const site = ctx.settings.site();
    return { name: site.name, frontends: site.frontends, brandColor: site.brandColor, languages: site.languages, ...branding() };
  });

  // ---------------------------------------------------------------- Dashboard

  // ---------------------------------------------------------------- Übersicht aus Widgets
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

  // ---------------------------------------------------------------- Einstellungen

  app.get('/api/admin/settings', { preHandler: guard('settings.manage') }, async () => ctx.settings.site());

  app.put('/api/admin/settings', { preHandler: guard('settings.manage') }, async (req) => {
    const input = siteSettingsSchema.parse(req.body);
    input.corsOrigins = [...new Set(input.corsOrigins.map((o) => new URL(o).origin))];
    // Logo & Favicon müssen vorhandene Bilder sein (PDF/Video ergeben kein Logo)
    const fields: Record<string, string> = {};
    for (const key of ['logo', 'favicon'] as const) {
      const id = input[key];
      if (id == null) continue;
      const media = ctx.media.get(id);
      if (!media) fields[key] = 'Diese Datei gibt es nicht mehr.';
      else if (!media.mime.startsWith('image/')) fields[key] = 'Bitte ein Bild wählen (PNG, JPG, WebP, GIF oder AVIF).';
    }
    if (Object.keys(fields).length) throw invalidFields(fields);
    ctx.settings.setSite(input);
    ctx.audit(req, 'settings.update', 'settings', 'site', 'Website-Einstellungen geändert');
    return ctx.settings.site();
  });

  // ---------------------------------------------------------------- API-Tokens

  /**
   * Wessen Tokens jemand sieht und widerrufen darf: Administratoren (alle Rechte) alle, sonst nur die eigenen. Fremde
   * Tokens – etwa der Agent-Token eines Administrators oder der Delivery-Token der Website – bleiben so unangetastet.
   */
  const tokenScope = (req: FastifyRequest) => {
    const auth = authOf(req);
    return auth.can(ALL) ? { sql: '1 = 1', params: [] as number[] } : { sql: 't.created_by = ?', params: [auth.user.id] };
  };

  app.get('/api/admin/tokens', { preHandler: guard('tokens.manage') }, async (req) => {
    const own = tokenScope(req);
    return (
      db
        .prepare(
          `SELECT t.id, t.name, t.token_prefix, t.scope, t.last_used_at, t.expires_at, t.created_at, u.name AS creator
           FROM api_tokens t LEFT JOIN users u ON u.id = t.created_by WHERE ${own.sql} ORDER BY t.created_at DESC`,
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
    const res = db.prepare(`DELETE FROM api_tokens AS t WHERE t.id = ? AND ${own.sql}`).run(id, ...own.params);
    if (res.changes === 0) throw notFound('Token nicht gefunden.');
    ctx.audit(req, 'token.delete', 'token', id, `API-Token #${id} widerrufen`);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Extensions

  // Geheime Felder (z. B. Webhook-Secret) verlassen den Server nie im Klartext. Einstellungen sieht – wie beim
  // Speichern – nur, wer auch die eigenen Rechte der Extension hat (z. B. wohin Einsendungen gemeldet werden).
  app.get('/api/admin/extensions', { preHandler: guard('extensions.manage') }, async (req) =>
    ctx.extensions.list().map((e) => {
      const settingsAllowed = e.permissions.every((p) => authOf(req).can(p));
      const settings = settingsAllowed ? { ...ctx.extensions.getSettings(e.name) } : {};
      if (settingsAllowed) for (const f of e.settingsFields) if (f.secret) settings[f.key] = settings[f.key] ? SECRET_PLACEHOLDER : '';
      return { ...e, settings, settingsAllowed };
    }),
  );

  // ---- Grundgerüst einer eigenen Extension anlegen („Eigene erstellen“)
  //
  // Extensions laufen mit vollen Rechten auf dem Server. Deshalb nimmt dieser Endpunkt KEINEN Code entgegen,
  // sondern nur die Angaben aus dem Baukasten: Sie werden streng geprüft, und der Server erzeugt die Datei selbst
  // aus der festen Vorlage (Benutzertexte landen dort nur als maskierte Zeichenketten). Vorhandenes wird nie
  // überschrieben, geschrieben wird ausschließlich extensions/<name>/index.ts.
  const scaffoldState = () =>
    ctx.config.allowScaffold
      ? { allowed: true as const }
      : { allowed: false as const, reason: 'In Produktion ausgeschaltet (ELYSIUM_ALLOW_SCAFFOLD=true schaltet es ein). Lade die Datei herunter und nimm sie ins Deployment auf.' };

  app.get('/api/admin/extensions/scaffold', { preHandler: guard('extensions.manage') }, async (req) => ({
    ...scaffoldState(),
    admin: authOf(req).can(ALL),
  }));

  const sectionFields = (enabled: boolean, fields: unknown) => {
    if (!enabled) return [];
    const parsed = fieldListSchema.parse(fields) as FieldDef[];
    assertValidFieldDefs(parsed);
    return parsed;
  };
  const scaffoldInput = z.object({
    name: z.string().max(60),
    title: z.string().trim().max(80),
    description: z.string().trim().max(200).default(''),
    author: z.string().trim().max(80).default(''),
    version: z.string().max(20),
    events: z.array(z.enum(EXTENSION_EVENTS.map((e) => e.key) as [ExtensionDraft['events'][number], ...ExtensionDraft['events']])).max(20).default([]),
    transform: z.object({ enabled: z.boolean(), key: z.string().max(60) }),
    contentType: z.object({ enabled: z.boolean(), key: z.string().max(60), name: z.string().trim().max(80), group: z.string().trim().max(40), fields: z.unknown() }),
    settings: z.object({ enabled: z.boolean(), fields: z.unknown() }),
    route: z.object({ enabled: z.boolean(), path: z.string().max(80), protected: z.boolean(), permissionLabel: z.string().trim().max(80) }),
    records: z.object({ enabled: z.boolean(), key: z.string().max(60), name: z.string().trim().max(80), fields: z.unknown() }).default({ enabled: false, key: '', name: '', fields: [] }),
    module: z.object({ enabled: z.boolean(), key: z.string().max(60), label: z.string().trim().max(80) }).default({ enabled: false, key: 'uebersicht', label: '' }),
    guard: z.object({ enabled: z.boolean() }).default({ enabled: false }),
    task: z.object({ enabled: z.boolean(), everyMinutes: z.number().int() }).default({ enabled: false, everyMinutes: 60 }),
  });

  app.post('/api/admin/extensions/scaffold', { preHandler: guard('extensions.manage') }, async (req) => {
    if (!authOf(req).can(ALL)) throw forbidden('Code-Dateien auf dem Server anlegen dürfen nur Administratoren.');
    const state = scaffoldState();
    if (!state.allowed) throw forbidden(state.reason);

    const input = scaffoldInput.parse(req.body);
    const draft: ExtensionDraft = {
      ...input,
      contentType: { ...input.contentType, fields: sectionFields(input.contentType.enabled, input.contentType.fields) },
      settings: { ...input.settings, fields: sectionFields(input.settings.enabled, input.settings.fields) },
      records: { ...input.records, fields: sectionFields(input.records.enabled, input.records.fields) },
    };
    const problems = validateDraft(draft);
    // Schlüssel eigener Typen dürfen nicht mit vorhandenen Inhaltstypen kollidieren (sonst bliebe der neue unsichtbar)
    for (const part of [draft.records, draft.contentType]) {
      if (part.enabled && ctx.contentTypes.get(part.key)) problems.name ??= `Es gibt schon einen Inhaltstyp „${part.key}“ – bitte einen anderen Namen wählen.`;
    }
    if (Object.keys(problems).length) throw invalidFields(problems);

    const root = path.resolve(ctx.config.extensionsDir);
    const dir = path.join(root, draft.name);
    // Der Name ist per Muster geprüft – trotzdem sicherstellen, dass der Ordner direkt im Extension-Ordner liegt
    if (path.dirname(dir) !== root || path.basename(dir) !== draft.name) throw badRequest('Ungültiger Name.');
    const taken = conflict(`Unter extensions/${draft.name} liegt bereits etwas – wähle einen anderen Namen.`);
    if (ctx.extensions.has(draft.name) || fs.existsSync(dir)) throw taken;
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.mkdirSync(dir); // ohne „recursive“: schlägt fehl, falls es den Ordner inzwischen gibt
      fs.writeFileSync(path.join(dir, 'index.ts'), generateExtension(draft), { flag: 'wx', mode: 0o644 });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') throw taken;
      req.log.error({ err }, 'Extension-Grundgerüst konnte nicht angelegt werden');
      throw new HttpError(500, 'NOT_WRITABLE', 'Der Extension-Ordner ist nicht beschreibbar. Lade die Datei herunter und lege sie von Hand ab.');
    }
    // Gleich als eingeschaltet vormerken: Sobald der Server die Datei beim nächsten Start findet, ist sie aktiv –
    // ohne weiteren Handgriff. (Ausschalten geht jederzeit unter „Installiert“.)
    db.prepare("INSERT INTO extensions (name, enabled, settings, updated_at) VALUES (?, 1, '{}', ?) ON CONFLICT(name) DO UPDATE SET enabled = 1, updated_at = excluded.updated_at").run(draft.name, now());
    ctx.audit(req, 'extension.scaffold', 'extension', draft.name, `Extension „${draft.name}“ angelegt und eingeschaltet`);
    return { path: `extensions/${draft.name}/index.ts`, restart: true, enabled: true };
  });

  // ---- Deinstallieren
  //
  // Die Extension wird sofort außer Betrieb genommen und ihr Ordner in den Papierkorb verschoben
  // (extensions/.papierkorb/…) – nicht endgültig gelöscht, damit sich ein Versehen zurückholen lässt.
  // Wie beim Anlegen: nur Administratoren, nur wenn Dateiänderungen erlaubt sind, nie außerhalb des Extension-Ordners.
  app.delete('/api/admin/extensions/:name', { preHandler: guard('extensions.manage') }, async (req) => {
    if (!authOf(req).can(ALL)) throw forbidden('Extensions deinstallieren dürfen nur Administratoren.');
    const state = scaffoldState();
    if (!state.allowed) throw forbidden('In Produktion ausgeschaltet (ELYSIUM_ALLOW_SCAFFOLD=true schaltet es ein). Entferne den Ordner über das Deployment.');
    const { name } = z.object({ name: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/) }).parse(req.params);
    const ext = ctx.extensions.list().find((e) => e.name === name);
    if (!ext) throw notFound('Extension nicht gefunden.');

    const root = fs.realpathSync(path.resolve(ctx.config.extensionsDir));
    const dir = ctx.extensions.dirOf(name);
    // Nur ein echter Ordner direkt im Extension-Ordner wird angefasst – keine Verknüpfungen, nichts außerhalb
    if (!dir || path.basename(dir) !== name || fs.realpathSync(path.dirname(dir)) !== root) {
      throw badRequest('Diese Extension liegt nicht im Extension-Ordner und lässt sich hier nicht deinstallieren.');
    }
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) throw badRequest('Der Ordner der Extension ist kein gewöhnlicher Ordner und wird nicht angefasst.');

    const trash = path.join(root, '.papierkorb');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const target = path.join(trash, `${name}-${stamp}`);
    const usage = ctx.extensions.usage(name);
    try {
      fs.mkdirSync(trash, { recursive: true });
      fs.renameSync(dir, target);
    } catch (err) {
      req.log.error({ err }, 'Extension konnte nicht in den Papierkorb verschoben werden');
      throw new HttpError(500, 'NOT_WRITABLE', 'Der Extension-Ordner ist nicht beschreibbar. Entferne den Ordner von Hand.');
    }
    ctx.extensions.forget(name);
    ctx.audit(req, 'extension.uninstall', 'extension', name, `Extension „${ext.title}“ deinstalliert (Ordner im Papierkorb)`);
    return { ok: true, trash: `extensions/.papierkorb/${name}-${stamp}`, usage };
  });

  app.post('/api/admin/extensions/:name/:action', { preHandler: guard('extensions.manage') }, async (req) => {
    const { name, action } = z.object({ name: z.string().max(60), action: z.enum(['enable', 'disable']) }).parse(req.params);
    const ext = ctx.extensions.list().find((e) => e.name === name);
    if (!ext) throw notFound('Extension nicht gefunden.');
    if (ext.error && action === 'enable') throw badRequest(`Die Extension hat einen Fehler: ${ext.error}`);
    ctx.extensions.setEnabled(name, action === 'enable');
    ctx.audit(req, `extension.${action}`, 'extension', name, `Extension „${name}“ ${action === 'enable' ? 'aktiviert' : 'deaktiviert'}`);
    return { ok: true };
  });

  app.put('/api/admin/extensions/:name/settings', { preHandler: guard('extensions.manage') }, async (req) => {
    const { name } = z.object({ name: z.string().max(60) }).parse(req.params);
    const ext = ctx.extensions.list().find((e) => e.name === name);
    if (!ext) throw notFound('Extension nicht gefunden.');
    // Einstellungen steuern, was die Extension mit ihren Daten tut (z. B. wohin Einsendungen gemeldet und wann sie
    // gelöscht werden) – dafür braucht es auch die Rechte, die die Extension selbst vergibt.
    if (ext.permissions.some((p) => !authOf(req).can(p))) throw forbidden('Für die Einstellungen dieser Extension brauchst du auch ihre eigenen Rechte.');
    const body = { ...((req.body as Record<string, unknown>) ?? {}) };
    const current = ctx.extensions.getSettings(name);
    // Unverändertes Platzhalter-Secret = altes Secret behalten – außer, eine Einstellung, zu der es gehört (`secretFor`,
    // z. B. Anbieter oder Adresse), ändert sich: Dann wird es neu verlangt, statt an ein anderes Ziel zu gehen.
    // Verglichen wird, was tatsächlich gespeichert würde – das Formular ersetzt alle Werte, ein weggelassenes Feld wird leer.
    const next = normalizeData(ext.settingsFields, body, ctx.values);
    const same = (a: unknown, b: unknown) => String(a ?? '').trim().replace(/\/+$/, '') === String(b ?? '').trim().replace(/\/+$/, '');
    for (const f of ext.settingsFields) {
      if (!f.secret || body[f.key] !== SECRET_PLACEHOLDER) continue;
      const moved = (f.secretFor ?? []).some((key) => !same(next[key], current[key]));
      body[f.key] = moved ? '' : current[f.key];
    }
    const saved = { ...ctx.extensions.saveSettings(name, body, ctx.values) };
    for (const f of ext.settingsFields) if (f.secret) saved[f.key] = saved[f.key] ? SECRET_PLACEHOLDER : '';
    ctx.audit(req, 'extension.settings', 'extension', name, `Einstellungen von „${name}“ geändert`);
    return saved;
  });

  // ---------------------------------------------------------------- Export / Import

  /**
   * Export und Import betreffen ALLE Inhalte (Seiten, Entwürfe, Datensätze, Inhaltstypen, Weiterleitungen, Dateien).
   * Wer nur einen Seitenbereich bearbeiten darf, käme damit an alles heran bzw. könnte alles ersetzen – deshalb gesperrt.
   */
  const assertWholeSite = (req: FastifyRequest) => {
    if (authOf(req).user.pageMounts !== null) throw forbidden('Export und Import umfassen alle Inhalte – dein Zugriff ist auf einen Seitenbereich beschränkt.');
  };
  const IMPORT_PERMISSIONS = [
    'settings.manage', 'pages.create', 'pages.edit', 'pages.publish', 'pages.delete',
    'records.edit', 'records.publish', 'contentTypes.manage', 'redirects.manage', 'media.manage',
  ];

  app.get('/api/admin/export', { preHandler: guard('settings.manage', 'pages.view') }, async (req, reply) => {
    assertWholeSite(req);
    const { files, check } = z.object({ files: z.enum(['0', '1']).default('0'), check: z.enum(['0', '1']).default('0') }).parse(req.query);
    // Vorab fragen, ob es klappt – das Backend lädt den Export per Seitenwechsel herunter und könnte einen Fehler sonst nicht zeigen
    if (check === '1') {
      if (files === '1') assertExportSize(ctx);
      return { ok: true };
    }
    const bundle = exportContent(ctx, { withFiles: files === '1' });
    ctx.audit(req, 'system.export', 'system', null, `Inhalte exportiert${files === '1' ? ' (mit Dateien)' : ''}`);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    reply.header('Content-Disposition', `attachment; filename="elysium-export-${stamp}.json"`);
    return bundle;
  });

  // Der Import schreibt alles, was er mitbringt – also braucht er auch alle dazugehörigen Rechte.
  // Kein erhöhtes bodyLimit: Die Datei kommt als Multipart-Upload (eigene Grenze unten), nie als JSON-Body.
  app.post('/api/admin/import', { preHandler: guard(...IMPORT_PERMISSIONS) }, async (req) => {
    assertWholeSite(req);
    if (!req.isMultipart()) throw badRequest('Bitte die Exportdatei als Datei-Upload senden.');
    const file = await req.file({ limits: { fileSize: 512 * 1024 * 1024, files: 1 } });
    if (!file) throw badRequest('Keine Datei übermittelt.');
    const fields = Object.fromEntries(
      Object.entries(file.fields).flatMap(([k, v]) => (v && 'value' in v && typeof v.value === 'string' ? [[k, v.value]] : [])),
    );
    const opts = z
      .object({ mode: z.enum(['replace', 'merge']).default('merge'), parentId: z.coerce.number().int().positive().optional() })
      .parse(fields);
    let raw: unknown;
    try {
      raw = JSON.parse((await file.toBuffer()).toString('utf8'));
    } catch (err) {
      if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw new HttpError(413, 'TOO_LARGE', 'Die Datei ist zu groß (max. 512 MB).');
      throw badRequest('Die Datei ist kein gültiges JSON.');
    }
    // „Ersetzen“ löscht alle Seiten, Weiterleitungen und Datensätze – ohne Papierkorb. Deshalb vorher eine Sicherung.
    if (opts.mode === 'replace') {
      try {
        await ctx.backups.create('auto');
      } catch (err) {
        req.log.error({ err }, 'Sicherung vor dem Import fehlgeschlagen');
        throw new HttpError(409, 'CONFLICT', 'Vor dem Ersetzen legt Elysium CMS eine Sicherung an – das hat nicht geklappt. Es wurde nichts geändert.');
      }
    }
    // Extensions dürfen ältere Daten in die heutige Form bringen (z. B. Formulare aus Version 1.x der Extension)
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) raw = await ctx.extensions.applyTransform('import:bundle', raw as Record<string, unknown>, { mode: opts.mode });
    const result = importContent(ctx, raw, { mode: opts.mode, parentId: opts.parentId ?? null, userId: authOf(req).user.id });
    ctx.audit(req, 'system.import', 'system', null, `Import (${opts.mode}): ${result.pages} Seiten, ${result.elements} Elemente, ${result.media} Dateien`);
    return result;
  });

  // ---------------------------------------------------------------- Weiterleitungen

  // Wer auf Seitenbereiche beschränkt ist, arbeitet nur mit Weiterleitungen zu Seiten in seinem Bereich – die Liste
  // nennt sonst Titel und Adressen fremder (auch unveröffentlichter) Seiten. Eine freie Ziel-Adresse (auch neben einer
  // Seite) führt aus dem Bereich hinaus, womöglich auf eine fremde Website – das bleibt Personen ohne Bereich vorbehalten.
  const redirectAllowed = (req: FastifyRequest, r: { toPageId: number | null; toUrl?: string | null }) => {
    const mounts = authOf(req).user.pageMounts;
    return mounts === null || (!r.toUrl && r.toPageId !== null && ctx.pages.exists(r.toPageId) && ctx.pages.isWithin(r.toPageId, mounts));
  };

  app.get('/api/admin/redirects', { preHandler: guard('redirects.manage') }, async (req) => {
    const index = ctx.delivery.pathIndex(); // einmal für alle Zeilen
    const def = ctx.settings.defaultLanguage();
    return ctx.redirects.list().filter((r) => redirectAllowed(req, r)).map((r) => ({
      ...r,
      target: r.toUrl ?? (r.toPageId ? (index.get(r.toLang || def)?.get(r.toPageId) ?? null) : null),
      targetTitle: r.toPageId ? (ctx.pages.get(r.toPageId)?.title ?? null) : null,
    }));
  });

  app.post('/api/admin/redirects', { preHandler: guard('redirects.manage') }, async (req) => {
    const input = z
      .object({
        fromPath: z.string().trim().min(2).max(500).startsWith('/', 'Muss mit / beginnen'),
        toPageId: z.number().int().positive().nullable().optional(),
        toUrl: z.string().trim().max(2000).nullable().optional(),
        statusCode: z.union([z.literal(301), z.literal(302)]).default(301),
      })
      .parse(req.body);
    if (!redirectAllowed(req, { toPageId: input.toPageId ?? null, toUrl: input.toUrl })) throw forbidden('Du kannst nur auf Seiten in deinem Bereich weiterleiten.');
    if (input.toPageId && !ctx.pages.exists(input.toPageId)) throw badRequest('Zielseite existiert nicht.');
    const r = ctx.redirects.create({ ...input, toLang: '' });
    ctx.audit(req, 'redirect.create', 'redirect', r.id, `Weiterleitung ${r.fromPath} angelegt`);
    return r;
  });

  app.delete('/api/admin/redirects/:id', { preHandler: guard('redirects.manage') }, async (req) => {
    const id = parseId(req);
    const existing = ctx.redirects.list().find((r) => r.id === id);
    if (!existing || !redirectAllowed(req, existing)) throw notFound('Weiterleitung nicht gefunden.');
    ctx.redirects.delete(id);
    ctx.audit(req, 'redirect.delete', 'redirect', id, `Weiterleitung #${id} gelöscht`);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Sicherungen

  const backupView = () => ({ settings: ctx.backups.settings(), backups: ctx.backups.list(), dir: ctx.backups.dir });

  app.get('/api/admin/backups', { preHandler: guard('settings.manage') }, async () => backupView());

  app.post('/api/admin/backups', { preHandler: guard('settings.manage') }, async (req) => {
    const backup = await ctx.backups.create('manual');
    ctx.audit(req, 'backup.create', 'system', null, `Sicherung ${backup.name} angelegt`);
    return backupView();
  });

  app.put('/api/admin/backups/settings', { preHandler: guard('settings.manage') }, async (req) => {
    ctx.backups.setSettings(z.object({ auto: z.boolean(), keep: z.number().int().min(1).max(60) }).parse(req.body));
    ctx.audit(req, 'backup.settings', 'system', null, 'Einstellungen der Sicherungen geändert');
    return backupView();
  });

  app.delete('/api/admin/backups/:name', { preHandler: guard('settings.manage') }, async (req) => {
    const { name } = z.object({ name: z.string().max(40) }).parse(req.params);
    ctx.backups.delete(name);
    ctx.audit(req, 'backup.delete', 'system', null, `Sicherung ${name} gelöscht`);
    return backupView();
  });

  // ---------------------------------------------------------------- Webhooks

  const webhookInput = z.object({
    name: z.string().trim().min(1, 'Name fehlt').max(100),
    url: z.string().trim().min(1, 'Adresse fehlt').max(500),
    events: z.array(z.string().max(60)).max(20),
    active: z.boolean().optional(),
  });

  app.get('/api/admin/webhooks', { preHandler: guard('settings.manage') }, async () => ({ events: WEBHOOK_EVENTS, hooks: ctx.webhooks.list() }));

  app.post('/api/admin/webhooks', { preHandler: guard('settings.manage') }, async (req) => {
    const hook = ctx.webhooks.create(webhookInput.parse(req.body), authOf(req).user.id);
    ctx.audit(req, 'webhook.create', 'webhook', hook.id, `Webhook „${hook.name}“ angelegt`);
    return hook;
  });

  app.patch('/api/admin/webhooks/:id', { preHandler: guard('settings.manage') }, async (req) => {
    const hook = ctx.webhooks.update(parseId(req), webhookInput.parse(req.body));
    ctx.audit(req, 'webhook.update', 'webhook', hook.id, `Webhook „${hook.name}“ geändert`);
    return hook;
  });

  app.delete('/api/admin/webhooks/:id', { preHandler: guard('settings.manage') }, async (req) => {
    const hook = ctx.webhooks.delete(parseId(req));
    ctx.audit(req, 'webhook.delete', 'webhook', hook.id, `Webhook „${hook.name}“ gelöscht`);
    return { ok: true };
  });

  app.get('/api/admin/webhooks/:id/deliveries', { preHandler: guard('settings.manage') }, async (req) => ({ deliveries: ctx.webhooks.deliveries(parseId(req)) }));

  app.post('/api/admin/webhooks/:id/test', { preHandler: guard('settings.manage') }, async (req) => ctx.webhooks.test(parseId(req)));

  // ---------------------------------------------------------------- Suche im Backend (Befehlspalette)

  app.get('/api/admin/search', { preHandler: guard() }, async (req) => {
    const { q } = z.object({ q: z.string().trim().max(100).default('') }).parse(req.query);
    const auth = authOf(req);
    const hits = adminSearch(ctx, q, {
      pages: auth.can('pages.view'),
      records: auth.can('pages.view'),
      media: auth.can('media.view'),
      pageAllowed: (id) => ctx.pages.isWithin(id, auth.user.pageMounts),
    });
    return { hits };
  });

  // ---------------------------------------------------------------- Medien

  app.get('/api/admin/media', { preHandler: guard('media.view') }, async (req) => {
    const q = z
      .object({
        q: z.string().trim().max(100).optional(),
        kind: z.enum(['image', 'document', 'video']).optional(),
        // Ordner-ID oder „root“ für die oberste Ebene; ohne Angabe: alle Dateien
        folder: z.union([z.literal('root'), z.coerce.number().int().positive()]).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(60),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    return ctx.media.list({ ...q, folder: q.folder === 'root' ? null : q.folder });
  });

  // Ordner
  const folderName = z.string().trim().min(1, 'Bitte gib dem Ordner einen Namen.').max(60);
  const folderRef = z.number().int().positive().nullable();

  app.get('/api/admin/media/folders', { preHandler: guard('media.view') }, async () => ({ folders: ctx.media.folders() }));

  app.post('/api/admin/media/folders', { preHandler: guard('media.manage') }, async (req) => {
    const input = z.object({ name: folderName, parentId: folderRef.default(null) }).parse(req.body);
    const folder = ctx.media.createFolder(input.name, input.parentId);
    ctx.audit(req, 'media.folder.create', 'media', null, `Medienordner „${folder.path.join(' / ')}“ angelegt`);
    return folder;
  });

  app.patch('/api/admin/media/folders/:id', { preHandler: guard('media.manage') }, async (req) => {
    const input = z.object({ name: folderName.optional(), parentId: folderRef.optional() }).parse(req.body);
    const before = ctx.media.requireFolder(parseId(req));
    const folder = ctx.media.updateFolder(before.id, input);
    ctx.audit(req, 'media.folder.update', 'media', null, `Medienordner „${before.path.join(' / ')}“ ist jetzt „${folder.path.join(' / ')}“`);
    return folder;
  });

  app.delete('/api/admin/media/folders/:id', { preHandler: guard('media.manage') }, async (req) => {
    const { folder, moved } = ctx.media.deleteFolder(parseId(req));
    ctx.audit(req, 'media.folder.delete', 'media', null, `Medienordner „${folder.path.join(' / ')}“ aufgelöst`);
    return { ok: true, moved };
  });

  app.post('/api/admin/media/move', { preHandler: guard('media.manage') }, async (req) => {
    const input = z.object({ ids: z.array(z.number().int().positive()).min(1).max(500), folderId: folderRef }).parse(req.body);
    return { moved: ctx.media.move(input.ids, input.folderId) };
  });

  app.get('/api/admin/media/:id', { preHandler: guard('media.view') }, async (req) => {
    const media = ctx.media.get(parseId(req));
    if (!media) throw notFound('Datei nicht gefunden.');
    return media;
  });

  /** Wo ist die Datei eingesetzt? Seiten außerhalb des eigenen Bereichs werden nur gezählt, nicht genannt. */
  app.get('/api/admin/media/:id/usage', { preHandler: guard('media.view') }, async (req) => {
    const media = ctx.media.get(parseId(req));
    if (!media) throw notFound('Datei nicht gefunden.');
    const auth = authOf(req);
    const all = mediaUsage(ctx, media.id);
    const uses = all.filter((u) => {
      if (u.kind === 'page') return auth.can('pages.view') && ctx.pages.isWithin(u.id!, auth.user.pageMounts);
      if (u.kind === 'record') return auth.can('pages.view');
      return auth.can('settings.manage');
    });
    return { uses, hidden: all.length - uses.length };
  });

  app.post('/api/admin/media', { preHandler: guard('media.manage') }, async (req) => {
    if (!req.isMultipart()) throw badRequest('Bitte die Datei als Datei-Upload senden.');
    const file = await req.file({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
    if (!file) throw badRequest('Keine Datei übermittelt.');
    let buf: Buffer;
    try {
      buf = await file.toBuffer();
    } catch (err) {
      // Über der Grenze bricht das Einlesen ab (statt nur abzuschneiden) – mit der Grenze in der Meldung
      if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw new HttpError(413, 'TOO_LARGE', 'Die Datei ist zu groß (max. 25 MB).');
      throw err;
    }
    if (file.file.truncated) throw new HttpError(413, 'TOO_LARGE', 'Die Datei ist zu groß (max. 25 MB).');
    const { folder } = z.object({ folder: z.coerce.number().int().positive().optional() }).parse(req.query);
    const media = ctx.media.store(buf, file.filename, authOf(req).user.id, folder ?? null);
    ctx.audit(req, 'media.upload', 'media', media.id, `Datei „${media.originalName}“ hochgeladen`);
    void ctx.extensions.emit('media:afterUpload', { media, userId: authOf(req).user.id });
    return media;
  });

  app.patch('/api/admin/media/:id', { preHandler: guard('media.manage') }, async (req) => {
    const input = z
      .object({
        alt: z.string().trim().max(500).optional(),
        focusX: z.number().min(0).max(1).nullable().optional(),
        focusY: z.number().min(0).max(1).nullable().optional(),
        folderId: folderRef.optional(),
        originalName: z
          .string()
          .trim()
          .min(1)
          .max(200)
          // Zeichen für die Schreibrichtung entfernen (wie beim Hochladen), Steuerzeichen und Schrägstriche ersetzen
          .transform((v) => cleanMediaName(v.replace(/[\u0000-\u001f\\/]/g, '_')).trim())
          .refine((v) => v.length > 0, 'Name fehlt')
          .optional(),
      })
      .parse(req.body);
    return ctx.media.update(parseId(req), input);
  });

  app.delete('/api/admin/media/:id', { preHandler: guard('media.manage') }, async (req) => {
    const media = ctx.media.delete(parseId(req));
    ctx.audit(req, 'media.delete', 'media', media.id, `Datei „${media.originalName}“ gelöscht`);
    return { ok: true };
  });
}
