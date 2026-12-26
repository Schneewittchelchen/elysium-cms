import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { authOf, guard } from '../auth/guard';
import { HttpError, badRequest, conflict, forbidden, invalidFields, notFound } from '../lib/errors';
import { ALL } from '../auth/permissions';
import { assertValidFieldDefs, fieldListSchema, normalizeData, type FieldDef } from '../content/fields';
import { EXTENSION_EVENTS, generateExtension, validateDraft, type ExtensionDraft } from '../extensions/template';

export const SECRET_PLACEHOLDER = '••••••••';

/** Darf das Backend Dateien im Extension-Ordner anlegen und entfernen? */
export function scaffoldState(ctx: AppContext) {
  return ctx.config.allowScaffold
    ? { allowed: true as const }
    : { allowed: false as const, reason: 'In Produktion ausgeschaltet (ELYSIUM_ALLOW_SCAFFOLD=true schaltet es ein). Lade die Datei herunter und nimm sie ins Deployment auf.' };
}

/** Extensions: Liste, Grundgerüst anlegen, ein- und ausschalten, Einstellungen, deinstallieren */
export async function extensionRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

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
  app.get('/api/admin/extensions/scaffold', { preHandler: guard('extensions.manage') }, async (req) => ({
    ...scaffoldState(ctx),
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
    const state = scaffoldState(ctx);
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
    const state = scaffoldState(ctx);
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
    // Sie gelten für die ganze Website – wer nur einen Seitenbereich hat, käme sonst an Daten der anderen (z. B. Einsendungen)
    if (ext.permissions.length && authOf(req).user.pageMounts !== null) throw forbidden('Die Einstellungen dieser Extension ändert nur, wer auf alle Seiten zugreifen darf.');
    const body = { ...((req.body as Record<string, unknown>) ?? {}) };
    const current = ctx.extensions.getSettings(name);
    // Unverändertes Platzhalter-Secret = altes Secret behalten – außer, eine Einstellung, zu der es gehört (`secretFor`,
    // z. B. Anbieter oder Adresse), ändert sich: Dann wird es neu verlangt, statt an ein anderes Ziel zu gehen.
    // Verglichen wird, was tatsächlich gespeichert würde – das Formular ersetzt alle Werte, ein weggelassenes Feld wird leer.
    const next = normalizeData(ext.settingsFields, body, ctx.values);
    const same = (a: unknown, b: unknown) => String(a ?? '').trim().replace(/(?<!\/)\/+$/, '') === String(b ?? '').trim().replace(/(?<!\/)\/+$/, '');
    for (const f of ext.settingsFields) {
      if (!f.secret || body[f.key] !== SECRET_PLACEHOLDER) continue;
      // Sagt die Extension nicht, wozu das Geheimnis gehört, könnte jede andere Angabe sein Ziel sein: Ohne volle Rechte
      // wird es bei jeder Änderung daran neu verlangt
      const tied = f.secretFor ?? (authOf(req).can('*') ? [] : ext.settingsFields.filter((o) => !o.secret && o.type !== 'boolean').map((o) => o.key));
      const moved = tied.some((key) => !same(typeof next[key] === 'object' ? JSON.stringify(next[key]) : next[key], typeof current[key] === 'object' ? JSON.stringify(current[key]) : current[key]));
      body[f.key] = moved ? '' : current[f.key];
    }
    const saved = { ...ctx.extensions.saveSettings(name, body, ctx.values) };
    for (const f of ext.settingsFields) if (f.secret) saved[f.key] = saved[f.key] ? SECRET_PLACEHOLDER : '';
    ctx.audit(req, 'extension.settings', 'extension', name, `Einstellungen von „${name}“ geändert`);
    return saved;
  });
}
