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
import type { ValueContext } from '../content/fields';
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
