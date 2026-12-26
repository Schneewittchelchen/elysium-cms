import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { authOf, guard } from '../auth/guard';
import { ALL } from '../auth/permissions';
import { ExtensionDrafts, type Draft } from '../extensions/drafts';
import { badRequest, conflict, forbidden, HttpError } from '../lib/errors';
import { currentPasswordCheck } from './auth';
import { scaffoldState } from './extensions';

/**
 * Extensions von der KI schreiben lassen – nur für Administratoren.
 *
 * Ablauf: Wunsch beschreiben → die KI schreibt, der Server prüft → jemand liest, was die Extension kann, und den Code →
 * Freigabe mit dem eigenen Passwort. Installiert wird genau der Stand, dessen Prüfsumme die Freigabe nennt. In
 * Produktion bleibt das Anlegen auf dem Server ausgeschaltet (wie beim Baukasten); dort gibt es den Code zum Mitnehmen.
 */
export async function extensionDraftRoutes(app: FastifyInstance, ctx: AppContext) {
  const drafts = new ExtensionDrafts(ctx);
  const assertCurrentPassword = currentPasswordCheck(ctx);
  const admin = (req: FastifyRequest) => {
    if (!authOf(req).can(ALL)) throw forbidden('Extensions von der KI schreiben lassen dürfen nur Administratoren.');
    return authOf(req).user.id;
  };
  const idOf = (req: FastifyRequest) => z.object({ id: z.string().uuid() }).parse(req.params).id;
  const show = (d: Draft) => ({
    id: d.id,
    state: d.state,
    error: d.error,
    problems: d.problems,
    version: d.version && { code: d.version.code, summary: d.version.summary, steps: d.version.steps, ...d.version.inspection },
  });
  const preHandler = guard('extensions.manage');
  const wishSchema = z.string().trim().min(10, 'Beschreib in ein, zwei Sätzen, was die Extension tun soll.').max(4000);

  app.get('/api/admin/extensions/ai', { preHandler }, async (req) => {
    const model = ctx.extensions.aiModel();
    const access = model?.access() ?? null;
    return { admin: authOf(req).can(ALL), available: !!access, via: access?.label ?? null, reason: access ? null : (model?.unavailable() ?? null), install: scaffoldState(ctx) };
  });

  // Jeder Entwurf kostet Rechenzeit bzw. Geld
  const config = { rateLimit: { max: 20, timeWindow: '1 hour' } };
  app.post('/api/admin/extensions/ai/drafts', { preHandler, config }, async (req) => {
    const userId = admin(req);
    const { wish } = z.object({ wish: wishSchema }).parse(req.body);
    const model = ctx.extensions.aiModel();
    if (!model?.access()) throw badRequest(model?.unavailable() || 'Es ist kein Zugang zur KI eingerichtet – siehe „Einstellungen → KI“.');
    return show(drafts.start(userId, wish));
  });
  app.get('/api/admin/extensions/ai/drafts/:id', { preHandler }, async (req) => show(drafts.get(idOf(req), admin(req))));
  app.post('/api/admin/extensions/ai/drafts/:id/revise', { preHandler, config }, async (req) => {
    const userId = admin(req);
    const { change } = z.object({ change: z.string().trim().min(3, 'Beschreib, was anders werden soll.').max(4000) }).parse(req.body);
    return show(drafts.revise(idOf(req), userId, change));
  });

  app.post('/api/admin/extensions/ai/drafts/:id/install', { preHandler }, async (req) => {
    const userId = admin(req);
    const state = scaffoldState(ctx);
    if (!state.allowed) throw forbidden(state.reason);
    const { hash, currentPassword } = z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/), currentPassword: z.string().max(200).default('') }).parse(req.body);
    // Ab hier läuft fremder Code auf dem Server – eine gekaperte Sitzung allein soll das nicht auslösen können
    if (!currentPassword) throw badRequest('Zum Installieren bitte das aktuelle Passwort eingeben.');
    await assertCurrentPassword(userId, currentPassword);

    const draft = drafts.get(idOf(req), userId);
    const version = draft.version;
    if (draft.state !== 'ready' || !version) throw conflict('Der Entwurf ist noch nicht fertig.');
    // Noch einmal lesen: Inzwischen kann der Name oder ein Inhaltstyp vergeben sein
    const found = drafts.inspect(version.code);
    if (found.hash !== hash) throw conflict('Der Entwurf hat sich geändert, seit du ihn gelesen hast. Sieh ihn dir bitte noch einmal an.');
    if (found.problems.length) throw conflict(found.problems[0]!);

    const root = path.resolve(ctx.config.extensionsDir);
    const dir = path.join(root, found.name);
    if (path.dirname(dir) !== root || path.basename(dir) !== found.name) throw badRequest('Ungültiger Name.');
    const taken = conflict(`Unter extensions/${found.name} liegt bereits etwas – lass die KI einen anderen Namen wählen.`);
    if (fs.existsSync(dir)) throw taken;
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.mkdirSync(dir); // ohne „recursive“: schlägt fehl, falls es den Ordner inzwischen gibt
      // .mjs statt .ts: So liest Node die Datei nach denselben Regeln wie die Prüfung (JavaScript, nicht TypeScript)
      fs.writeFileSync(path.join(dir, 'index.mjs'), version.code, { flag: 'wx', mode: 0o644 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw taken;
      req.log.error({ err }, 'Extension der KI konnte nicht angelegt werden');
      throw new HttpError(500, 'NOT_WRITABLE', 'Der Extension-Ordner ist nicht beschreibbar. Lade die Datei herunter und lege sie von Hand ab.');
    }
    // Einstellungen einer früheren Extension gleichen Namens (vielleicht mit Schlüsseln) gehen nicht an die neue über
    ctx.db
      .prepare("INSERT INTO extensions (name, enabled, settings, updated_at) VALUES (?, 1, '{}', ?) ON CONFLICT(name) DO UPDATE SET enabled = 1, settings = '{}', updated_at = excluded.updated_at")
      .run(found.name, now());
    ctx.audit(req, 'extension.ai-install', 'extension', found.name, `Von der KI geschriebene Extension „${found.title}“ freigegeben und installiert (Prüfsumme ${found.hash.slice(0, 12)})`);
    drafts.installed(draft.id, found.types);
    return { name: found.name, path: `extensions/${found.name}/index.mjs`, restart: true };
  });
}
