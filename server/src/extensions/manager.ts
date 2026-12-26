import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { assertValidFieldDefs, fieldListSchema, normalizeData, type FieldDef, type ValueContext } from '../content/fields';
import type { PermissionRegistry } from '../auth/permissions';
import { guard } from '../auth/guard';
import { HttpError, notFound } from '../lib/errors';
import { guardedFetch, guardedGet, guardedPost, isLoopbackHost } from '../lib/net';
import type { ContentTypeDef } from '../core/types';
import { MailError, type MailService } from '../core/mail';
import { extensionMail, mailLangOf } from '../mail/messages';
import { emailSchema } from '../routes/helpers';
import type {
  BackendModule,
  AiModel,
  DashboardWidget,
  EditorAction,
  ContentApi,
  ExtensionContentType,
  ExtensionContext,
  ExtensionDefinition,
  ExtensionEvents,
  ExtensionGuards,
  ExtensionMail,
  ExtensionRouteHelpers,
  ExtensionTransforms,
  ScheduledTask,
} from './sdk';
import { checkedApp, checkedContext, isChecked, plainResults } from './checked';

/** Stand einer regelmäßigen Aufgabe (für die Anzeige unter „Installiert“) */
export interface TaskState {
  key: string;
  label: string;
  everyMinutes: number;
  lastRunAt: string | null;
  lastOk: boolean | null;
  lastError: string | null;
  running: boolean;
}

const MODULE_KEY = /^[a-z][a-z0-9-]{0,39}$/;
const FILE_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  woff2: 'font/woff2',
  txt: 'text/plain; charset=utf-8',
};

type AnyHandler = (...args: any[]) => unknown;
type RoutePlugin = (app: FastifyInstance, helpers: ExtensionRouteHelpers) => void | Promise<void>;

interface LoadedExtension {
  name: string;
  version: string;
  title: string;
  description: string;
  author: string;
  dir: string;
  settingsFields: FieldDef[];
  error: string | null;
  events: Map<string, AnyHandler[]>;
  transforms: Map<string, AnyHandler[]>;
  contentTypes: ContentTypeDef[];
  permissions: string[];
  routePlugins: RoutePlugin[];
  guards: Map<string, AnyHandler[]>;
  modules: BackendModule[];
  editorActions: EditorAction[];
  widgets: DashboardWidget[];
  tasks: (ScheduledTask & { state: TaskState })[];
  fileFolders: string[];
  aiModel: AiModel | null;
  /** Von der KI geschrieben: bekommt nur reine Daten und gibt nur reine Daten (siehe checked.ts) */
  checked: boolean;
}

const NAME_PATTERN = /^[a-z][a-z0-9-]{1,40}$/;
const TYPE_KEY_PATTERN = /^[a-z][a-z0-9-]{1,49}$/;
/** Mails je Extension in einer gleitenden Stunde */
const MAIL_LIMIT = 60;
const MAIL_WINDOW_MS = 60 * 60_000;
const MAIL_MAX_RECIPIENTS = 10;

/** So lange darf eine Extension beim Start brauchen – danach startet der Server ohne sie */
const START_LIMIT_MS = 30_000;
/** Unter der eigenen Grenze von Fastify (10 s) – sonst bräche die zuerst den ganzen Start ab */
const ROUTES_LIMIT_MS = 8000;
function within<T>(work: Promise<T>, what: string, most = Infinity): Promise<T> {
  let timer: NodeJS.Timeout;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} der Extension wird nicht fertig.`)), Math.min(startLimit, most));
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
let startLimit = START_LIMIT_MS;
/** Für Tests: kürzer warten */
export function setStartLimitForTests(ms: number | null) {
  startLimit = ms ?? START_LIMIT_MS;
}

export class ExtensionManager {
  private readonly items = new Map<string, LoadedExtension>();
  private readonly enabled = new Set<string>();

  constructor(
    private readonly db: DB,
    private readonly log: FastifyBaseLogger,
    private readonly permissions: PermissionRegistry,
    /** Dürfen Extensions Adressen im internen Netz ansprechen? (wie bei den Webhooks: nur außerhalb des Produktivbetriebs) */
    private readonly allowPrivateTargets = true,
    /** Dürfen Extensions Nachrichten verschicken (`ctx.post`)? Im Probelauf eines Updates nicht. */
    private readonly sideEffects = true,
  ) {
    const rows = db.prepare('SELECT name FROM extensions WHERE enabled = 1').all() as { name: string }[];
    for (const r of rows) this.enabled.add(r.name);
  }

  /** Lädt alle Extensions aus `<dir>/<name>/index.(ts|js|mjs)`. */
  async loadFrom(dir: string) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory() || /^[._]/.test(entry.name)) continue;
      const extDir = path.join(dir, entry.name);
      const file = ['index.ts', 'index.mjs', 'index.js'].map((f) => path.join(extDir, f)).find((f) => fs.existsSync(f));
      if (!file) continue;
      try {
        const mod = (await within(import(pathToFileURL(file).href), 'Laden')) as { default?: ExtensionDefinition };
        if (!mod.default) throw new Error('Kein default export (defineExtension({...})) gefunden.');
        await this.register(mod.default, extDir, isChecked(fs.readFileSync(file, 'utf8')));
      } catch (err) {
        this.log.error({ err, extension: entry.name }, 'Extension konnte nicht geladen werden');
        this.items.set(entry.name, this.blank(entry.name, extDir, (err as Error).message));
      }
    }
  }

  /** Registriert eine Extension-Definition (auch direkt nutzbar, z. B. in Tests). */
  async register(def: ExtensionDefinition, dir = '(inline)', checked = false) {
    if (!def || typeof def.setup !== 'function') throw new Error('Extension braucht eine setup()-Funktion.');
    if (!NAME_PATTERN.test(def.name ?? '')) throw new Error(`Ungültiger Extension-Name „${def.name}“.`);
    if (this.items.has(def.name)) throw new Error(`Extension „${def.name}“ ist doppelt vorhanden.`);

    const settingsFields = fieldListSchema.parse(def.settings ?? []) as FieldDef[];
    assertValidFieldDefs(settingsFields);
    // Geheime Felder werden nur auf oberster Ebene maskiert – verschachtelt gingen sie im Klartext ans Backend
    if (settingsFields.some((f) => f.fields?.some((sub) => sub.secret))) {
      throw new Error(`Extension „${def.name}“: „secret“ ist nur für Einstellungsfelder der obersten Ebene erlaubt (nicht in Repeatern).`);
    }

    const ext: LoadedExtension = {
      ...this.blank(def.name, dir, null),
      version: String(def.version ?? '0.0.0'),
      title: def.title ?? def.name,
      description: def.description ?? '',
      author: def.author ?? '',
      settingsFields,
      checked,
    };
    const data = checked ? plainResults : <T,>(definition: T): T => definition;
    this.items.set(def.name, ext);
    this.db
      .prepare("INSERT OR IGNORE INTO extensions (name, enabled, settings, updated_at) VALUES (?, 0, '{}', ?)")
      .run(def.name, now());

    const log = this.log.child({ extension: def.name });
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const manager = this;
    const ctx: ExtensionContext = {
      name: def.name,
      db: this.db,
      log,
      on: (event, handler) => push(ext.events, event, handler),
      transform: (event, handler) => push(ext.transforms, event, data(handler)),
      before: (event, handler) => push(ext.guards, event, data(handler)),
      reject: (message) => new HttpError(422, 'REJECTED', String(message).slice(0, 500)),
      post: (url, body, options) =>
        !this.sideEffects
          ? Promise.reject(new Error('Im Probelauf eines Updates verschickt Elysium CMS keine Nachrichten.'))
          : guardedPost(url, {
              body: typeof body === 'string' ? body : JSON.stringify(body),
              headers: { ...(typeof body === 'string' ? {} : { 'content-type': 'application/json' }), ...options?.headers },
              timeoutMs: Math.min(Math.max(options?.timeoutMs ?? 8000, 500), 30_000),
              allowPrivate: this.allowPrivateTargets,
            }),
      get: (url, options) =>
        guardedGet(url, {
          headers: { 'user-agent': 'Elysium CMS', accept: 'text/html,application/xhtml+xml', ...options?.headers },
          timeoutMs: Math.min(Math.max(options?.timeoutMs ?? 8000, 500), 30_000),
          allowPrivate: this.allowPrivateTargets,
          maxBytes: 2 * 1024 * 1024,
        }),
      request: (url, options) => {
        const method = options?.method === 'POST' ? 'POST' : 'GET';
        if (method === 'POST' && !this.sideEffects) return Promise.reject(new Error('Im Probelauf eines Updates verschickt Elysium CMS keine Nachrichten.'));
        const body = options?.body === undefined ? undefined : typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
        return guardedFetch(method, url, {
          body,
          headers: { 'user-agent': 'Elysium CMS', ...(body !== undefined && typeof options?.body !== 'string' ? { 'content-type': 'application/json' } : {}), ...options?.headers },
          timeoutMs: Math.min(Math.max(options?.timeoutMs ?? 30_000, 500), 10 * 60_000),
          // Dienste auf diesem Rechner nur, wenn die Adresse ausdrücklich so lautet (nicht über einen Namen, der dorthin zeigt)
          allowPrivate: this.allowPrivateTargets ? true : options?.allowLoopback && isLoopbackHost(url) ? 'loopback' : false,
          maxBytes: Math.min(Math.max(options?.maxBytes ?? 2 * 1024 * 1024, 1024), 10 * 1024 * 1024),
        });
      },
      registerContentType: (type) => ext.contentTypes.push(this.typeFrom(type, 'element', def.name)),
      registerRecordType: (type) => ext.contentTypes.push(this.typeFrom(type, 'record', def.name)),
      registerBackendModule: (module) => {
        if (!module || !MODULE_KEY.test(module.key ?? '')) throw new Error(`Ungültiger Modul-Schlüssel „${module?.key}“ (Kleinbuchstaben, Ziffern, Bindestriche).`);
        if (typeof module.label !== 'string' || !module.label.trim()) throw new Error(`Modul „${module.key}“ braucht eine Bezeichnung.`);
        if (ext.modules.some((m) => m.key === module.key)) throw new Error(`Modul „${module.key}“ ist doppelt registriert.`);
        if (!module.view && !module.page) throw new Error(`Modul „${module.key}“ braucht eine Ansicht (view) oder eine eigene Seite (page).`);
        if (module.page && !/^\/[A-Za-z0-9._\/-]{1,200}$/.test(module.page)) throw new Error(`Modul „${module.key}“: page muss ein Pfad wie „/ui/index.html“ sein.`);
        ext.modules.push(data(module));
      },
      registerDashboardWidget: (widget) => {
        if (!widget || !MODULE_KEY.test(widget.key ?? '')) throw new Error(`Ungültiger Widget-Schlüssel „${widget?.key}“ (Kleinbuchstaben, Ziffern, Bindestriche).`);
        if (typeof widget.title !== 'string' || !widget.title.trim()) throw new Error(`Widget „${widget.key}“ braucht einen Titel.`);
        if (typeof widget.view !== 'function') throw new Error(`Widget „${widget.key}“ braucht eine view()-Funktion.`);
        if (ext.widgets.some((w) => w.key === widget.key)) throw new Error(`Widget „${widget.key}“ ist doppelt registriert.`);
        ext.widgets.push(data(widget));
      },
      registerEditorAction: (action) => {
        if (!action || !MODULE_KEY.test(action.key ?? '')) throw new Error(`Ungültiger Aktions-Schlüssel „${action?.key}“ (Kleinbuchstaben, Ziffern, Bindestriche).`);
        if (action.target !== 'page' && action.target !== 'element') throw new Error(`Aktion „${action.key}“: target muss „page“ oder „element“ sein.`);
        if (typeof action.label !== 'string' || !action.label.trim()) throw new Error(`Aktion „${action.key}“ braucht eine Bezeichnung.`);
        if (typeof action.run !== 'function') throw new Error(`Aktion „${action.key}“ braucht eine run()-Funktion.`);
        if (ext.editorActions.some((a) => a.key === action.key)) throw new Error(`Aktion „${action.key}“ ist doppelt registriert.`);
        ext.editorActions.push(data(action));
      },
      schedule: (task) => {
        if (!task || !MODULE_KEY.test(task.key ?? '')) throw new Error(`Ungültiger Aufgaben-Schlüssel „${task?.key}“.`);
        if (typeof task.run !== 'function') throw new Error(`Aufgabe „${task.key}“ braucht eine run()-Funktion.`);
        if (ext.tasks.some((t) => t.key === task.key)) throw new Error(`Aufgabe „${task.key}“ ist doppelt registriert.`);
        const everyMinutes = Math.max(1, Math.min(60 * 24 * 7, Math.round(Number(task.everyMinutes) || 60)));
        ext.tasks.push({
          ...task,
          everyMinutes,
          state: { key: task.key, label: String(task.label || task.key), everyMinutes, lastRunAt: null, lastOk: null, lastError: null, running: false },
        });
      },
      serveFiles: (folder) => {
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(folder)) throw new Error(`serveFiles: Ordnername „${folder}“ ist ungültig (ein einzelner Ordner direkt in der Extension).`);
        if (!ext.fileFolders.includes(folder)) ext.fileFolders.push(folder);
      },
      get content(): ContentApi {
        return manager.contentApi(def.name);
      },
      mail: this.mailApi(def.name),
      provideModel: (model) => {
        if (typeof model?.ask !== 'function' || typeof model.access !== 'function' || typeof model.unavailable !== 'function') throw new Error('provideModel: access(), unavailable() und ask() fehlen.');
        ext.aiModel = model;
      },
      registerPermission: (key, label) => {
        const full = `ext.${def.name}.${key}`;
        this.permissions.register({ key: full, label, group: `Extension: ${ext.title}` });
        ext.permissions.push(full);
        return full;
      },
      routes: (plugin) => {
        ext.routePlugins.push(plugin);
      },
      settings: <T>() => this.getSettings(def.name) as T,
    };

    try {
      await within(Promise.resolve(def.setup(checked ? checkedContext(ctx) : ctx)), 'setup()');
    } catch (err) {
      ext.error = (err as Error).message;
      log.error({ err }, 'setup() der Extension fehlgeschlagen');
    }
  }

  async mountRoutes(app: FastifyInstance) {
    for (const ext of this.items.values()) {
      if (ext.error || (ext.routePlugins.length === 0 && ext.fileFolders.length === 0)) continue;
      await app.register(
        async (scope) => {
          scope.addHook('onRequest', async () => {
            if (!this.isEnabled(ext.name)) throw notFound('Diese Extension ist nicht aktiv.');
          });
          // Eigene Backend-Seiten werden im Backend eingebettet → dafür (und nur hier) Einbetten vom selben Ursprung erlauben
          scope.addHook('onSend', async (_req, reply) => {
            const csp = reply.getHeader('content-security-policy');
            if (typeof csp === 'string') reply.header('content-security-policy', csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
          });
          // Ein Fehler in den Routen einer Extension (z. B. zweimal dieselbe Adresse) legt nur sie still, nicht den Server
          try {
            // Zusammen, nicht je Aufruf: Fastify zählt die Zeit für alle
            const until = Date.now() + ROUTES_LIMIT_MS;
            for (const plugin of ext.routePlugins) {
              const helpers: ExtensionRouteHelpers = { guard, pageAllowed: (req, pageId) => this.pageAccess(req, pageId), deliveryAccess: (req) => this.deliveryAccess(req) };
              const args = ext.checked ? checkedApp(scope, helpers) : ([scope, helpers] as const);
              await within(Promise.resolve(plugin(...args)), 'routes()', Math.max(0, until - Date.now()));
            }
          } catch (err) {
            ext.error = (err as Error).message;
            this.log.error({ err, extension: ext.name }, 'Routen der Extension konnten nicht angelegt werden');
          }
          for (const folder of ext.fileFolders) this.mountFiles(scope, ext, folder);
        },
        { prefix: `/api/ext/${ext.name}` },
      );
    }
  }

  /** Seitenbereiche prüfen – wird vom Kontext gesetzt, sobald der Seitenbaum bereitsteht. Ohne Prüfer: nichts freigeben. */
  private pageAccess: (req: FastifyRequest, pageId: number) => boolean = () => false;
  setPageAccess(fn: (req: FastifyRequest, pageId: number) => boolean) {
    this.pageAccess = fn;
  }

  /** Lesezugriff wie bei der Delivery-API – wird vom Kontext gesetzt. Ohne Prüfer: nichts freigeben. */
  private deliveryAccess: (req: FastifyRequest) => boolean = () => false;
  setDeliveryAccess(fn: (req: FastifyRequest) => boolean) {
    this.deliveryAccess = fn;
  }

  /** Liefert Dateien aus extensions/<name>/<folder>/ – nur für Angemeldete, nie außerhalb dieses Ordners. */
  private mountFiles(scope: FastifyInstance, ext: LoadedExtension, folder: string) {
    const root = path.resolve(ext.dir, folder);
    scope.get(`/${folder}/*`, { preHandler: guard() }, async (req, reply) => {
      const rel = (req.params as { '*': string })['*'] || 'index.html';
      const file = path.resolve(root, rel);
      const type = FILE_TYPES[path.extname(file).slice(1).toLowerCase()];
      if (!file.startsWith(root + path.sep) || !type || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw notFound('Datei nicht gefunden.');
      return reply.type(type).header('Cache-Control', 'no-cache').send(fs.readFileSync(file));
    });
  }

  private typeFrom(type: ExtensionContentType, kind: 'element' | 'record', source: string): ContentTypeDef {
    if (!TYPE_KEY_PATTERN.test(type?.key ?? '')) throw new Error(`Ungültiger Inhaltstyp-Schlüssel „${type?.key}“.`);
    const fields = fieldListSchema.parse(type.fields) as FieldDef[];
    assertValidFieldDefs(fields);
    return {
      key: type.key,
      name: type.name,
      description: type.description ?? '',
      icon: type.icon ?? (kind === 'record' ? 'Database' : 'PuzzlePiece'),
      group: type.group ?? 'Extensions',
      fields,
      kind,
      source,
      readOnly: true,
      // Datensätze, die die Extension in ihrem eigenen Bereich zeigt, stehen nicht zusätzlich unter „Datensätze“
      ...(kind === 'record' && type.menu === false ? { menu: false as const } : {}),
      ...(kind === 'record' && type.delivery === 'pages' ? { delivery: 'pages' as const } : {}),
    };
  }

  // ---------------------------------------------------------------- Inhalte-Schnittstelle
  private contentFactory: ((caller: string | null) => ContentApi) | null = null;
  /** Wird vom Kontext gesetzt, sobald die Dienste bereitstehen. `caller`: die Extension, die schreibt (ihre eigenen Prüfungen und Hooks laufen dabei nicht). */
  setContentApi(factory: (caller: string | null) => ContentApi) {
    this.contentFactory = factory;
  }
  contentApi(caller: string | null = null): ContentApi {
    if (!this.contentFactory) throw new Error('ctx.content steht erst zur Laufzeit bereit (in Hooks, Routen, Modulen) – nicht direkt in setup().');
    return this.contentFactory(caller);
  }

  // ---------------------------------------------------------------- Mails
  private mail: { service: MailService; defaultLanguage: () => string } | null = null;
  /** Zeitpunkte der Mails je Extension in der letzten Stunde – nur im Speicher, ein Neustart beginnt von vorn */
  private readonly mailLog = new Map<string, number[]>();
  /** Wird vom Kontext gesetzt, sobald der Mail-Versand bereitsteht */
  setMail(service: MailService, defaultLanguage: () => string) {
    this.mail = { service, defaultLanguage };
  }

  /** `ctx.mail` einer Extension: prüft alles, was von ihr kommt, bevor der Kern sendet */
  private mailApi(name: string): ExtensionMail {
    const deps = () => {
      if (!this.mail) throw new Error('ctx.mail steht noch nicht bereit.');
      return this.mail;
    };
    /** Standardsprache der Website, falls es eine Mail-Sprache ist – sonst Englisch */
    const siteLang = () => mailLangOf(deps().defaultLanguage(), 'en');
    const address = (v: unknown) => {
      // Nur eine einzelne Adresse: keine Leer- oder Steuerzeichen (sonst ließe sich ein Mail-Kopf anhängen), keine Liste
      if (typeof v !== 'string' || /[\s\x00-\x1f\x7f,;]/.test(v)) return null;
      const parsed = emailSchema.safeParse(v);
      return parsed.success ? parsed.data : null;
    };
    return {
      available: () => this.sideEffects && deps().service.available(),
      lang: (email) => {
        const row = typeof email === 'string' ? (this.db.prepare('SELECT ui_language FROM users WHERE lower(email) = ?').get(email.trim().toLowerCase()) as { ui_language: string | null } | undefined) : undefined;
        return row ? mailLangOf(row.ui_language, siteLang()) : siteLang();
      },
      adminUrl: (path) => {
        if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('ctx.mail.adminUrl: Der Pfad muss mit „/“ beginnen.');
        const base = deps().service.baseUrl();
        return base ? `${base}/admin${path}` : null;
      },
      send: async (m) => {
        const { service } = deps();
        const list: unknown[] = Array.isArray(m?.to) ? m.to : [m?.to];
        if (list.length < 1 || list.length > MAIL_MAX_RECIPIENTS) throw new Error(`ctx.mail.send: 1 bis ${MAIL_MAX_RECIPIENTS} Empfänger.`);
        const to = list.map(address);
        if (to.some((a) => !a)) throw new Error('ctx.mail.send: Ungültige Empfänger-Adresse.');
        if (typeof m.subject !== 'string' || !m.subject.trim()) throw new Error('ctx.mail.send: Betreff fehlt.');
        if (typeof m.text !== 'string') throw new Error('ctx.mail.send: Text fehlt.');
        const replyTo = m.replyTo === undefined ? undefined : address(m.replyTo);
        if (replyTo === null) throw new Error('ctx.mail.send: Ungültige Antwort-Adresse.');
        if (m.link !== undefined) {
          let protocol = '';
          try {
            protocol = new URL(String(m.link?.url)).protocol;
          } catch {
            // keine absolute Adresse – unten abgelehnt
          }
          if (protocol !== 'http:' && protocol !== 'https:') throw new Error('ctx.mail.send: Der Link muss mit http:// oder https:// beginnen.');
          if (typeof m.link.label !== 'string' || !m.link.label.trim()) throw new Error('ctx.mail.send: Der Link braucht eine Beschriftung.');
        }
        const mail = extensionMail({
          lang: mailLangOf(m.lang ?? null, siteLang()),
          to: to.join(', '),
          subject: m.subject,
          text: m.text,
          ...(m.link ? { link: { url: m.link.url, label: m.link.label } } : {}),
        });

        // Limit: Der Zeitpunkt wird vor dem Senden vermerkt, damit gleichzeitige Aufrufe es nicht überholen
        const now = Date.now();
        const recent = (this.mailLog.get(name) ?? []).filter((ts) => now - ts < MAIL_WINDOW_MS);
        if (recent.length >= MAIL_LIMIT) {
          this.mailLog.set(name, recent);
          throw new MailError('Zu viele Mails in kurzer Zeit – höchstens 60 pro Stunde.');
        }
        recent.push(now);
        this.mailLog.set(name, recent);
        try {
          await service.send({ ...mail, ...(replyTo ? { replyTo } : {}) });
        } catch (err) {
          // Zählt nur nicht, wenn der Kern vor dem Senden abgelehnt hat (ausgeschaltet, nicht eingerichtet, Probelauf).
          // Ein Fehler beim Mail-Server zählt: Sonst bremste nichts eine Extension, die es immer wieder versucht.
          if (err instanceof MailError && err.refused) {
            const log = this.mailLog.get(name);
            const i = log?.indexOf(now) ?? -1;
            if (i !== -1) log!.splice(i, 1);
          }
          throw err;
        }
      },
    };
  }

  // ---------------------------------------------------------------- Vorher-Ereignisse
  /**
   * Ruft die Vorher-Handler aktiver Extensions der Reihe nach auf. Ein `ctx.reject(…)` bricht ab (der Fehler geht
   * an den Benutzer). Andere Fehler – also Programmierfehler in einer Extension – werden protokolliert und
   * blockieren die Redaktion nicht. Geben Handler Daten zurück, ersetzen diese `payload.data`.
   */
  async runBefore<K extends keyof ExtensionGuards>(event: K, payload: ExtensionGuards[K]['payload']): Promise<ExtensionGuards[K]['payload']> {
    let current = payload;
    for (const ext of this.items.values()) {
      if (!this.isEnabled(ext.name)) continue;
      for (const handler of ext.guards.get(event) ?? []) {
        try {
          const result = await handler(current);
          if (result && typeof result === 'object' && !Array.isArray(result) && 'data' in (current as object)) {
            current = { ...current, data: result as Record<string, unknown> };
          }
        } catch (err) {
          if (err instanceof HttpError) throw err;
          this.log.error({ err, extension: ext.name, event }, 'Vorher-Ereignis der Extension fehlgeschlagen');
        }
      }
    }
    return current;
  }
  /**
   * Dieselben Vorher-Handler für die (synchrone) Inhalte-Schnittstelle `ctx.content` – dort wird in Transaktionen
   * geschrieben, auf die nicht gewartet werden kann. Antwortet ein Handler erst später (Promise), lässt sich sein
   * Urteil nicht abwarten: Dann wird nicht gespeichert (lieber abgelehnt als ungeprüft).
   * `skip`: die Extension, die gerade schreibt – ihre eigenen Prüfungen laufen nicht (sonst riefe eine Prüfung, die
   * selbst schreibt, sich endlos auf).
   */
  runBeforeSync<K extends keyof ExtensionGuards>(event: K, payload: ExtensionGuards[K]['payload'], skip?: string | null): ExtensionGuards[K]['payload'] {
    let current = payload;
    for (const ext of this.items.values()) {
      if (!this.isEnabled(ext.name) || ext.name === skip) continue;
      for (const handler of ext.guards.get(event) ?? []) {
        let result: unknown;
        try {
          result = handler(current);
        } catch (err) {
          if (err instanceof HttpError) throw err;
          this.log.error({ err, extension: ext.name, event }, 'Vorher-Ereignis der Extension fehlgeschlagen');
          continue;
        }
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
          Promise.resolve(result).catch((err: unknown) => {
            if (!(err instanceof HttpError)) this.log.error({ err, extension: ext.name, event }, 'Vorher-Ereignis der Extension fehlgeschlagen');
          });
          throw new HttpError(
            422,
            'REJECTED',
            `Das lässt sich hier nicht speichern: Die Extension „${ext.title}“ prüft Inhalte beim Speichern so, dass das nur im Backend geht. Bitte im Editor speichern.`,
          );
        }
        if (result && typeof result === 'object' && !Array.isArray(result) && 'data' in (current as object)) {
          current = { ...current, data: result as Record<string, unknown> };
        }
      }
    }
    return current;
  }
  /** Gesendete Daten eines Elements vor der Prüfung an Extensions geben (Felder aus älteren Versionen übernehmen) */
  elementInput(type: string, data: unknown, skip?: string | null): unknown {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
    return this.runBeforeSync('element:input', { type, data: data as Record<string, unknown> }, skip).data;
  }
  hasGuards(event: keyof ExtensionGuards): boolean {
    return [...this.items.values()].some((e) => this.isEnabled(e.name) && (e.guards.get(event)?.length ?? 0) > 0);
  }

  // ---------------------------------------------------------------- Backend-Module
  modules(): { extension: string; extensionTitle: string; module: BackendModule }[] {
    return [...this.items.values()]
      .filter((e) => this.isEnabled(e.name))
      .flatMap((e) => e.modules.map((module) => ({ extension: e.name, extensionTitle: e.title, module })));
  }
  /** Widgets für die Übersicht (nur eingeschaltete Extensions) */
  dashboardWidgets(): { extension: string; extensionTitle: string; widget: DashboardWidget }[] {
    return [...this.items.values()].filter((e) => this.isEnabled(e.name)).flatMap((e) => e.widgets.map((widget) => ({ extension: e.name, extensionTitle: e.title, widget })));
  }
  /** Aktionen im Seiten-Editor (nur eingeschaltete Extensions) */
  editorActions(): { extension: string; action: EditorAction }[] {
    return [...this.items.values()].filter((e) => this.isEnabled(e.name)).flatMap((e) => e.editorActions.map((action) => ({ extension: e.name, action })));
  }
  module(extension: string, key: string): BackendModule | null {
    return this.modules().find((m) => m.extension === extension && m.module.key === key)?.module ?? null;
  }

  /** Zugang zur KI, den eine eingeschaltete Extension anbietet */
  aiModel(): AiModel | null {
    return [...this.items.values()].find((e) => e.aiModel && this.isEnabled(e.name))?.aiModel ?? null;
  }

  // ---------------------------------------------------------------- Regelmäßige Aufgaben
  private timers: NodeJS.Timeout[] = [];
  /** Startet die Zeitgeber (einmal, nach dem Laden aller Extensions). Aufgaben ausgeschalteter Extensions werden übersprungen. */
  startScheduler() {
    this.stopScheduler();
    for (const ext of this.items.values()) {
      for (const task of ext.tasks) {
        const timer = setInterval(() => void this.runTask(ext.name, task.key, true), task.everyMinutes * 60_000);
        timer.unref(); // hält den Prozess nicht am Leben
        this.timers.push(timer);
      }
    }
  }
  stopScheduler() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }
  /** Führt eine Aufgabe aus (zeitgesteuert oder per Knopf). Fehler werden festgehalten, nie geworfen. */
  async runTask(extension: string, key: string, scheduled = false): Promise<TaskState | null> {
    const ext = this.items.get(extension);
    const task = ext?.tasks.find((t) => t.key === key);
    if (!ext || !task) return null;
    if (!this.isEnabled(extension) || task.state.running) return scheduled ? task.state : { ...task.state };
    task.state.running = true;
    try {
      await task.run();
      task.state.lastOk = true;
      task.state.lastError = null;
    } catch (err) {
      task.state.lastOk = false;
      task.state.lastError = String((err as Error)?.message ?? err).slice(0, 300);
      this.log.error({ err, extension, task: key }, 'Aufgabe der Extension fehlgeschlagen');
    } finally {
      task.state.running = false;
      task.state.lastRunAt = now();
    }
    return { ...task.state };
  }

  /** Eingeschaltete Extensions, die nicht laden (für den Probelauf eines Updates) */
  failures(): { name: string; error: string }[] {
    return [...this.items.values()].filter((e) => e.error && this.enabled.has(e.name)).map((e) => ({ name: e.name, error: e.error! }));
  }

  isEnabled(name: string) {
    const ext = this.items.get(name);
    return !!ext && !ext.error && this.enabled.has(name);
  }

  has(name: string) {
    return this.items.has(name);
  }

  /** Ordner einer geladenen Extension (null bei direkt registrierten, z. B. in Tests) */
  dirOf(name: string): string | null {
    const dir = this.items.get(name)?.dir;
    return dir && path.isAbsolute(dir) ? dir : null;
  }

  /**
   * Nimmt eine Extension sofort außer Betrieb: Hooks, Inhaltstypen, Bereiche und Aufgaben entfallen, ihre Routen
   * antworten mit 404 (sie bleiben bis zum nächsten Start eingehängt, prüfen aber bei jeder Anfrage den Zustand).
   */
  forget(name: string) {
    this.items.delete(name);
    this.enabled.delete(name);
    this.db.prepare('DELETE FROM extensions WHERE name = ?').run(name);
  }

  /** Wie viele Inhalte Typen dieser Extension verwenden (für die Rückfrage vor dem Deinstallieren) */
  usage(name: string): { elements: number; records: number } {
    const keys = (this.items.get(name)?.contentTypes ?? []).map((t) => t.key);
    if (keys.length === 0) return { elements: 0, records: 0 };
    const marks = keys.map(() => '?').join(',');
    const count = (table: string) => (this.db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE type_key IN (${marks})`).get(...keys) as { c: number }).c;
    return { elements: count('content_elements'), records: count('records') };
  }

  setEnabled(name: string, enabled: boolean) {
    if (!this.items.has(name)) throw notFound('Extension nicht gefunden.');
    this.db.prepare('UPDATE extensions SET enabled = ?, updated_at = ? WHERE name = ?').run(enabled ? 1 : 0, now(), name);
    if (enabled) this.enabled.add(name);
    else this.enabled.delete(name);
  }

  getSettings(name: string): Record<string, unknown> {
    const row = this.db.prepare('SELECT settings FROM extensions WHERE name = ?').get(name) as
      | { settings: string }
      | undefined;
    return parseJson<Record<string, unknown>>(row?.settings, {});
  }

  saveSettings(name: string, values: unknown, ctx: ValueContext) {
    const ext = this.items.get(name);
    if (!ext) throw notFound('Extension nicht gefunden.');
    const normalized = normalizeData(ext.settingsFields, values, ctx);
    this.db
      .prepare('UPDATE extensions SET settings = ?, updated_at = ? WHERE name = ?')
      .run(JSON.stringify(normalized), now(), name);
    return normalized;
  }

  /** Feuert ein Ereignis an alle aktiven Extensions. Fehler werden geloggt, nie geworfen. */
  private readonly listeners: ((event: string, payload: unknown) => void)[] = [];
  /** Alle Ereignisse mithören – unabhängig von Extensions (z. B. für Webhooks) */
  onAny(listener: (event: string, payload: unknown) => void) {
    this.listeners.push(listener);
  }

  /** `skip`: Extension, deren eigene Hooks nicht laufen (sie hat selbst über `ctx.content` geschrieben – sonst Endlosschleifen) */
  async emit<K extends keyof ExtensionEvents>(event: K, payload: ExtensionEvents[K], skip?: string | null): Promise<void> {
    for (const listener of this.listeners) {
      try {
        listener(event, payload);
      } catch (err) {
        this.log.error({ err, event }, 'Ereignis konnte nicht weitergegeben werden');
      }
    }
    for (const ext of this.items.values()) {
      if (!this.isEnabled(ext.name) || ext.name === skip) continue;
      for (const handler of ext.events.get(event) ?? []) {
        try {
          await handler(payload);
        } catch (err) {
          this.log.error({ err, extension: ext.name, event }, 'Extension-Hook fehlgeschlagen');
        }
      }
    }
  }

  async applyTransform<K extends keyof ExtensionTransforms>(
    event: K,
    value: ExtensionTransforms[K]['value'],
    context: ExtensionTransforms[K]['context'],
  ): Promise<ExtensionTransforms[K]['value']> {
    let current = value;
    for (const ext of this.items.values()) {
      if (!this.isEnabled(ext.name)) continue;
      for (const handler of ext.transforms.get(event) ?? []) {
        try {
          const next = await handler(current, context);
          if (next && typeof next === 'object') current = next as typeof current;
        } catch (err) {
          this.log.error({ err, extension: ext.name, event }, 'Extension-Transform fehlgeschlagen');
        }
      }
    }
    return current;
  }

  contentTypes(): ContentTypeDef[] {
    return [...this.items.values()].filter((e) => this.isEnabled(e.name)).flatMap((e) => e.contentTypes);
  }

  list() {
    return [...this.items.values()].map((e) => ({
      name: e.name,
      title: e.title,
      version: e.version,
      description: e.description,
      author: e.author,
      enabled: this.enabled.has(e.name) && !e.error,
      error: e.error,
      settingsFields: e.settingsFields,
      contentTypes: e.contentTypes.map((t) => ({ key: t.key, name: t.name })),
      permissions: e.permissions,
      events: [...e.events.keys(), ...e.transforms.keys(), ...e.guards.keys()],
      hasRoutes: e.routePlugins.length > 0,
      modules: e.modules.map((m) => ({ key: m.key, label: m.label })),
      tasks: e.tasks.map((t) => ({ ...t.state })),
      usage: this.usage(e.name),
    }));
  }

  private blank(name: string, dir: string, error: string | null): LoadedExtension {
    return {
      name,
      version: '?',
      title: name,
      description: '',
      author: '',
      dir,
      settingsFields: [],
      error,
      events: new Map(),
      transforms: new Map(),
      contentTypes: [],
      permissions: [],
      routePlugins: [],
      guards: new Map(),
      modules: [],
      editorActions: [],
      widgets: [],
      tasks: [],
      fileFolders: [],
      aiModel: null,
      checked: false,
    };
  }
}

function push(map: Map<string, AnyHandler[]>, key: string, handler: AnyHandler) {
  const list = map.get(key) ?? [];
  list.push(handler);
  map.set(key, list);
}
