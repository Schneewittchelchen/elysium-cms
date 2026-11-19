import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { authOf, guard } from '../auth/guard';
import { HttpError, badRequest, conflict, forbidden, invalidFields, notFound } from '../lib/errors';
import { ALL } from '../auth/permissions';
import { assertValidFieldDefs, fieldListSchema, type FieldDef } from '../content/fields';
import { EXTENSION_EVENTS, generateExtension, validateDraft, type ExtensionDraft } from '../extensions/template';
import { randomToken, sha256 } from '../lib/crypto';
import { siteSettingsSchema } from '../core/settings';
import { MAX_UPLOAD_BYTES } from '../content/media';
import { exportContent, importContent } from '../content/transfer';
import { parseId } from './helpers';

export const API_VERSION = '0.1.0';
export const SECRET_PLACEHOLDER = '••••••••';

export async function systemRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  /**
   * Eigenes Logo/Favicon als fertige Bild-Adressen (Uploads sind ohnehin öffentlich). Gibt es die Datei nicht
   * mehr, gilt wieder der Mediend-Standard. Das Favicon wird immer als PNG ausgeliefert, das Logo verkleinert.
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
    version: API_VERSION,
  }));

  // Für alle Angemeldeten: Basisinfos zur Website (z. B. Frontend-Links im Editor)
  app.get('/api/admin/site', { preHandler: guard() }, async () => {
    const site = ctx.settings.site();
    return { name: site.name, frontends: site.frontends, brandColor: site.brandColor, languages: site.languages, ...branding() };
  });

  // ---------------------------------------------------------------- Dashboard

  app.get('/api/admin/dashboard', { preHandler: guard() }, async (req) => {
    const auth = authOf(req);
    const count = (sql: string) => (db.prepare(sql).get() as { c: number }).c;
    const result: Record<string, unknown> = {
      stats: {
        pages: count("SELECT COUNT(*) AS c FROM pages WHERE kind != 'folder'"),
        published: count("SELECT COUNT(*) AS c FROM pages WHERE kind != 'folder' AND status = 'published'"),
        drafts: count("SELECT COUNT(*) AS c FROM pages WHERE kind != 'folder' AND status = 'draft'"),
        elements: count('SELECT COUNT(*) AS c FROM content_elements'),
        media: count('SELECT COUNT(*) AS c FROM media'),
        users: count('SELECT COUNT(*) AS c FROM users WHERE is_active = 1'),
        contentTypes: ctx.contentTypes.list().length,
      },
    };
    if (auth.can('pages.view')) {
      const paths = ctx.pages.paths();
      // Eingeschränkte Benutzer sehen nur Seiten aus ihrem Bereich (wie im Seitenbaum)
      const mounts = auth.user.pageMounts;
      result.recentPages = (
        db
          .prepare(
            `SELECT p.id, p.title, p.status, p.kind, p.updated_at, u.name AS editor FROM pages p
             LEFT JOIN users u ON u.id = p.updated_by WHERE p.kind != 'folder' ORDER BY p.updated_at DESC${mounts === null ? ' LIMIT 8' : ''}`,
          )
          .all() as { id: number; title: string; status: string; kind: string; updated_at: string; editor: string | null }[]
      )
        .filter((p) => ctx.pages.isWithin(p.id, mounts))
        .slice(0, 8)
        .map((p) => ({ id: p.id, title: p.title, status: p.status, kind: p.kind, updatedAt: p.updated_at, editor: p.editor, path: paths.get(p.id) }));
    }
    if (auth.can('audit.view')) result.activity = recentAudit(12, 0);
    return result;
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

  app.get('/api/admin/tokens', { preHandler: guard('tokens.manage') }, async () =>
    (
      db
        .prepare(
          `SELECT t.id, t.name, t.token_prefix, t.scope, t.last_used_at, t.expires_at, t.created_at, u.name AS creator
           FROM api_tokens t LEFT JOIN users u ON u.id = t.created_by ORDER BY t.created_at DESC`,
        )
        .all() as { id: number; name: string; token_prefix: string; scope: string; last_used_at: string | null; expires_at: string | null; created_at: string; creator: string | null }[]
    ).map((t) => ({
      id: t.id,
      name: t.name,
      prefix: t.token_prefix,
      scope: t.scope,
      lastUsedAt: t.last_used_at,
      expiresAt: t.expires_at,
      createdAt: t.created_at,
      creator: t.creator,
    })),
  );

  app.post('/api/admin/tokens', { preHandler: guard('tokens.manage') }, async (req) => {
    const input = z
      .object({
        name: z.string().trim().min(1, 'Name fehlt').max(80),
        scope: z.enum(['delivery', 'preview']),
        expiresInDays: z.number().int().min(1).max(3650).nullable().default(null),
      })
      .parse(req.body);
    if (input.scope === 'preview' && !authOf(req).can('pages.view')) {
      throw forbidden('Preview-Tokens zeigen Entwürfe – dafür brauchst du das Recht „Seiten ansehen“.');
    }
    // Ein Preview-Token gilt für alle Seiten – wer nur einen Teilbereich sehen darf, käme damit an fremde Entwürfe.
    if (input.scope === 'preview' && authOf(req).user.pageMounts !== null) {
      throw forbidden('Preview-Tokens zeigen Entwürfe aller Seiten – dein Zugriff ist auf einen Seitenbereich beschränkt.');
    }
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
    const res = db.prepare('DELETE FROM api_tokens WHERE id = ?').run(id);
    if (res.changes === 0) throw notFound('Token nicht gefunden.');
    ctx.audit(req, 'token.delete', 'token', id, `API-Token #${id} widerrufen`);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Extensions

  // Geheime Felder (z. B. Webhook-Secret) verlassen den Server nie im Klartext.
  app.get('/api/admin/extensions', { preHandler: guard('extensions.manage') }, async () =>
    ctx.extensions.list().map((e) => {
      const settings = { ...ctx.extensions.getSettings(e.name) };
      for (const f of e.settingsFields) if (f.secret) settings[f.key] = settings[f.key] ? SECRET_PLACEHOLDER : '';
      return { ...e, settings };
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
      : { allowed: false as const, reason: 'In Produktion ausgeschaltet (MEDIEND_ALLOW_SCAFFOLD=true schaltet es ein). Lade die Datei herunter und nimm sie ins Deployment auf.' };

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
    if (!state.allowed) throw forbidden('In Produktion ausgeschaltet (MEDIEND_ALLOW_SCAFFOLD=true schaltet es ein). Entferne den Ordner über das Deployment.');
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
    const body = { ...((req.body as Record<string, unknown>) ?? {}) };
    const current = ctx.extensions.getSettings(name);
    // Unverändertes Platzhalter-Secret = altes Secret behalten
    for (const f of ext.settingsFields) if (f.secret && body[f.key] === SECRET_PLACEHOLDER) body[f.key] = current[f.key];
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
    const { files } = z.object({ files: z.enum(['0', '1']).default('0') }).parse(req.query);
    const bundle = exportContent(ctx, { withFiles: files === '1' });
    ctx.audit(req, 'system.export', 'system', null, `Inhalte exportiert${files === '1' ? ' (mit Dateien)' : ''}`);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    reply.header('Content-Disposition', `attachment; filename="mediend-export-${stamp}.json"`);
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
    } catch {
      throw badRequest('Die Datei ist kein gültiges JSON.');
    }
    const result = importContent(ctx, raw, { mode: opts.mode, parentId: opts.parentId ?? null, userId: authOf(req).user.id });
    ctx.audit(req, 'system.import', 'system', null, `Import (${opts.mode}): ${result.pages} Seiten, ${result.elements} Elemente, ${result.media} Dateien`);
    return result;
  });

  // ---------------------------------------------------------------- Weiterleitungen

  app.get('/api/admin/redirects', { preHandler: guard('redirects.manage') }, async () => {
    const index = ctx.delivery.pathIndex(); // einmal für alle Zeilen
    const def = ctx.settings.defaultLanguage();
    return ctx.redirects.list().map((r) => ({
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
    if (input.toPageId && !ctx.pages.exists(input.toPageId)) throw badRequest('Zielseite existiert nicht.');
    const r = ctx.redirects.create({ ...input, toLang: '' });
    ctx.audit(req, 'redirect.create', 'redirect', r.id, `Weiterleitung ${r.fromPath} angelegt`);
    return r;
  });

  app.delete('/api/admin/redirects/:id', { preHandler: guard('redirects.manage') }, async (req) => {
    const id = parseId(req);
    ctx.redirects.delete(id);
    ctx.audit(req, 'redirect.delete', 'redirect', id, `Weiterleitung #${id} gelöscht`);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Medien

  app.get('/api/admin/media', { preHandler: guard('media.view') }, async (req) => {
    const q = z
      .object({
        q: z.string().trim().max(100).optional(),
        kind: z.enum(['image', 'document', 'video']).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(60),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    return ctx.media.list(q);
  });

  app.get('/api/admin/media/:id', { preHandler: guard('media.view') }, async (req) => {
    const media = ctx.media.get(parseId(req));
    if (!media) throw notFound('Datei nicht gefunden.');
    return media;
  });

  app.post('/api/admin/media', { preHandler: guard('media.manage') }, async (req) => {
    if (!req.isMultipart()) throw badRequest('Bitte die Datei als Datei-Upload senden.');
    const file = await req.file({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
    if (!file) throw badRequest('Keine Datei übermittelt.');
    const buf = await file.toBuffer();
    if (file.file.truncated) throw badRequest('Die Datei ist zu groß (max. 25 MB).');
    const media = ctx.media.store(buf, file.filename, authOf(req).user.id);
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
        originalName: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .transform((v) => v.replace(/[\u0000-\u001f\\/]/g, '_'))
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
