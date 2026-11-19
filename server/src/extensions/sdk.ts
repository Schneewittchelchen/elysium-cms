/**
 * Öffentliche API für Extensions.
 *
 *   import { defineExtension } from '@mediend/server/extension';
 *
 *   export default defineExtension({
 *     name: 'my-extension',
 *     version: '1.0.0',
 *     setup(ctx) {
 *       ctx.on('page:afterPublish', ({ page }) => ctx.log.info(`${page.title} ist live`));
 *     },
 *   });
 *
 * Wichtig: `setup` läuft beim Serverstart für jede gefundene Extension – auch wenn sie
 * deaktiviert ist. Registriere dort nur Hooks, Routen und Typen; alles davon wird zur
 * Laufzeit nur ausgeführt, wenn die Extension im Backend aktiviert ist.
 */
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import type { FieldDef } from '../content/fields';
import type { DB } from '../db/connection';
import type { DeliveryPage, ElementRecord, MediaRecord, PageRecord } from '../core/types';

export type { FieldDef, DeliveryPage, ElementRecord, MediaRecord, PageRecord };

export interface ExtensionEvents {
  'page:afterCreate': { page: PageRecord; userId: number | null };
  'page:afterUpdate': { page: PageRecord; userId: number | null };
  'page:afterPublish': { page: PageRecord; path: string; userId: number | null };
  'page:afterUnpublish': { page: PageRecord; path: string; userId: number | null };
  'page:afterMove': { page: PageRecord; userId: number | null };
  'page:afterDelete': { page: PageRecord; userId: number | null };
  'element:afterSave': { element: ElementRecord; userId: number | null };
  'element:afterDelete': { element: ElementRecord; userId: number | null };
  'media:afterUpload': { media: MediaRecord; userId: number | null };
}

export interface ExtensionTransforms {
  /** Wird auf jede ausgelieferte Seite angewendet, bevor sie als JSON rausgeht. */
  'delivery:page': { value: DeliveryPage; context: { preview: boolean } };
}

export interface ExtensionRouteHelpers {
  /** preHandler, der Anmeldung und Berechtigungen verlangt. */
  guard(...permissions: string[]): (req: FastifyRequest) => Promise<void>;
  /**
   * Darf der angemeldete Benutzer diese Seite sehen? Berücksichtigt Seitenbereiche (Rollen, die auf Teilbäume
   * beschränkt sind). Eigene Routen, die Seiten auflisten, sollten damit filtern.
   */
  pageAllowed(req: FastifyRequest, pageId: number): boolean;
}

export interface ExtensionContentType {
  key: string;
  name: string;
  description?: string;
  icon?: string;
  /** Gruppe im Element-Dialog, z. B. „Text“ */
  group?: string;
  fields: FieldDef[];
}

export interface ExtensionContext {
  readonly name: string;
  readonly db: DB;
  readonly log: FastifyBaseLogger;
  on<K extends keyof ExtensionEvents>(event: K, handler: (payload: ExtensionEvents[K]) => void | Promise<void>): void;
  transform<K extends keyof ExtensionTransforms>(
    event: K,
    handler: (
      value: ExtensionTransforms[K]['value'],
      context: ExtensionTransforms[K]['context'],
    ) => ExtensionTransforms[K]['value'] | Promise<ExtensionTransforms[K]['value']>,
  ): void;
  /** Inhaltstyp aus Code registrieren (im Backend schreibgeschützt). */
  registerContentType(def: ExtensionContentType): void;
  /** Eigene Berechtigung; der Schlüssel wird zu `ext.<name>.<key>`. Gibt den vollen Schlüssel zurück. */
  registerPermission(key: string, label: string): string;
  /** Routen unter `/api/ext/<name>/…` registrieren. */
  routes(plugin: (app: FastifyInstance, helpers: ExtensionRouteHelpers) => void | Promise<void>): void;
  /** Aktuelle, im Backend gepflegte Einstellungen dieser Extension. */
  settings<T = Record<string, unknown>>(): T;
}

export interface ExtensionDefinition {
  /** Kleinbuchstaben, Ziffern, Bindestriche. */
  name: string;
  version: string;
  title?: string;
  description?: string;
  author?: string;
  /** Einstellungsfelder, die das Backend automatisch als Formular anzeigt. */
  settings?: FieldDef[];
  setup(ctx: ExtensionContext): void | Promise<void>;
}

export function defineExtension(def: ExtensionDefinition): ExtensionDefinition {
  return def;
}
