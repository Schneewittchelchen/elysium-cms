import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config';
import type { DB } from '../db/connection';
import { now } from '../db/connection';
import { SettingsService } from './settings';
import { PermissionRegistry, grants } from '../auth/permissions';
import { loadAuthUser } from '../auth/session';
import { checkApiToken } from '../auth/api-tokens';
import { ExtensionManager } from '../extensions/manager';
import type { ExtensionEvents, ExtensionGuards } from '../extensions/sdk';
import { ContentTypeService, contentTypeInputSchema, contentTypeKeySchema } from '../content/content-types';
import { PageService } from '../content/pages';
import { ElementService } from '../content/elements';
import { MediaService } from '../content/media';
import { WebhookService } from './webhooks';
import { LoginGuard } from '../auth/login-guard';
import { ProxyCheck } from './proxy-check';
import { BackupService } from './backups';
import { UpdateService } from './updates';
import { UpdateRunner, type UpdateRunnerOptions } from './update-runner';
import { MailService, type MailTransportFactory } from './mail';
import { mediaUsage } from '../content/usage';
import { ANY_ENVIRONMENT, DeliveryService } from '../content/delivery';
import { TranslationService } from '../content/translations';
import { RedirectService } from '../content/redirects';
import { VersionService } from '../content/versions';
import { RecordService } from '../content/records';
import { TrashService } from '../content/trash';
import { LibraryService } from '../content/library';
import { ReleaseService } from '../content/releases';
import { VisitService } from '../content/visits';
import { normalizeData, type ValueContext } from '../content/fields';
import { HttpError, badRequest, notFound } from '../lib/errors';
import { slugify } from '../lib/text';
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
  trash: TrashService;
  /** Vorlagen und globale Blöcke */
  library: LibraryService;
  releases: ReleaseService;
  visits: VisitService;
  /** Wiederkehrende Aufgaben des Kerns (z. B. geplante Veröffentlichungen) – beim Namen, damit Tests sie direkt auslösen können */
  jobs: Map<string, () => Promise<void>>;
  webhooks: WebhookService;
  loginGuard: LoginGuard;
  /** Proxy davor, dem nicht vertraut wird? (Warnung im Protokoll und Hinweis im Backend) */
  proxyCheck: ProxyCheck;
  backups: BackupService;
  /** Neue Versionen von Elysium CMS erkennen */
  updates: UpdateService;
  /** Update ausführen (Download, Probelauf, Sperre, Übergabe an den Wächter) */
  updateRunner: UpdateRunner;
  /** E-Mails per SMTP (Passwort vergessen, Einladungen) */
  mail: MailService;
  values: ValueContext;
  /** Token, der für den Installations-Wizard nötig ist (nur solange nicht installiert). */
  install: { token: string | null };
  /**
   * Eintrag ins Aktivitätsprotokoll. `req`: wer angemeldet handelt, und von wo. Nur `{ ip }`: von wo, ohne dass jemand
   * Angemeldetes als Handelnde/r gilt (z. B. Links aus Mails – im selben Browser kann jemand anderes angemeldet sein).
   */
  audit(req: FastifyRequest | { ip: string; userId?: number } | null, action: string, entity: string, entityId: string | number | null, summary: string): void;
}

export function createContext(
  db: DB,
  config: AppConfig,
  log: FastifyBaseLogger,
  opts: {
    fetchReleases?: () => Promise<unknown[]>;
    /** Installierte Version (für Tests; Standard: aus der package.json) */
    installed?: string;
    /** Teile des Update-Ablaufs austauschen (für Tests) */
    updateRunner?: Partial<UpdateRunnerOptions>;
    /** Versandweg für Mails austauschen (für Tests) */
    mailTransport?: MailTransportFactory;
  } = {},
): AppContext {
  const settings = new SettingsService(db);
  const permissions = new PermissionRegistry();
  // Im Produktivbetrieb erreichen Webhooks und Extensions keine internen Adressen (außer ausdrücklich freigegeben)
  const allowPrivateTargets = !config.production || process.env.ELYSIUM_WEBHOOKS_ALLOW_PRIVATE === 'true';
  // Im Probelauf eines Updates (Kopie der Datenbank) verschicken weder Extensions noch Webhooks etwas
  const extensions = new ExtensionManager(db, log, permissions, allowPrivateTargets, !config.trial);
  const mail = new MailService(config, settings, opts.mailTransport);
  extensions.setMail(mail, () => settings.defaultLanguage());
  const contentTypes = new ContentTypeService(db, extensions);
  const pages = new PageService(db);
  extensions.setPageAccess((req, pageId) => !!req.auth && pages.exists(pageId) && pages.isWithin(pageId, req.auth.user.pageMounts));
  // Wie die Delivery-API: öffentlich – oder mit einem Token, den die Auslieferung annimmt (dieselbe Prüfung:
  // checkApiToken), bzw. als Angemeldeter mit „Seiten sehen“
  extensions.setDeliveryAccess((req) => settings.site().deliveryPublic || !!req.auth?.can('pages.view') || !!checkApiToken(db, req.headers.authorization)?.ok);
  const elements = new ElementService(db);
  const media = new MediaService(db, config.uploadsDir);
  const translations = new TranslationService(db, pages);
  /** Alle Sprachen außer der Standardsprache */
  const otherLanguages = () => {
    const def = settings.defaultLanguage();
    return settings.site().languages.map((l) => l.code).filter((c) => c !== def);
  };
  pages.setLanguagePathCheck((ids) => {
    for (const code of otherLanguages()) translations.assertUniquePaths(code, ids);
  });
  const versions = new VersionService(db);
  const records = new RecordService(db, (key) => contentTypes.get(key)?.fields ?? null);
  // Bestand/Import: veröffentlichte Seiten ohne Live-Version einfrieren
  if (settings.isInstalled()) versions.ensureLive();
  const trash = new TrashService(db, pages, records, (ids) => translations.makeRoom(otherLanguages(), ids));
  const webhooks = new WebhookService(db, log, allowPrivateTargets, !config.trial);
  extensions.onAny((event, payload) => webhooks.dispatch(event, payload));
  const library = new LibraryService(db, versions);
  const delivery = new DeliveryService(pages, elements, media, contentTypes, extensions, settings, translations, versions, records, library);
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
  /** Vorher-Prüfungen wie im Backend – ohne die der schreibenden Extension (`caller`) selbst */
  const before = <K extends keyof ExtensionGuards>(caller: string | null, event: K, payload: ExtensionGuards[K]['payload']) => extensions.runBeforeSync(event, payload, caller);
  const chain = new AsyncLocalStorage<number>();
  const MAX_CHAIN = 5;
  /** Nachher-Ereignisse wie im Backend – erst nach dem laufenden (synchronen) Schreiben, also nach einer Transaktion */
  const after = <K extends keyof ExtensionEvents>(caller: string | null, event: K, payload: ExtensionEvents[K]) => {
    // Schreibt eine Extension, weil eine andere geschrieben hat, und umgekehrt, hörte das nie auf: Nach MAX_CHAIN Schritten
    // ist Schluss. Ab dem zweiten Schritt kommen dazwischen auch andere Anfragen an die Reihe.
    const depth = (chain.getStore() ?? 0) + 1;
    if (depth > MAX_CHAIN) return log.warn({ event, extension: caller }, 'Extensions lösen sich gegenseitig immer wieder aus – Ereignis nicht mehr weitergegeben');
    const run = () => void chain.run(depth, () => extensions.emit(event, payload, caller));
    if (depth === 1) queueMicrotask(run);
    else setImmediate(run);
  };
  const releases = new ReleaseService(db);
  /** Änderung im Namen eines Benutzers: Was zu einer geplanten Veröffentlichung gehört, ändert nur, wer es veröffentlichen darf */
  const changeable = (kind: 'page' | 'record', id: number, userId: number | null | undefined) => {
    if (userId == null) return; // ohne Benutzer handelt die Extension selbst
    // Den Benutzer erst laden, wenn der Eintrag tatsächlich geplant ist (assertChangeable fragt dann erst nach)
    releases.assertChangeable(kind, id, (p) => {
      const user = loadAuthUser(db, userId);
      return !!user && grants(user.permissions, p);
    });
  };
  extensions.setContentApi((caller) => ({
    pages: {
      list: () => pages.all(),
      get: (id) => pages.get(id),
      path: (id) => (pages.exists(id) ? pages.pathOf(id) : null),
      create: (input, opts) => {
        const title = String(input.title ?? '').trim().slice(0, 200);
        if (!title) throw badRequest('Titel fehlt.');
        const parentId = input.parentId ?? null;
        const kind = input.kind ?? 'page';
        if (!['page', 'folder', 'link'].includes(kind)) throw badRequest('Unbekannte Seitenart.');
        const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
        const meta = {
          ...(text(input.meta?.seoTitle, 200) ? { seoTitle: text(input.meta?.seoTitle, 200) } : {}),
          ...(text(input.meta?.seoDescription, 500) ? { seoDescription: text(input.meta?.seoDescription, 500) } : {}),
          ...(text(input.meta?.navTitle, 200) ? { navTitle: text(input.meta?.navTitle, 200) } : {}),
        };
        return db.transaction(() => {
          if (parentId !== null && !pages.exists(parentId)) throw badRequest('Übergeordnete Seite existiert nicht.');
          // Slug immer säubern und eindeutig machen – eine Extension soll daran nicht scheitern. Eindeutig heißt:
          // in der Ebene (freeSlug) und als Pfad (Unterseiten der Startseite teilen sich die Pfade mit der obersten Ebene).
          const base = slugify(input.slug || title).slice(0, 70) || 'seite';
          for (let n = 1; ; n++) {
            const slug = n === 1 ? pages.freeSlug(parentId, base) : `${base}-${n}`;
            try {
              const created = pages.create({ parentId, title, slug, kind }, opts?.userId ?? null);
              const page = Object.keys(meta).length ? pages.update(created.id, { meta: { ...created.meta, ...meta } }, opts?.userId ?? null) : created;
              after(caller, 'page:afterCreate', { page, userId: opts?.userId ?? null });
              return page;
            } catch (err) {
              if (!(err instanceof HttpError) || err.statusCode !== 409 || n >= 30) throw err;
            }
          }
        })();
      },
      update: (id, input, opts) => {
        const page = pages.get(id);
        if (!page) throw notFound('Seite nicht gefunden.');
        const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
        const title = text(input.title, 200);
        // Text setzt die Angabe, null leert sie, alles andere (auch ein leerer Text) lässt sie, wie sie ist
        const meta = { ...page.meta };
        let changed = false;
        for (const [key, max] of [['seoTitle', 200], ['seoDescription', 500], ['navTitle', 200]] as const) {
          const value = input.meta?.[key];
          if (value === null && key in meta) {
            delete meta[key];
            changed = true;
          } else if (text(value, max)) {
            meta[key] = text(value, max);
            changed = true;
          }
        }
        if (!title && !changed) return page;
        changeable('page', id, opts?.userId);
        const updated = pages.update(id, { ...(title ? { title } : {}), ...(changed ? { meta } : {}) }, opts?.userId ?? null);
        after(caller, 'page:afterUpdate', { page: updated, userId: opts?.userId ?? null });
        return updated;
      },
      delete: (id, opts) => {
        const userId = opts?.userId ?? null;
        for (const pid of userId !== null && pages.exists(id) ? pages.subtreeIds(id) : []) changeable('page', pid, userId);
        // Extensions können das Löschen ablehnen – für die Seite selbst und jede Unterseite, die mit gelöscht würde
        if (extensions.hasGuards('page:beforeDelete')) {
          for (const pid of pages.exists(id) ? pages.subtreeIds(id) : []) {
            const page = pages.get(pid);
            if (page) before(caller, 'page:beforeDelete', { page, userId });
          }
        }
        const result = trash.deletePage(id, userId);
        for (const page of result.removed) after(caller, 'page:afterDelete', { page, userId });
        return result;
      },
    },
    elements: {
      forPage: (pageId) => elements.forPage(pageId),
      snapshot: (id) => elements.snapshot(id),
      isPublic: (pageId) => !!delivery.findById(pageId, false, undefined, ANY_ENVIRONMENT),
      published: (pageId) => {
        const page = pages.get(pageId);
        if (!page) return [];
        // Nur der eingefrorene Stand – ohne ihn ist nichts veröffentlicht (nie die Arbeitskopie)
        // Kopie: Der Stand liegt im Zwischenspeicher – eine Änderung daran stünde sofort auf der Website
        return structuredClone(versions.live(page)?.elements ?? []);
      },
      restore: (snapshot, opts) => {
        changeable('page', Number(snapshot.row.page_id), opts?.userId);
        return elements.restore(snapshot, opts?.userId ?? null);
      },
      move: (id, index, opts) => {
        const el = elements.get(id);
        if (!el) throw notFound('Element nicht gefunden.');
        changeable('page', el.pageId, opts?.userId);
        return elements.move(id, el.pageId, Math.max(0, Math.round(index)), opts?.userId ?? null);
      },
      update: (id, data, opts) => {
        const el = elements.get(id);
        if (!el) throw notFound('Element nicht gefunden.');
        const type = contentTypes.get(el.type);
        if (!type) throw notFound(`Inhaltstyp „${el.type}“ gibt es nicht (mehr).`);
        changeable('page', el.pageId, opts?.userId);
        const userId = opts?.userId ?? null;
        let checked = normalizeData(type.fields, extensions.elementInput(el.type, data, caller), values);
        // Wie im Backend: Extensions prüfen vorher (ablehnen oder verändern – Verändertes wird erneut geprüft)
        const guarded = before(caller, 'element:beforeSave', { pageId: el.pageId, type: el.type, data: checked, element: el, userId });
        if (guarded.data !== checked) checked = normalizeData(type.fields, guarded.data, values);
        const element = elements.update(id, { data: checked }, userId);
        after(caller, 'element:afterSave', { element, userId });
        return element;
      },
      delete: (id, opts) => {
        const el = elements.get(id);
        if (!el) throw notFound('Element nicht gefunden.');
        changeable('page', el.pageId, opts?.userId);
        const element = elements.delete(id, opts?.userId ?? null);
        after(caller, 'element:afterDelete', { element, userId: opts?.userId ?? null });
      },
      create: (pageId, typeKey, data, opts) => {
        const page = pages.get(pageId);
        if (!page) throw notFound('Seite nicht gefunden.');
        if (page.kind !== 'page') throw badRequest('Nur Seiten können Inhalte haben (keine Ordner oder Links).');
        const type = contentTypes.get(typeKey);
        if (!type || type.kind !== 'element') throw notFound(`Inhaltstyp „${typeKey}“ gibt es nicht.`);
        changeable('page', pageId, opts?.userId);
        const userId = opts?.userId ?? null;
        let checked = normalizeData(type.fields, extensions.elementInput(type.key, data, caller), values);
        const guarded = before(caller, 'element:beforeSave', { pageId, type: type.key, data: checked, element: null, userId });
        if (guarded.data !== checked) checked = normalizeData(type.fields, guarded.data, values);
        const element = elements.create(pageId, type.key, checked, opts?.index, userId);
        after(caller, 'element:afterSave', { element, userId });
        return element;
      },
    },
    contentTypes: {
      // Kopien: Eine Extension, die daran etwas ändert, soll nicht die Inhaltstypen des laufenden Servers ändern
      list: () => structuredClone(contentTypes.list()),
      create: (input) => {
        const key = contentTypeKeySchema.safeParse(input.key);
        const def = contentTypeInputSchema.safeParse({ name: input.name, description: input.description, icon: input.icon, group: input.group, kind: input.kind ?? 'element', fields: input.fields });
        if (!key.success || !def.success) {
          const issue = (key.success ? def.error : key.error)?.issues[0];
          throw badRequest(`Ungültiger Inhaltstyp${issue ? `: ${[...issue.path, issue.message].join(' ')}` : ''}.`);
        }
        return contentTypes.create(key.data, def.data);
      },
      delete: (key) => contentTypes.delete(key),
    },
    trash: {
      restore: (trashId, opts) => {
        const { kind, id } = trash.restore(trashId, { publish: opts?.publish ?? false });
        // Wie im Backend: Eine zurückgeholte Seite meldet sich als neu angelegt
        const page = kind === 'page' ? pages.get(id) : null;
        if (page) after(caller, 'page:afterCreate', { page, userId: null });
        return { kind, id };
      },
    },
    records: {
      list: (type) => records.list(recordType(type).key),
      get: (id) => records.get(id),
      create: (type, data, opts) => {
        const t = recordType(type);
        let checked = normalizeData(t.fields, data, values);
        const guarded = before(caller, 'record:beforeSave', { type: t.key, data: checked, record: null, userId: opts?.userId ?? null });
        if (guarded.data !== checked) checked = normalizeData(t.fields, guarded.data, values);
        const rec = records.create(t.key, checked, opts?.userId ?? null);
        return opts?.publish ? records.publish(rec.id, opts.userId ?? null, rec.data) : rec;
      },
      update: (id, data, opts) => {
        const current = records.require(id);
        const t = recordType(current.type);
        changeable('record', id, opts?.userId);
        let checked = normalizeData(t.fields, data, values);
        const guarded = before(caller, 'record:beforeSave', { type: t.key, data: checked, record: current, userId: opts?.userId ?? null });
        if (guarded.data !== checked) checked = normalizeData(t.fields, guarded.data, values);
        const rec = records.update(id, checked, opts?.userId ?? null);
        return opts?.publish ? records.publish(rec.id, opts.userId ?? null, rec.data) : rec;
      },
      publish: (id, userId = null) => {
        const rec = records.require(id);
        return records.publish(id, userId, normalizeData(recordType(rec.type).fields, rec.data, values));
      },
      unpublish: (id) => {
        // Wie im Backend: Extensions können das Zurückziehen ablehnen
        before(caller, 'record:beforeUnpublish', { record: records.require(id), userId: null });
        return records.unpublish(id);
      },
      published: (id) => {
        const live = records.deliverable(id, false);
        return live ? { id: live.id, type: live.type, data: live.data, publishedAt: live.publishedAt } : null;
      },
      delete: (id, opts) => {
        const record = records.require(id);
        changeable('record', id, opts?.userId);
        // Wie im Backend: Extensions können das Löschen ablehnen
        before(caller, 'record:beforeDelete', { record, userId: opts?.userId ?? null });
        trash.deleteRecord(id, opts?.userId ?? null, contentTypes.get(record.type)?.name);
      },
    },
    media: {
      get: (id) => media.get(id),
      list: (opts) => {
        const folder = opts?.folder ? media.folderByPath(opts.folder) : undefined;
        if (folder === null) return [];
        return media.list({ kind: opts?.kind, folder, limit: Math.min(Math.max(Math.round(opts?.limit ?? 50), 1), 200), offset: 0 }).items;
      },
      folders: () => media.folders(),
      usage: (id) => mediaUsage({ db, contentTypes, pages, records, settings }, id),
      upload: (data, name, opts) => {
        const file = media.store(data, name, opts?.userId ?? null, opts?.folder ? media.folderByPath(opts.folder, true) : null);
        const alt = (opts?.alt ?? '').trim().slice(0, 300);
        const stored = alt ? (media.update(file.id, { alt }) ?? file) : file;
        after(caller, 'media:afterUpload', { media: stored, userId: opts?.userId ?? null });
        return stored;
      },
      delete: (id) => void media.delete(id),
    },
    translations: (() => {
      const lang = (code: string) => {
        const all = settings.site().languages.map((l) => l.code);
        if (!all.includes(code)) throw badRequest(`Sprache „${code}“ ist nicht eingerichtet.`);
        if (code === all[0]) throw badRequest('Die Standardsprache wird direkt an der Seite gepflegt.');
        return code;
      };
      return {
        languages: () => settings.site().languages.map((l) => ({ code: l.code, name: l.name })),
        page: (pageId, code) => translations.page(pageId, code),
        elements: (pageId, code) => Object.fromEntries(translations.elementsFor(code, elements.forPage(pageId).map((e) => e.id))),
        outdated: (pageId, code) => translations.outdatedElements(pageId).get(code) ?? [],
        setPage: (pageId, code, input, opts) => {
          const page = pages.get(pageId);
          if (!page) throw notFound('Seite nicht gefunden.');
          changeable('page', pageId, opts?.userId);
          const title = input.title.trim().slice(0, 200);
          if (!title) throw badRequest('Titel fehlt.');
          const existing = translations.page(pageId, lang(code));
          const meta = { ...(existing?.meta ?? {}) };
          if (input.seoTitle?.trim()) meta.seoTitle = input.seoTitle.trim().slice(0, 120);
          if (input.seoDescription?.trim()) meta.seoDescription = input.seoDescription.trim().slice(0, 320);
          if (input.navTitle?.trim()) meta.navTitle = input.navTitle.trim().slice(0, 200);
          // Eine mitgegebene Adresse wird wie überall in Kleinbuchstaben, Ziffern und Bindestriche umgeschrieben
          const slug = (input.slug?.trim() ? slugify(input.slug).slice(0, 70) : '') || existing?.slug || page.slug;
          return translations.upsertPage(pageId, code, { title, slug, meta, status: existing?.status ?? 'draft' }, opts?.userId ?? null);
        },
        setElement: (elementId, code, data, opts) => {
          const el = elements.get(elementId);
          if (!el) throw notFound('Element nicht gefunden.');
          // Wie im Backend: Ein Element, das auf einen globalen Block zeigt, wird am Block übersetzt
          if (el.settings.blockId && library.block(el.settings.blockId)) throw badRequest('Dieses Element ist ein globaler Block – übersetzt wird er am Block (Bausteine → Globale Blöcke).');
          const type = contentTypes.get(el.type);
          if (!type) throw notFound(`Inhaltstyp „${el.type}“ gibt es nicht (mehr).`);
          changeable('page', el.pageId, opts?.userId);
          const normalized = normalizeData(type.fields, extensions.elementInput(el.type, data, caller), values);
          translations.upsertElement(elementId, lang(code), normalized, opts?.userId ?? null);
          return normalized;
        },
      };
    })(),
  }));

  const auditStmt = db.prepare(
    'INSERT INTO audit_log (user_id, action, entity, entity_id, summary, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  /** Einträge des Update-Ablaufs: Er läuft im Hintergrund, ohne Anfrage – wer ihn angestoßen hat, kommt mit */
  const auditSystem = (userId: number | null, action: string, summary: string) =>
    void auditStmt.run(userId, action, 'system', null, summary.slice(0, 500), null, now());
  const backups = new BackupService(db, settings, config, log);
  const updates = new UpdateService({ settings, log, config, fetchReleases: opts.fetchReleases, installed: opts.installed, audit: auditSystem });
  const updateRunner = new UpdateRunner({ config, log, db, backups, updates, extensions, audit: auditSystem }, opts.updateRunner);
  updates.setProgressSource(() => updateRunner.progress);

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
    trash,
    library,
    releases,
    visits: new VisitService(
      db,
      (path) => delivery.findByPath(path, false, ANY_ENVIRONMENT)?.page.id ?? null,
      (id) => (pages.exists(id) ? { title: pages.require(id).title, path: pages.pathOf(id) } : null),
    ),
    jobs: new Map(),
    webhooks,
    loginGuard: new LoginGuard(),
    proxyCheck: new ProxyCheck(config.trustProxy, log),
    backups,
    updates,
    updateRunner,
    mail,
    values,
    install: { token: settings.isInstalled() ? null : (config.installToken ?? randomToken(18)) },
    audit(req, action, entity, entityId, summary) {
      const auth = req && 'auth' in req ? req.auth : null;
      // Handelt ein KI-Agent mit dem Token einer Person, steht das im Verlauf dabei
      const agent = auth?.agent;
      const text = agent ? `${summary.slice(0, 420)} (über Agent-Token „${agent.name.slice(0, 60)}“)` : summary;
      const userId = auth?.user.id ?? (req && 'userId' in req ? req.userId : null) ?? null;
      auditStmt.run(userId, action, entity, entityId == null ? null : String(entityId), text.slice(0, 500), req?.ip ?? null, now());
    },
  };
}
