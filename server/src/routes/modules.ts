import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { HttpError, forbidden, notFound } from '../lib/errors';
import { assertValidFieldDefs, fieldListSchema, normalizeData, type FieldDef } from '../content/fields';
import type { BackendModule, ModuleView } from '../extensions/sdk';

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
const actionRef = z.object({ action: text(60), label: text(80), primary: z.boolean().optional(), danger: z.boolean().optional(), confirm: text(300).optional() });

const blockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('stats'), items: z.array(z.object({ label: text(80), value: z.union([text(60), z.number()]), hint: text(200).optional() })).max(12) }),
  z.object({ type: z.literal('text'), text: text(4000), tone: z.enum(['info', 'success', 'warning']).optional() }),
  z.object({
    type: z.literal('table'),
    title: text(120).optional(),
    columns: z.array(z.object({ key: text(60), label: text(80) })).min(1).max(12),
    rows: z.array(z.object({ id: z.union([z.string().max(200), z.number()]) }).catchall(cell)).max(500),
    rowActions: z.array(actionRef).max(4).optional(),
    empty: text(200).optional(),
  }),
  z.object({ type: z.literal('form'), title: text(120).optional(), action: text(60), submitLabel: text(60).optional(), fields: fieldListSchema, values: z.record(z.string(), z.unknown()).optional() }),
  z.object({ type: z.literal('actions'), items: z.array(actionRef).min(1).max(8) }),
]);
const viewSchema = z.object({ title: text(120).optional(), description: text(600).optional(), blocks: z.array(blockSchema).max(30) });

export async function moduleRoutes(app: FastifyInstance, ctx: AppContext) {
  const params = z.object({ ext: z.string().max(60), key: z.string().max(60) });

  const find = (req: FastifyRequest): { ext: string; module: BackendModule } => {
    const { ext, key } = params.parse(req.params);
    const module = ctx.extensions.module(ext, key);
    if (!module) throw notFound('Diesen Bereich gibt es nicht (oder seine Extension ist ausgeschaltet).');
    if (module.permission && !authOf(req).can(module.permission)) throw forbidden();
    return { ext, module };
  };

  const moduleContext = (req: FastifyRequest) => {
    const auth = authOf(req);
    return { user: { id: auth.user.id, name: auth.user.name, email: auth.user.email, can: (p: string) => auth.can(p) } };
  };

  /** Ruft view() auf und bringt das Ergebnis in die erlaubte Form. Fehler der Extension werden zu einer klaren Meldung. */
  const render = async (req: FastifyRequest, ext: string, module: BackendModule): Promise<ModuleView> => {
    if (!module.view) return { blocks: [] };
    let raw: unknown;
    try {
      raw = await module.view(moduleContext(req));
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
    for (const block of parsed.data.blocks) if (block.type === 'form') assertValidFieldDefs(block.fields as FieldDef[]);
    return parsed.data as ModuleView;
  };

  app.get('/api/admin/modules', { preHandler: guard() }, async (req) => {
    const auth = authOf(req);
    return ctx.extensions
      .modules()
      .filter((m) => !m.module.permission || auth.can(m.module.permission))
      .map((m) => ({ extension: m.extension, extensionTitle: m.extensionTitle, key: m.module.key, label: m.module.label, icon: m.module.icon ?? 'PuzzlePiece' }));
  });

  app.get('/api/admin/modules/:ext/:key', { preHandler: guard() }, async (req) => {
    const { ext, module } = find(req);
    const base = { extension: ext, key: module.key, label: module.label };
    // Eigene Seite: wird im Backend eingebettet (liegt immer unterhalb der Routen dieser Extension)
    if (module.page) return { ...base, page: `/api/ext/${ext}${module.page}` };
    return { ...base, view: await render(req, ext, module) };
  });

  app.post('/api/admin/modules/:ext/:key/actions/:name', { preHandler: guard() }, async (req) => {
    const { ext, module } = find(req);
    const { name } = z.object({ name: z.string().max(60) }).parse(req.params);
    const handler = module.actions && Object.hasOwn(module.actions, name) ? module.actions[name] : undefined;
    if (!handler) throw notFound('Diese Aktion gibt es nicht.');
    const body = z.object({ values: z.unknown().optional(), row: z.union([z.string().max(200), z.number()]).nullish() }).parse(req.body ?? {});

    // Gehört die Aktion zu einem Formular der Ansicht, werden die Werte gegen dessen Felder geprüft – wie überall im Backend
    const view = await render(req, ext, module);
    const form = view.blocks.find((b) => b.type === 'form' && b.action === name);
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
    return { message, view: await render(req, ext, module) };
  });

  // Regelmäßige Aufgabe sofort ausführen (Knopf unter „Installiert“)
  app.post('/api/admin/extensions/:ext/tasks/:key/run', { preHandler: guard('extensions.manage') }, async (req) => {
    const { ext, key } = params.parse(req.params);
    if (!ctx.extensions.isEnabled(ext)) throw new HttpError(409, 'CONFLICT', 'Die Extension ist ausgeschaltet.');
    const state = await ctx.extensions.runTask(ext, key);
    if (!state) throw notFound('Diese Aufgabe gibt es nicht.');
    ctx.audit(req, 'extension.task', 'extension', ext, `Aufgabe „${state.label}“ von Hand gestartet`);
    return state;
  });
}
