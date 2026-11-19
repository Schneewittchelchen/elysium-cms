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
import type { DeliveryNavItem, DeliveryPage, ElementRecord, MediaRecord, PageRecord } from '../core/types';
import type { RecordItem } from '../content/records';

export type { FieldDef, DeliveryNavItem, DeliveryPage, ElementRecord, MediaRecord, PageRecord, RecordItem };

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
  /** Der Navigationsbaum (eigenständig abgerufen oder in eine Seite eingebettet). */
  'delivery:navigation': { value: DeliveryNavItem[]; context: { preview: boolean } };
}

/**
 * Vorher-Ereignisse: laufen, BEVOR etwas gespeichert, veröffentlicht oder gelöscht wird.
 *  - Ablehnen:  `throw ctx.reject('Bitte erst einen Alt-Text pflegen.')` – der Redakteur sieht die Meldung.
 *  - Verändern: bei „…:beforeSave“ die (geänderten) Daten zurückgeben; sie werden danach erneut geprüft.
 */
export interface ExtensionGuards {
  'element:beforeSave': { payload: { pageId: number; type: string; data: Record<string, unknown>; element: ElementRecord | null; userId: number | null }; result: Record<string, unknown> | void };
  'record:beforeSave': { payload: { type: string; data: Record<string, unknown>; record: RecordItem | null; userId: number | null }; result: Record<string, unknown> | void };
  'page:beforePublish': { payload: { page: PageRecord; userId: number | null }; result: void };
  'page:beforeDelete': { payload: { page: PageRecord; userId: number | null }; result: void };
}

// ---------------------------------------------------------------- Eigene Bereiche im Backend

/** Wer das Modul gerade benutzt */
export interface ModuleUser {
  id: number;
  name: string;
  email: string;
  can(permission: string): boolean;
}

/** Bausteine einer Modul-Ansicht – das Backend stellt sie im eigenen Design dar, ganz ohne Frontend-Code. */
export type ModuleBlock =
  | { type: 'stats'; items: { label: string; value: string | number; hint?: string }[] }
  | { type: 'text'; text: string; tone?: 'info' | 'success' | 'warning' }
  | {
      type: 'table';
      title?: string;
      columns: { key: string; label: string }[];
      /** Jede Zeile braucht eine eindeutige `id`; die übrigen Schlüssel passen zu `columns`. */
      rows: ({ id: string | number } & Record<string, unknown>)[];
      /** Knöpfe pro Zeile – rufen `actions[action]` mit `row = id` auf */
      rowActions?: { action: string; label: string; danger?: boolean; confirm?: string }[];
      empty?: string;
    }
  | { type: 'form'; title?: string; action: string; submitLabel?: string; fields: FieldDef[]; values?: Record<string, unknown> }
  | { type: 'actions'; items: { action: string; label: string; primary?: boolean; danger?: boolean; confirm?: string }[] };

export interface ModuleView {
  title?: string;
  description?: string;
  blocks: ModuleBlock[];
}

export interface ModuleContext {
  user: ModuleUser;
}
export interface ModuleActionContext extends ModuleContext {
  /** Formularwerte – bereits gegen die Felder des Formulars geprüft */
  values: Record<string, unknown>;
  /** `id` der Tabellenzeile, wenn der Knopf in einer Zeile gedrückt wurde */
  row: string | null;
}

export interface BackendModule {
  /** Kleinbuchstaben, Ziffern, Bindestriche – Teil der Adresse /admin/ext/<extension>/<key> */
  key: string;
  /** Text des Menüpunkts */
  label: string;
  /** Name eines Phosphor-Icons ohne „Ph“, z. B. „Envelope“ */
  icon?: string;
  /** Wer das Modul sehen darf (z. B. Rückgabe von `registerPermission`). Ohne: alle Angemeldeten. */
  permission?: string;
  /** Variante 1 – Ansicht aus Bausteinen (Kennzahlen, Tabellen, Formulare, Knöpfe) */
  view?(ctx: ModuleContext): ModuleView | Promise<ModuleView>;
  /** Was die Knöpfe und Formulare der Ansicht auslösen. Rückgabe: Meldung für den Benutzer. */
  actions?: Record<string, (ctx: ModuleActionContext) => { message?: string } | void | Promise<{ message?: string } | void>>;
  /**
   * Variante 2 – eine komplett eigene Seite: Pfad unterhalb von /api/ext/<extension>/ (z. B. „/ui/index.html“,
   * ausgeliefert über `serveFiles` oder eine eigene Route). Sie wird im Backend eingebettet.
   */
  page?: string;
}

/** Regelmäßige Aufgabe – läuft nur, solange die Extension eingeschaltet ist. */
export interface ScheduledTask {
  key: string;
  label: string;
  /** Abstand in Minuten (mindestens 1) */
  everyMinutes: number;
  run(): void | Promise<void>;
}

/** Inhalte lesen und schreiben – mit denselben Prüfungen wie das Backend (statt roh über `ctx.db`). */
export interface ContentApi {
  pages: {
    list(): PageRecord[];
    get(id: number): PageRecord | null;
    /** Öffentlicher Pfad, z. B. „/produkte/alpha“ */
    path(id: number): string | null;
  };
  elements: {
    forPage(pageId: number): ElementRecord[];
  };
  /** Datensätze – ideal als eigene Datenablage einer Extension (Typ mit `registerRecordType` anlegen) */
  records: {
    list(type: string): RecordItem[];
    get(id: number): RecordItem | null;
    create(type: string, data: Record<string, unknown>, opts?: { publish?: boolean; userId?: number | null }): RecordItem;
    update(id: number, data: Record<string, unknown>, opts?: { publish?: boolean; userId?: number | null }): RecordItem;
    publish(id: number, userId?: number | null): RecordItem;
    unpublish(id: number): RecordItem;
    delete(id: number): void;
  };
  media: {
    get(id: number): MediaRecord | null;
  };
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
  /**
   * Vorher-Ereignis: vor dem Speichern/Veröffentlichen/Löschen eingreifen (siehe ExtensionGuards).
   * Mit `throw ctx.reject('…')` ablehnen; bei „…:beforeSave“ lassen sich die Daten verändert zurückgeben.
   */
  before<K extends keyof ExtensionGuards>(
    event: K,
    handler: (payload: ExtensionGuards[K]['payload']) => ExtensionGuards[K]['result'] | Promise<ExtensionGuards[K]['result']>,
  ): void;
  /** Erzeugt den Fehler, mit dem ein Vorher-Ereignis oder eine Modul-Aktion ablehnt: `throw ctx.reject('Grund')`. */
  reject(message: string): Error;
  /** Inhaltstyp aus Code registrieren (im Backend schreibgeschützt). */
  registerContentType(def: ExtensionContentType): void;
  /** Datensatz-Typ (Sammlung) aus Code registrieren – z. B. als eigene Datenablage. Erscheint unter „Datensätze“. */
  registerRecordType(def: ExtensionContentType): void;
  /** Eigener Bereich im Backend: Menüpunkt mit einer Ansicht aus Bausteinen oder einer eigenen Seite. */
  registerBackendModule(module: BackendModule): void;
  /** Regelmäßige Aufgabe einrichten (läuft nur, solange die Extension eingeschaltet ist). */
  schedule(task: ScheduledTask): void;
  /**
   * Dateien eines Unterordners der Extension ausliefern: `serveFiles('ui')` macht extensions/<name>/ui/…
   * unter /api/ext/<name>/ui/… abrufbar (nur für Angemeldete) – z. B. für eine eigene Backend-Seite.
   */
  serveFiles(folder: string): void;
  /** Inhalte lesen und schreiben (Seiten, Elemente, Datensätze, Medien). */
  readonly content: ContentApi;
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
