import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { assertValidFieldDefs, fieldListSchema, normalizeData, type FieldDef, type ValueContext } from '../content/fields';
import type { PermissionRegistry } from '../auth/permissions';
import { guard } from '../auth/guard';
import { notFound } from '../lib/errors';
import type { ContentTypeDef } from '../core/types';
import type {
  ExtensionContext,
  ExtensionDefinition,
  ExtensionEvents,
  ExtensionRouteHelpers,
  ExtensionTransforms,
} from './sdk';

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
}

const NAME_PATTERN = /^[a-z][a-z0-9-]{1,40}$/;
const TYPE_KEY_PATTERN = /^[a-z][a-z0-9-]{1,49}$/;

export class ExtensionManager {
  private readonly items = new Map<string, LoadedExtension>();
  private readonly enabled = new Set<string>();

  constructor(
    private readonly db: DB,
    private readonly log: FastifyBaseLogger,
    private readonly permissions: PermissionRegistry,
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
        const mod = (await import(pathToFileURL(file).href)) as { default?: ExtensionDefinition };
        if (!mod.default) throw new Error('Kein default export (defineExtension({...})) gefunden.');
        await this.register(mod.default, extDir);
      } catch (err) {
        this.log.error({ err, extension: entry.name }, 'Extension konnte nicht geladen werden');
        this.items.set(entry.name, this.blank(entry.name, extDir, (err as Error).message));
      }
    }
  }

  /** Registriert eine Extension-Definition (auch direkt nutzbar, z. B. in Tests). */
  async register(def: ExtensionDefinition, dir = '(inline)') {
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
    };
    this.items.set(def.name, ext);
    this.db
      .prepare("INSERT OR IGNORE INTO extensions (name, enabled, settings, updated_at) VALUES (?, 0, '{}', ?)")
      .run(def.name, now());

    const log = this.log.child({ extension: def.name });
    const ctx: ExtensionContext = {
      name: def.name,
      db: this.db,
      log,
      on: (event, handler) => push(ext.events, event, handler),
      transform: (event, handler) => push(ext.transforms, event, handler),
      registerContentType: (type) => {
        if (!TYPE_KEY_PATTERN.test(type.key)) throw new Error(`Ungültiger Inhaltstyp-Schlüssel „${type.key}“.`);
        const fields = fieldListSchema.parse(type.fields) as FieldDef[];
        assertValidFieldDefs(fields);
        ext.contentTypes.push({
          key: type.key,
          name: type.name,
          description: type.description ?? '',
          icon: type.icon ?? 'PuzzlePiece',
          group: type.group ?? 'Extensions',
          fields,
          kind: 'element',
          source: def.name,
          readOnly: true,
        });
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
      await def.setup(ctx);
    } catch (err) {
      ext.error = (err as Error).message;
      log.error({ err }, 'setup() der Extension fehlgeschlagen');
    }
  }

  async mountRoutes(app: FastifyInstance) {
    for (const ext of this.items.values()) {
      if (ext.error || ext.routePlugins.length === 0) continue;
      await app.register(
        async (scope) => {
          scope.addHook('onRequest', async () => {
            if (!this.isEnabled(ext.name)) throw notFound('Diese Extension ist nicht aktiv.');
          });
          for (const plugin of ext.routePlugins) await plugin(scope, { guard, pageAllowed: (req, pageId) => this.pageAccess(req, pageId) });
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

  isEnabled(name: string) {
    const ext = this.items.get(name);
    return !!ext && !ext.error && this.enabled.has(name);
  }

  has(name: string) {
    return this.items.has(name);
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
  async emit<K extends keyof ExtensionEvents>(event: K, payload: ExtensionEvents[K]): Promise<void> {
    for (const ext of this.items.values()) {
      if (!this.isEnabled(ext.name)) continue;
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
      events: [...e.events.keys(), ...e.transforms.keys()],
      hasRoutes: e.routePlugins.length > 0,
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
    };
  }
}

function push(map: Map<string, AnyHandler[]>, key: string, handler: AnyHandler) {
  const list = map.get(key) ?? [];
  list.push(handler);
  map.set(key, list);
}
