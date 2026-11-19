import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config';
import type { DB } from '../db/connection';
import { now } from '../db/connection';
import { SettingsService } from './settings';
import { PermissionRegistry } from '../auth/permissions';
import { ExtensionManager } from '../extensions/manager';
import { ContentTypeService } from '../content/content-types';
import { PageService } from '../content/pages';
import { ElementService } from '../content/elements';
import { MediaService } from '../content/media';
import { DeliveryService } from '../content/delivery';
import { TranslationService } from '../content/translations';
import { RedirectService } from '../content/redirects';
import { VersionService } from '../content/versions';
import { RecordService } from '../content/records';
import { normalizeData, type ValueContext } from '../content/fields';
import { notFound } from '../lib/errors';
import { randomToken } from '../lib/crypto';

export interface AppContext {
  db: DB;
  config: AppConfig;
  log: FastifyBaseLogger;
  settings: SettingsService;
  permissions: PermissionRegistry;
  extensions: ExtensionManager;
  contentTypes: ContentTypeService;
  pages: PageService;
  elements: ElementService;
  media: MediaService;
  delivery: DeliveryService;
  translations: TranslationService;
  redirects: RedirectService;
  versions: VersionService;
  records: RecordService;
  values: ValueContext;
  /** Token, der für den Installations-Wizard nötig ist (nur solange nicht installiert). */
  install: { token: string | null };
  audit(req: FastifyRequest | null, action: string, entity: string, entityId: string | number | null, summary: string): void;
}

export function createContext(db: DB, config: AppConfig, log: FastifyBaseLogger): AppContext {
  const settings = new SettingsService(db);
  const permissions = new PermissionRegistry();
  const extensions = new ExtensionManager(db, log, permissions);
  const contentTypes = new ContentTypeService(db, extensions);
  const pages = new PageService(db);
  extensions.setPageAccess((req, pageId) => !!req.auth && pages.exists(pageId) && pages.isWithin(pageId, req.auth.user.pageMounts));
  const elements = new ElementService(db);
  const media = new MediaService(db, config.uploadsDir);
  const translations = new TranslationService(db, pages);
  const versions = new VersionService(db);
  const records = new RecordService(db, (key) => contentTypes.get(key)?.fields ?? null);
  // Bestand/Import: veröffentlichte Seiten ohne Live-Version einfrieren
  if (settings.isInstalled()) versions.ensureLive();
  const delivery = new DeliveryService(pages, elements, media, contentTypes, extensions, settings, translations, versions, records);
  const values: ValueContext = {
    mediaExists: (id) => media.exists(id),
    pageExists: (id) => pages.exists(id),
    typeFields: (key) => contentTypes.get(key)?.fields ?? null,
    recordExists: (id, type) => records.exists(id, type),
  };

  // Inhalte-Schnittstelle für Extensions: dieselben Prüfungen wie im Backend
  const recordType = (key: string) => {
    const type = contentTypes.get(key);
    if (!type || type.kind !== 'record') throw notFound(`Datensatz-Typ „${key}“ gibt es nicht.`);
    return type;
  };
  extensions.setContentApi(() => ({
    pages: {
      list: () => pages.all(),
      get: (id) => pages.get(id),
      path: (id) => (pages.exists(id) ? pages.pathOf(id) : null),
    },
    elements: { forPage: (pageId) => elements.forPage(pageId) },
    records: {
      list: (type) => records.list(recordType(type).key),
      get: (id) => records.get(id),
      create: (type, data, opts) => {
        const t = recordType(type);
        const rec = records.create(t.key, normalizeData(t.fields, data, values), opts?.userId ?? null);
        return opts?.publish ? records.publish(rec.id, opts.userId ?? null, rec.data) : rec;
      },
      update: (id, data, opts) => {
        const t = recordType(records.require(id).type);
        const rec = records.update(id, normalizeData(t.fields, data, values), opts?.userId ?? null);
        return opts?.publish ? records.publish(rec.id, opts.userId ?? null, rec.data) : rec;
      },
      publish: (id, userId = null) => {
        const rec = records.require(id);
        return records.publish(id, userId, normalizeData(recordType(rec.type).fields, rec.data, values));
      },
      unpublish: (id) => records.unpublish(id),
      delete: (id) => void records.delete(id),
    },
    media: { get: (id) => media.get(id) },
  }));

  const auditStmt = db.prepare(
    'INSERT INTO audit_log (user_id, action, entity, entity_id, summary, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );

  return {
    db,
    config,
    log,
    settings,
    permissions,
    extensions,
    contentTypes,
    pages,
    elements,
    media,
    delivery,
    translations,
    redirects: new RedirectService(db),
    versions,
    records,
    values,
    install: { token: settings.isInstalled() ? null : (config.installToken ?? randomToken(18)) },
    audit(req, action, entity, entityId, summary) {
      auditStmt.run(req?.auth?.user.id ?? null, action, entity, entityId == null ? null : String(entityId), summary.slice(0, 500), req?.ip ?? null, now());
    },
  };
}
