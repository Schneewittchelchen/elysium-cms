import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { HttpError, badRequest, forbidden, notFound } from '../lib/errors';
import { assertValidFieldDefs, fieldListSchema, normalizeData, type FieldDef } from '../content/fields';
import type { BackendModule, EditorAction, ModuleBlock, ModuleView } from '../extensions/sdk';

/**
 * Eigene Bereiche von Extensions im Backend.
 *
 *   GET  /api/admin/modules                         → Menüpunkte, die der Benutzer sehen darf
 *   GET  /api/admin/modules/:ext/:key               → Ansicht (Bausteine) bzw. Adresse der eigenen Seite
 *   POST /api/admin/modules/:ext/:key/actions/:name → Knopf/Formular der Ansicht auslösen
 *
 * Die Ansicht einer Extension wird hier auf ihre Form geprüft und begrenzt – das Backend stellt nur dar,
 * was diesem Schema entspricht (Texte, Zahlen, Tabellen, Formulare aus bekannten Feldarten).
 */
const text = (max: number) => z.string().max(max);
const cell = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]).optional();
const actionRef = z.object({ action: text(60), label: text(80), primary: z.boolean().optional(), danger: z.boolean().optional(), confirm: text(300).optional(), row: text(200).optional() });
/** Pfad im Backend (z. B. „/records/news/new“) – nie eine fremde Adresse („//…“ oder mit Protokoll) */
const backendPath = z.string().max(200).regex(/^\/(?![/\\])[^\s]*$/, 'Pfad im Backend, z. B. /records/…');
/** Knopf, der in einen anderen Bereich des Backends führt */
const linkRef = z.object({ to: backendPath, label: text(80), primary: z.boolean().optional() }).strict();

const blockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('stats'), items: z.array(z.object({ label: text(80), value: z.union([text(60), z.number()]), hint: text(200).optional() })).max(12) }),
  z.object({ type: z.literal('text'), text: text(4000), tone: z.enum(['info', 'success', 'warning']).optional() }),
  z.object({
    type: z.literal('table'),
    title: text(120).optional(),
    columns: z.array(z.object({ key: text(60), label: text(80) })).min(1).max(12),
    rows: z.array(z.object({ id: z.union([z.string().max(200), z.number()]), _details: z.array(z.object({ label: text(120), value: text(6000) }).strict()).max(40).optional() }).catchall(cell)).max(500),
    /** Zeilen mit `_details` lassen sich öffnen: Überschrift des Fensters, optional eine Aktion beim Öffnen */
    details: z.object({ title: text(80), openAction: text(60).optional() }).strict().optional(),
    rowActions: z.array(actionRef).max(4).optional(),
    empty: text(200).optional(),
    /** Lange Listen seitenweise: gezeigte Seite und Zahl der Seiten */
    paging: z.object({ page: z.number().int().min(1).max(100_000), pages: z.number().int().min(1).max(100_000) }).strict().optional(),
  }),
  z.object({ type: z.literal('form'), title: text(120).optional(), action: text(60), submitLabel: text(60).optional(), fields: fieldListSchema, values: z.record(z.string(), z.unknown()).optional() }),
  z.object({ type: z.literal('actions'), items: z.array(z.union([linkRef, actionRef])).min(1).max(8) }),
]);
const tabKey = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'Reiter: Kleinbuchstaben, Ziffern, Bindestriche');
/** Ansicht eines Dashboard-Widgets: nur Anzeige-Bausteine, dazu ein optionaler Link ins Backend */
export const widgetViewSchema = z.object({
  blocks: z
    .array(
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('stats'), items: z.array(z.object({ label: text(80), value: z.union([text(60), z.number()]), hint: text(200).optional() })).max(6) }),
        z.object({ type: z.literal('text'), text: text(1000), tone: z.enum(['info', 'success', 'warning']).optional() }),
        z.object({
          type: z.literal('table'),
          title: text(120).optional(),
          columns: z.array(z.object({ key: text(60), label: text(80) })).min(1).max(4),
          rows: z.array(z.object({ id: z.union([z.string().max(200), z.number()]) }).catchall(cell)).max(8),
          empty: text(200).optional(),
        }),
      ]),
    )
    .max(4),
  link: z.object({ label: text(60), to: z.string().max(200).regex(/^\/[^/]/, 'Pfad im Backend, z. B. /ext/…') }).optional(),
});

const viewSchema = z
  .object({
    title: text(120).optional(),
    description: text(600).optional(),
    blocks: z.array(blockSchema).max(30).default([]),
    tabs: z
      .array(z.object({ key: tabKey, label: text(40), badge: z.number().int().min(0).max(1_000_000).optional(), blocks: z.array(blockSchema).max(30) }))
      .min(1)
      .max(8)
      .optional(),
    tab: tabKey.optional(),
    refresh: z.number().int().min(2).max(60).optional(),
  })
  .superRefine((v, issue) => {
    const keys = (v.tabs ?? []).map((t) => t.key);
    if (new Set(keys).size !== keys.length) issue.addIssue({ code: 'custom', path: ['tabs'], message: 'Reiter doppelt vergeben' });
  })
  // Ein Standard-Reiter, den es (für diesen Benutzer) nicht gibt, gilt nicht – dann ist es der erste
  .transform(({ tab, ...v }) => (tab !== undefined && v.tabs?.some((t) => t.key === tab) ? { ...v, tab } : v));
/** Alle Bausteine einer Ansicht – die eigenen und die aller Reiter */
const allBlocks = (view: ModuleView): ModuleBlock[] => [...(view.blocks ?? []), ...(view.tabs ?? []).flatMap((t) => t.blocks)];

export async function moduleRoutes(app: FastifyInstance, ctx: AppContext) {
  const params = z.object({ ext: z.string().max(60), key: z.string().max(60) });

  /** Recht des Moduls: ein einzelnes oder eine Liste, von der eines genügt */
  const allowed = (req: FastifyRequest, module: BackendModule) => {
    const p = module.permission;
    if (!p || (Array.isArray(p) && p.length === 0)) return true;
    const auth = authOf(req);
    return Array.isArray(p) ? p.some((x) => auth.can(x)) : auth.can(p);
  };

  const find = (req: FastifyRequest): { ext: string; module: BackendModule } => {
    const { ext, key } = params.parse(req.params);
    const module = ctx.extensions.module(ext, key);
    if (!module) throw notFound('Diesen Bereich gibt es nicht (oder seine Extension ist ausgeschaltet).');
    if (!allowed(req, module)) throw forbidden();
    return { ext, module };
  };

  const moduleContext = (req: FastifyRequest) => {
    const auth = authOf(req);
    const mounts = auth.user.pageMounts;
    return {
      user: {
        id: auth.user.id,
        name: auth.user.name,
        email: auth.user.email,
        can: (p: string) => auth.can(p),
        // Oberste Ebene: nur ohne Seitenbereich (wie beim Anlegen im Seitenbaum)
        pageAllowed: (pageId: number | null) => (pageId === null ? mounts === null : ctx.pages.exists(pageId) && ctx.pages.isWithin(pageId, mounts)),
      },
    };
  };

  /** Seite einer langen Liste (`?page=` bzw. `page` bei Aktionen) – ohne oder ungültig: die erste */
  const listPage = (raw: unknown) => {
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= 100_000 ? n : 1;
  };

  /** Ruft view() auf und bringt das Ergebnis in die erlaubte Form. Fehler der Extension werden zu einer klaren Meldung. */
  const render = async (req: FastifyRequest, ext: string, module: BackendModule, page = 1): Promise<ModuleView> => {
    if (!module.view) return { blocks: [] };
    let raw: unknown;
    try {
      raw = await module.view({ ...moduleContext(req), listPage: page });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      req.log.error({ err, extension: ext, module: module.key }, 'Ansicht der Extension fehlgeschlagen');
      throw new HttpError(500, 'EXTENSION_ERROR', 'Die Extension konnte diesen Bereich nicht aufbauen. Details stehen im Server-Protokoll.');
    }
    const parsed = viewSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      req.log.error({ extension: ext, module: module.key, issue }, 'Ansicht der Extension hat eine ungültige Form');
      throw new HttpError(500, 'EXTENSION_ERROR', `Die Extension liefert eine ungültige Ansicht (${issue?.path.join('.')}: ${issue?.message}).`);
    }
    const view = parsed.data as ModuleView;
    for (const block of allBlocks(view)) if (block.type === 'form') assertValidFieldDefs(block.fields as FieldDef[]);
    return view;
  };

  app.get('/api/admin/modules', { preHandler: guard() }, async (req) => {
    const auth = authOf(req);
    return ctx.extensions
      .modules()
      .filter((m) => allowed(req, m.module))
      .map((m) => ({ extension: m.extension, extensionTitle: m.extensionTitle, key: m.module.key, label: m.module.label, icon: m.module.icon ?? 'PuzzlePiece', ...(m.module.ai ? { ai: true } : {}) }));
  });

  app.get('/api/admin/modules/:ext/:key', { preHandler: guard() }, async (req) => {
    const { ext, module } = find(req);
    const base = { extension: ext, key: module.key, label: module.label, ...(module.ai ? { ai: true } : {}) };
    // Eigene Seite: wird im Backend eingebettet (liegt immer unterhalb der Routen dieser Extension)
    if (module.page) return { ...base, page: `/api/ext/${ext}${module.page}` };
    return { ...base, view: await render(req, ext, module, listPage((req.query as { page?: unknown } | undefined)?.page)) };
  });

  app.post('/api/admin/modules/:ext/:key/actions/:name', { preHandler: guard() }, async (req) => {
    const { ext, module } = find(req);
    const { name } = z.object({ name: z.string().max(60) }).parse(req.params);
    const handler = module.actions && Object.hasOwn(module.actions, name) ? module.actions[name] : undefined;
    if (!handler) throw notFound('Diese Aktion gibt es nicht.');
    const body = z.object({ values: z.unknown().optional(), row: z.union([z.string().max(200), z.number()]).nullish(), page: z.unknown().optional() }).parse(req.body ?? {});
    // Die Ansicht danach zeigt dieselbe Seite einer langen Liste wie davor
    const page = listPage(body.page);

    // Gehört die Aktion zu einem Formular der Ansicht, werden die Werte gegen dessen Felder geprüft – wie überall im Backend
    const view = await render(req, ext, module, page);
    const form = allBlocks(view).find((b) => b.type === 'form' && b.action === name);
    const values = form && form.type === 'form' ? normalizeData(form.fields, body.values, ctx.values) : {};

    let result: { message?: string } | void;
    try {
      result = await handler({ ...moduleContext(req), values, row: body.row == null ? null : String(body.row) });
    } catch (err) {
      if (err instanceof HttpError) throw err; // z. B. ctx.reject('…')
      req.log.error({ err, extension: ext, module: module.key, action: name }, 'Aktion der Extension fehlgeschlagen');
      throw new HttpError(500, 'EXTENSION_ERROR', 'Die Extension konnte die Aktion nicht ausführen. Details stehen im Server-Protokoll.');
    }
    ctx.audit(req, 'extension.action', 'extension', ext, `Aktion „${name}“ im Bereich „${module.label}“ ausgeführt`);
    const message = result && typeof result.message === 'string' ? result.message.slice(0, 300) : null;
    return { message, view: await render(req, ext, module, page) };
  });

  // ---------------------------------------------------------------- Aktionen im Seiten-Editor
  //   GET  /api/admin/editor-actions            → was der Benutzer an Seiten und Elementen auslösen darf
  //   POST /api/admin/editor-actions/:ext/:key  → ausführen ({ pageId, elementId?, input? })

  const optionsOf = (ext: string, action: EditorAction): { value: string; label: string }[] | null => {
    const raw = action.input?.options;
    if (!raw) return null;
    try {
      const list = typeof raw === 'function' ? raw() : raw;
      return z.array(z.object({ value: text(200), label: text(200) })).max(100).parse(list);
    } catch (err) {
      app.log.error({ err, extension: ext, action: action.key }, 'Auswahl einer Editor-Aktion ist ungültig');
      return [];
    }
  };

  app.get('/api/admin/editor-actions', { preHandler: guard('pages.edit') }, async (req) => {
    const auth = authOf(req);
    return ctx.extensions
      .editorActions()
      .filter(({ action }) => !action.permission || auth.can(action.permission))
      .map(({ extension, action }) => {
        const options = optionsOf(extension, action);
        return {
          extension,
          key: action.key,
          target: action.target,
          label: action.label.slice(0, 80),
          hint: action.hint?.slice(0, 200) ?? null,
          icon: action.icon ?? 'Sparkle',
          ai: action.ai === true,
          purpose: action.purpose === 'translate' ? ('translate' as const) : null,
          input: action.input ? { label: action.input.label.slice(0, 120), placeholder: action.input.placeholder?.slice(0, 300) ?? null, required: !!action.input.required, options } : null,
        };
      })
      // Eine Auswahl ohne Möglichkeiten (z. B. keine zweite Sprache eingerichtet) wird nicht angeboten
      .filter((a) => !a.input?.options || a.input.options.length > 0);
  });

  app.post('/api/admin/editor-actions/:ext/:key', { preHandler: guard('pages.edit') }, async (req) => {
    const { ext, key } = params.parse(req.params);
    const found = ctx.extensions.editorActions().find((a) => a.extension === ext && a.action.key === key);
    if (!found) throw notFound('Diese Aktion gibt es nicht (oder ihre Extension ist ausgeschaltet).');
    const { action } = found;
    const auth = authOf(req);
    if (action.permission && !auth.can(action.permission)) throw forbidden();
    const body = z.object({ pageId: z.number().int().positive(), elementId: z.number().int().positive().nullish(), input: z.string().max(4000).optional() }).parse(req.body);

    const page = ctx.pages.get(body.pageId);
    if (!page) throw notFound('Seite nicht gefunden.');
    if (!ctx.pages.isWithin(page.id, auth.user.pageMounts)) throw forbidden('Diese Seite liegt außerhalb deines Bereichs.');
    let elementId: number | null = null;
    if (action.target === 'element') {
      const el = body.elementId ? ctx.elements.get(body.elementId) : null;
      if (!el || el.pageId !== page.id) throw notFound('Element nicht gefunden.');
      elementId = el.id;
    }
    const input = (body.input ?? '').trim();
    if (action.input?.required && !input) throw badRequest(`Bitte „${action.input.label}“ angeben.`);
    const options = optionsOf(ext, action);
    if (options && input && !options.some((o) => o.value === input)) throw badRequest('Diese Auswahl gibt es nicht.');

    let result: { message?: string } | void;
    try {
      result = await action.run({ ...moduleContext(req), pageId: page.id, elementId, input });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      req.log.error({ err, extension: ext, action: key }, 'Editor-Aktion der Extension fehlgeschlagen');
      throw new HttpError(500, 'EXTENSION_ERROR', 'Die Extension konnte die Aktion nicht ausführen. Details stehen im Server-Protokoll.');
    }
    ctx.audit(req, 'extension.action', 'page', page.id, `„${action.label}“ auf „${page.title}“ ausgeführt`);
    return { message: result && typeof result.message === 'string' ? result.message.slice(0, 400) : null };
  });

  // Regelmäßige Aufgabe sofort ausführen (Knopf unter „Installiert“)
  app.post('/api/admin/extensions/:ext/tasks/:key/run', { preHandler: guard('extensions.manage') }, async (req) => {
    const { ext, key } = params.parse(req.params);
    if (!ctx.extensions.isEnabled(ext)) throw new HttpError(409, 'CONFLICT', 'Die Extension ist ausgeschaltet.');
    // Aufgaben arbeiten mit den Daten der Extension (z. B. alte Einsendungen löschen) → nur mit deren eigenen Rechten
    const own = ctx.extensions.list().find((e) => e.name === ext)?.permissions ?? [];
    if (own.some((p) => !authOf(req).can(p))) throw forbidden('Für die Aufgaben dieser Extension brauchst du auch ihre eigenen Rechte.');
    const state = await ctx.extensions.runTask(ext, key);
    if (!state) throw notFound('Diese Aufgabe gibt es nicht.');
    ctx.audit(req, 'extension.task', 'extension', ext, `Aufgabe „${state.label}“ von Hand gestartet`);
    return state;
  });
}
