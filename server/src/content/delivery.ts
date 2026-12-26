import type { FieldDef, NestedBlock } from './fields';
import type { PageService } from './pages';
import type { ElementService } from './elements';
import type { MediaService } from './media';
import type { ContentTypeService } from './content-types';
import type { TranslationService } from './translations';
import type { VersionService } from './versions';
import { recordTitle, type RecordService } from './records';
import type { LibraryService } from './library';
import type { ExtensionManager } from '../extensions/manager';
import type { SettingsService } from '../core/settings';
import type {
  ElementRecord,
  ContentTypeDef,
  DeliveryAlternate,
  DeliveryLink,
  DeliveryNavItem,
  DeliveryPage,
  ElementSettings,
  MediaRecord,
  PageMeta,
  PageRecord,
  PageTranslation,
} from '../core/types';
import { isPlainObject, isSafeUrl } from '../lib/text';
import { fieldTexts, match, tokenize } from './search';

/** Vollständig aufgelöste verknüpfte Datensätze pro Antwort (siehe resolveRecord) */
const RECORD_BUDGET = 300;

interface Snapshot {
  lang: string;
  isDefault: boolean;
  pages: PageRecord[];
  byId: Map<number, PageRecord>;
  children: Map<number | null, PageRecord[]>;
  /** Übersetzung, die in dieser Sprache gilt (sonst Standardsprache) */
  translation: (p: PageRecord) => PageTranslation | null;
  paths: Map<number, string>;
  visible: Set<number>;
  /** Darf diese Seite als Vorschau (Arbeitskopie) gezeigt werden? Mit Seitenbereichen nur innerhalb der eigenen Teilbäume */
  previewFor: (id: number) => boolean;
}

export interface ElementDraft {
  data?: Record<string, unknown>;
  settings?: ElementSettings;
  hidden?: boolean;
}

export interface DeliveryOptions {
  preview: boolean;
  /** Frontend-Umgebung des Aufrufers (?env= oder X-Elysium-Env), z. B. „Staging“ */
  env?: string;
  /** z. B. https://backend.example.com – für absolute Medien-URLs */
  baseUrl: string;
  /** Sprache (Code); leer = Standardsprache */
  lang?: string;
  /** Ungespeicherte Element-Entwürfe für die Live-Vorschau im Editor */
  drafts?: Map<number, ElementDraft>;
  /**
   * Vorschau eines angemeldeten Benutzers mit Seitenbereichen: Entwürfe gibt es nur innerhalb dieser Teilbäume,
   * alles andere erscheint wie für Besucher (nur Veröffentlichtes). null/leer = keine Einschränkung.
   */
  mounts?: number[] | null;
}

const inWindow = (from: string | null | undefined, until: string | null | undefined, now: number) =>
  (!from || Date.parse(from) <= now) && (!until || Date.parse(until) > now);

/** Für interne Fragen („Gibt es die Seite irgendwo öffentlich?“). Ein Symbol, damit es keine Anfrage von außen nennen kann. */
export const ANY_ENVIRONMENT = Symbol('alle Umgebungen');

export class DeliveryService {
  constructor(
    private readonly pages: PageService,
    private readonly elements: ElementService,
    private readonly media: MediaService,
    private readonly contentTypes: ContentTypeService,
    private readonly extensions: ExtensionManager,
    private readonly settings: SettingsService,
    private readonly translations: TranslationService,
    private readonly versions: VersionService,
    private readonly records: RecordService,
    private readonly library: LibraryService,
  ) {}

  languages() {
    const langs = this.settings.site().languages;
    return { codes: langs.map((l) => l.code), default: langs[0]?.code ?? 'de' };
  }

  private snapshot(preview: boolean, langCode?: string, envName?: string | typeof ANY_ENVIRONMENT, mounts?: number[] | null): Snapshot {
    const site = this.settings.site();
    const { codes, default: def } = this.languages();
    const lang = langCode && codes.includes(langCode) ? langCode : def;
    const isDefault = lang === def;
    const pages = this.pages.all();
    const byId = new Map(pages.map((p) => [p.id, p]));
    const children = new Map<number | null, PageRecord[]>();
    for (const p of pages) {
      const list = children.get(p.parentId) ?? [];
      list.push(p);
      children.set(p.parentId, list);
    }
    for (const list of children.values()) list.sort((a, b) => a.sorting - b.sorting || a.id - b.id);

    // Vorschau gilt pro Seite: mit Seitenbereichen nur innerhalb der eigenen Teilbäume
    const allowed = mounts?.length ? new Set(mounts) : null;
    const previewCache = new Map<number, boolean>();
    const previewFor = (id: number): boolean => {
      if (!preview) return false;
      if (!allowed) return true;
      const hit = previewCache.get(id);
      if (hit !== undefined) return hit;
      let result = false;
      let cursor = byId.get(id);
      for (let guard = 0; cursor && guard < 200; guard++) {
        if (allowed.has(cursor.id)) {
          result = true;
          break;
        }
        cursor = cursor.parentId != null ? byId.get(cursor.parentId) : undefined;
      }
      previewCache.set(id, result);
      return result;
    };

    const tr = isDefault ? new Map<number, PageTranslation>() : this.translations.pagesFor(lang);
    const usable = (t: PageTranslation) => previewFor(t.pageId) || t.status === 'published';
    const translation = (p: PageRecord) => {
      const t = tr.get(p.id);
      return t && usable(t) ? t : null;
    };
    const now = Date.now();
    const live = (p: PageRecord) => previewFor(p.id) || (p.status === 'published' && inWindow(p.publishAt, p.unpublishAt, now));
    const inLanguage = (p: PageRecord) => isDefault || !!translation(p) || site.languageFallback;
    // Auf Umgebungen beschränkte Seiten (z. B. „nur Staging“) gibt es nur, wenn sich das Frontend passend ausweist
    const env = typeof envName === 'string' ? envName.toLowerCase() : undefined;
    const inEnvironment = (p: PageRecord) => envName === ANY_ENVIRONMENT || !p.environments.length || (!!env && p.environments.some((e) => e.toLowerCase() === env));

    // Sichtbar = selbst live (Ordner zählen nicht), in dieser Sprache und Umgebung vorhanden, alle Vorfahren sichtbar.
    const visible = new Set<number>();
    // ohne Rekursion: Auch ein sehr tiefer Baum darf die Auslieferung nicht zum Absturz bringen
    const open: (number | null)[] = [null];
    while (open.length) {
      for (const p of children.get(open.pop()!) ?? []) {
        if (!visible.has(p.id) && inEnvironment(p) && (p.kind === 'folder' || (live(p) && inLanguage(p)))) {
          visible.add(p.id);
          open.push(p.id);
        }
      }
    }
    const paths = this.translations.paths(lang, isDefault, usable, pages);
    return { lang, isDefault, pages, byId, children, translation, paths, visible, previewFor };
  }

  /** Titel/Meta in der Sprache des Snapshots */
  private effective(p: PageRecord, snap: Snapshot): { title: string; meta: PageMeta } {
    const t = snap.translation(p);
    return t ? { title: t.title, meta: { ...p.meta, ...t.meta } } : { title: p.title, meta: p.meta };
  }

  /** Pfad → Seite + Sprache. „/en/produkte“ wird der Sprache „en“ zugeordnet. */
  findByPath(rawPath: string, preview: boolean, env?: string | typeof ANY_ENVIRONMENT, mounts?: number[] | null): { page: PageRecord; lang: string } | null {
    const path = normalizePath(rawPath);
    const { codes, default: def } = this.languages();
    const first = path.split('/')[1] ?? '';
    const lang = first !== def && codes.includes(first) ? first : def;
    const snap = this.snapshot(preview, lang, env, mounts);
    for (const p of snap.pages) {
      if (p.kind !== 'folder' && snap.visible.has(p.id) && snap.paths.get(p.id) === path) return { page: p, lang };
    }
    return null;
  }

  findById(id: number, preview: boolean, lang?: string, env?: string | typeof ANY_ENVIRONMENT, mounts?: number[] | null): PageRecord | null {
    const snap = this.snapshot(preview, lang, env, mounts);
    const page = snap.byId.get(id);
    return page && page.kind !== 'folder' && snap.visible.has(id) ? page : null;
  }

  /** Aktueller Pfad einer Seite in einer Sprache (für Weiterleitungen auf Seiten-IDs). */
  currentPath(pageId: number, lang?: string, env?: string): string | null {
    const snap = this.snapshot(false, lang, env);
    return snap.visible.has(pageId) ? (snap.paths.get(pageId) ?? null) : null;
  }

  /** Für Listen (z. B. alle Weiterleitungen): Pfade vieler Seiten auflösen, mit nur einem Seitenbaum pro Sprache. */
  pathResolver(env?: string): (pageId: number, lang?: string) => string | null {
    const snaps = new Map<string, Snapshot>();
    return (pageId, lang) => {
      const key = lang ?? '';
      let snap = snaps.get(key);
      if (!snap) snaps.set(key, (snap = this.snapshot(false, lang, env)));
      return snap.visible.has(pageId) ? (snap.paths.get(pageId) ?? null) : null;
    };
  }

  async render(page: PageRecord, opts: DeliveryOptions) {
    const snap = this.snapshot(opts.preview, opts.lang, opts.env, opts.mounts);
    const site = this.settings.site();
    const result: Record<string, unknown> = {
      site: {
        name: site.name,
        // Keine Frontend-Adressen: Die Antwort ist öffentlich, eine Staging- oder Dev-Adresse ginge niemanden etwas an
        // (das Admin bekommt sie angemeldet über /api/admin/site). Das Feld bleibt – immer leer und veraltet –, damit
        // Frontends, die es lesen, weiter ein Array bekommen statt `undefined`.
        frontends: [],
        languages: site.languages,
        defaultLanguage: this.languages().default,
      },
      page: await this.buildPage(page, snap, opts),
    };
    if (site.includeNavigation) {
      result.navigation = await this.extensions.applyTransform('delivery:navigation', this.buildNavigation(snap), { preview: opts.preview });
    }
    return result;
  }

  navigation(opts: DeliveryOptions) {
    const nav = this.buildNavigation(this.snapshot(opts.preview, opts.lang, opts.env, opts.mounts));
    return this.extensions.applyTransform('delivery:navigation', nav, { preview: opts.preview });
  }

  /** Alle auslieferbaren Pfade in allen Sprachen, z. B. für statische Generierung. */
  routes(opts: DeliveryOptions) {
    const out: { id: number; lang: string; path: string; title: string; updatedAt: string }[] = [];
    for (const lang of this.languages().codes) {
      const snap = this.snapshot(opts.preview, lang, opts.env, opts.mounts);
      for (const p of snap.pages) {
        if (p.kind === 'page' && snap.visible.has(p.id)) {
          out.push({ id: p.id, lang: snap.lang, path: snap.paths.get(p.id)!, title: this.effective(p, snap).title, updatedAt: p.updatedAt });
        }
      }
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /**
   * Alle Pfade aller Sprachen unabhängig vom Status – Grundlage für automatische Weiterleitungen. Mit `onlyPublic` nur
   * die Pfade, unter denen Besucher eine Seite gerade erreichen: Nur für sie lohnt eine Weiterleitung, und die Adresse
   * eines Entwurfs (oft ein Arbeitstitel) gehört nicht in die öffentliche Liste. `publishedTranslations`: alle Seiten,
   * aber mit den Adressen, die in jeder Sprache gelten – ein Übersetzungs-Entwurf ändert keine öffentliche Adresse.
   */
  pathIndex(opts: { onlyPublic?: boolean; publishedTranslations?: boolean } = {}): Map<string, Map<number, string>> {
    const { codes, default: def } = this.languages();
    const pages = this.pages.all();
    const out = new Map<string, Map<number, string>>();
    for (const lang of codes) {
      // Wie Besucher sie sehen: Eine Übersetzung im Entwurf hat noch keine Adresse, dort gilt die der Standardsprache
      const usable = opts.onlyPublic || opts.publishedTranslations ? (t: PageTranslation) => t.status === 'published' : () => true;
      const paths = this.translations.paths(lang, lang === def, usable, pages);
      if (opts.onlyPublic) {
        const visible = this.snapshot(false, lang).visible;
        for (const id of [...paths.keys()]) if (!visible.has(id)) paths.delete(id);
      }
      out.set(lang, paths);
    }
    return out;
  }

  /** XML-Sitemap mit Sprachvarianten (hreflang). `base` = Frontend-URL ohne Slash am Ende. */
  sitemap(base: string, env?: string): string {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const snaps = this.languages().codes.map((lang) => this.snapshot(false, lang, env));
    const entries: string[] = [];
    for (const snap of snaps) {
      for (const p of snap.pages) {
        if (p.kind !== 'page' || !snap.visible.has(p.id) || this.effective(p, snap).meta.noIndex) continue;
        const alternates = snaps
          .filter((s) => s.visible.has(p.id))
          .map((s) => `<xhtml:link rel="alternate" hreflang="${s.lang}" href="${esc(base + s.paths.get(p.id)!)}"/>`)
          .join('');
        entries.push(
          `  <url><loc>${esc(base + snap.paths.get(p.id)!)}</loc><lastmod>${p.updatedAt.slice(0, 10)}</lastmod>${snaps.length > 1 ? alternates : ''}</url>`,
        );
      }
    }
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${entries.join('\n')}\n</urlset>\n`;
  }

  private link(p: PageRecord, snap: Snapshot): DeliveryLink {
    const eff = this.effective(p, snap);
    return { id: p.id, title: (eff.meta.navTitle as string) || eff.title, path: snap.paths.get(p.id)! };
  }

  private alternates(page: PageRecord, preview: boolean, env?: string, mounts?: number[] | null): DeliveryAlternate[] {
    return this.languages()
      .codes.map((lang) => this.snapshot(preview, lang, env, mounts))
      .filter((s) => s.visible.has(page.id))
      .map((s) => ({ lang: s.lang, path: s.paths.get(page.id)! }));
  }

  private async buildPage(page: PageRecord, snap: Snapshot, opts: DeliveryOptions): Promise<DeliveryPage> {
    const mediaCache = new Map<number, MediaRecord | null>();
    const eff = this.effective(page, snap);
    const breadcrumbs: DeliveryLink[] = [];
    let cursor = page.parentId != null ? snap.byId.get(page.parentId) : undefined;
    while (cursor) {
      // In der Vorschau: Übergeordnete Entwürfe nennt sie nur, wer sie sehen darf
      if (cursor.kind !== 'folder' && (snap.visible.has(cursor.id) || snap.previewFor(cursor.id))) breadcrumbs.unshift(this.link(cursor, snap));
      if (cursor.isHome) break;
      cursor = cursor.parentId != null ? snap.byId.get(cursor.parentId) : undefined;
    }

    const elements = this.deliveredElements(page, snap, opts).map(({ el, type, data, settings }) => ({
      id: el.id,
      type: type.key,
      ...(settings.anchor ? { anchor: settings.anchor } : {}),
      data: this.resolveFields(type.fields, data, snap, opts, mediaCache),
    }));

    const meta: Record<string, unknown> = {
      seoTitle: eff.meta.seoTitle || eff.title,
      seoDescription: eff.meta.seoDescription || '',
      noIndex: eff.meta.noIndex === true,
      ogImage: typeof eff.meta.ogImage === 'number' ? this.resolveMedia(eff.meta.ogImage, opts, mediaCache) : null,
      navTitle: eff.meta.navTitle || eff.title,
    };
    if (page.kind === 'link') {
      meta.url = eff.meta.linkUrl || null;
      meta.newTab = eff.meta.linkNewTab === true;
    }

    const value: DeliveryPage = {
      id: page.id,
      title: eff.title,
      slug: snap.translation(page)?.slug ?? page.slug,
      path: snap.paths.get(page.id)!,
      lang: snap.lang,
      alternates: this.alternates(page, opts.preview, opts.env, opts.mounts),
      kind: page.kind,
      status: page.status,
      meta,
      publishedAt: page.publishedAt,
      updatedAt: page.updatedAt,
      breadcrumbs,
      children: (snap.children.get(page.id) ?? [])
        .filter((c) => c.kind !== 'folder' && snap.visible.has(c.id))
        .map((c) => this.link(c, snap)),
      elements,
    };
    return this.extensions.applyTransform('delivery:page', value, { preview: opts.preview });
  }

  /**
   * Die Elemente einer Seite, wie sie ausgeliefert werden – in der richtigen Sprache und ohne alles, was Besucher
   * nicht sehen (ausgeblendet, außerhalb des Zeitfensters, andere Umgebung, unbekannter Typ).
   */
  private deliveredElements(page: PageRecord, snap: Snapshot, opts: DeliveryOptions) {
    // Live: eingefrorene Version. Vorschau: Arbeitskopie (inkl. unveröffentlichter Änderungen).
    // Außerhalb des eigenen Seitenbereichs gibt es auch in der Vorschau nur den veröffentlichten Stand.
    const preview = !!opts.preview && snap.previewFor(page.id);
    const live = preview ? null : this.versions.live(page);
    // Besucher sehen nur, was veröffentlicht wurde: Ohne eingefrorene Version (Links und Ordner bekommen keine) gibt
    // es nichts auszuliefern – nie die Arbeitskopie, die jeder mit Bearbeiten-Recht ändern kann
    const all = live ? live.elements : preview && page.kind === 'page' ? this.elements.forPage(page.id, true) : [];
    // Übersetzte Element-Texte nur mit nutzbarer Übersetzung der Seite (veröffentlicht oder Vorschau) – sonst
    // liefe ein Übersetzungsentwurf über den Sprach-Fallback (Seite in der Standardsprache) mit hinaus
    const translated = snap.isDefault || !snap.translation(page)
      ? new Map<number, Record<string, unknown>>()
      : live
        ? live.translations(snap.lang)
        : this.translations.elementsFor(snap.lang, all.map((e) => e.id));
    const nowMs = Date.now();
    const env = opts.env?.toLowerCase();
    const out: { el: ElementRecord; type: ContentTypeDef; data: Record<string, unknown>; settings: ElementSettings }[] = [];
    for (const el of all) {
      // Globaler Block: Typ und Inhalt kommen vom Block – einmal gepflegt, überall aktuell (auch in eingefrorenen
      // Versionen). Gibt es den Block nicht mehr, gilt der Inhalt, den das Element selbst zuletzt hatte.
      const block = el.settings?.blockId ? this.library.block(el.settings.blockId) : null;
      const type = this.contentTypes.get(block?.type ?? el.type);
      if (!type) continue; // z. B. Typ einer deaktivierten Extension
      const draft = preview ? opts.drafts?.get(el.id) : undefined;
      if (draft?.hidden ?? el.hidden) continue;
      const s = draft?.settings ?? el.settings;
      // Zeitfenster gilt live; in der Vorschau sieht man auch geplante/abgelaufene Elemente
      if (!preview && !inWindow(s.visibleFrom, s.visibleUntil, nowMs)) continue;
      // Auf Umgebungen beschränkte Elemente nur ausliefern, wenn sich das Frontend passend ausweist
      if (s.environments?.length && !(env && s.environments.some((e) => e.toLowerCase() === env))) continue;
      // Auf Sprachen beschränkte Elemente gibt es nur dort – auch in der Vorschau, damit jede Sprache zeigt, was sie wirklich zeigt
      if (s.languages?.length && !s.languages.includes(snap.lang)) continue;
      const data = block ? ((snap.isDefault ? undefined : block.translations[snap.lang]) ?? block.data) : (draft?.data ?? translated.get(el.id) ?? el.data);
      out.push({ el, type, data, settings: s });
    }
    return out;
  }

  /**
   * Volltextsuche für Frontends: durchsucht Titel und Texte aller Seiten und Datensätze, die in dieser Sprache
   * und Umgebung ausgeliefert werden. Jeder Suchbegriff muss vorkommen; Treffer im Titel stehen oben.
   */
  search(query: string, opts: DeliveryOptions, limit: number) {
    const terms = tokenize(query);
    if (!terms.length) return [];
    const snap = this.snapshot(opts.preview, opts.lang, opts.env, opts.mounts);
    const typeFields = (key: string) => this.contentTypes.get(key)?.fields ?? null;
    const hits: ({ score: number; title: string; snippet: string } & ({ kind: 'page'; id: number; path: string; lang: string } | { kind: 'record'; id: number; type: string }))[] = [];

    for (const p of snap.pages) {
      if (p.kind !== 'page' || !snap.visible.has(p.id)) continue;
      const eff = this.effective(p, snap);
      const parts = [eff.meta.seoDescription ?? '', ...this.deliveredElements(p, snap, opts).flatMap(({ type, data }) => fieldTexts(type.fields, data, typeFields))];
      const m = match(terms, eff.title, parts.filter(Boolean));
      if (m) hits.push({ kind: 'page', id: p.id, title: eff.title, path: snap.paths.get(p.id)!, lang: snap.lang, snippet: m.snippet, score: m.score });
    }
    for (const type of this.contentTypes.list()) {
      // Typen, die nur über Seiten nach außen gehen, tauchen in der Suche nicht auf
      if (type.kind !== 'record' || type.delivery === 'pages') continue;
      for (const rec of this.records.deliverableList(type.key, opts.preview, { limit: 1000, offset: 0 }).items) {
        const title = recordTitle(type.fields, rec.data, rec.id);
        const m = match(terms, title, fieldTexts(type.fields, rec.data, typeFields));
        if (m) hits.push({ kind: 'record', id: rec.id, type: type.key, title, snippet: m.snippet, score: m.score });
      }
    }
    return hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'de')).slice(0, limit);
  }

  private buildNavigation(snap: Snapshot): DeliveryNavItem[] {
    const build = (parentId: number | null): DeliveryNavItem[] =>
      (snap.children.get(parentId) ?? [])
        .filter((p) => p.kind !== 'folder' && !p.hiddenInNav && snap.visible.has(p.id))
        .map((p) => {
          const meta = this.effective(p, snap).meta;
          return {
            ...this.link(p, snap),
            kind: p.kind,
            ...(p.kind === 'link' ? { url: meta.linkUrl || '', newTab: meta.linkNewTab === true } : {}),
            children: build(p.id),
          };
        });
    const home = snap.pages.find((p) => p.isHome && snap.visible.has(p.id));
    const roots = build(null).filter((item) => item.id !== home?.id);
    return home ? [...build(home.id), ...roots] : roots;
  }

  /**
   * Verweise zwischen Datensätzen können sich vervielfachen (jeder verweist auf jeden → n³). Pro Antwort werden
   * deshalb höchstens RECORD_BUDGET verknüpfte Datensätze vollständig aufgelöst; darüber hinaus gibt es nur noch
   * die Kurzform (id, Typ, Titel) mit `partial: true`. Inhaltstypen und Datensätze werden pro Antwort nur einmal
   * nachgeschlagen – mit einer Datenbank auf einem anderen Rechner kostet sonst jeder einzelne Verweis einen Umlauf.
   */
  private readonly resolveState = new WeakMap<object, { left: number; recordsApi?: boolean; types: Map<string, ContentTypeDef | null>; records: Map<number, ReturnType<RecordService['deliverable']>> }>();
  private stateFor(opts: DeliveryOptions) {
    let state = this.resolveState.get(opts);
    if (!state) this.resolveState.set(opts, (state = { left: RECORD_BUDGET, types: new Map(), records: new Map() }));
    return state;
  }

  private resolveRecord(id: number, snap: Snapshot, opts: DeliveryOptions, cache: Map<number, MediaRecord | null>, depth: number) {
    const state = this.stateFor(opts);
    if (!state.records.has(id)) state.records.set(id, this.records.deliverable(id, opts.preview));
    const rec = state.records.get(id);
    if (!rec) return null;
    if (!state.types.has(rec.type)) state.types.set(rec.type, this.contentTypes.get(rec.type));
    const type = state.types.get(rec.type);
    if (!type) return null;
    const head = { id: rec.id, type: rec.type, title: recordTitle(type.fields, rec.data, rec.id), publishedAt: rec.publishedAt };
    // „Nur über Seiten“ gilt auch auf dem Umweg über einen anderen Datensatz der öffentlichen Liste
    if (state.left <= 0 || (state.recordsApi && type.delivery === 'pages')) return { ...head, data: {}, partial: true };
    state.left--;
    return {
      ...head,
      // Eigene Kopie je Verweis: Ändert eine Extension die fertige Seite, darf das nicht an anderer Stelle mitwirken
      data: this.resolveFields(type.fields, structuredClone(rec.data), snap, opts, cache, depth),
    };
  }

  /** Datensätze eines Typs für die Delivery-API (neueste zuerst) */
  recordList(typeKey: string, opts: DeliveryOptions, page: { limit: number; offset: number }) {
    const type = this.contentTypes.get(typeKey);
    if (!type || type.kind !== 'record' || type.delivery === 'pages') return null;
    const snap = this.snapshot(opts.preview, opts.lang, opts.env, opts.mounts);
    const cache = new Map<number, MediaRecord | null>();
    this.stateFor(opts).recordsApi = true;
    const list = this.records.deliverableList(typeKey, opts.preview, page);
    const items = list.items.map((rec) => ({
      id: rec.id,
      type: rec.type,
      title: recordTitle(type.fields, rec.data, rec.id),
      publishedAt: rec.publishedAt,
      updatedAt: rec.updatedAt,
      data: this.resolveFields(type.fields, rec.data, snap, opts, cache, 1),
    }));
    return { type: { key: type.key, name: type.name }, total: list.total, limit: page.limit, offset: page.offset, items };
  }

  record(typeKey: string, id: number, opts: DeliveryOptions) {
    const type = this.contentTypes.get(typeKey);
    // Nur über Seiten (als Verweis aus einem Element) – nicht einzeln abrufbar
    if (!type || type.kind !== 'record' || type.delivery === 'pages') return null;
    const rec = this.records.deliverable(id, opts.preview);
    if (!rec || rec.type !== typeKey) return null;
    this.stateFor(opts).recordsApi = true;
    const snap = this.snapshot(opts.preview, opts.lang, opts.env, opts.mounts);
    return {
      id: rec.id,
      type: rec.type,
      title: recordTitle(type.fields, rec.data, rec.id),
      publishedAt: rec.publishedAt,
      updatedAt: rec.updatedAt,
      data: this.resolveFields(type.fields, rec.data, snap, opts, new Map(), 1),
    };
  }

  private resolveMedia(id: number, opts: DeliveryOptions, cache: Map<number, MediaRecord | null>) {
    if (!cache.has(id)) cache.set(id, this.media.get(id));
    const m = cache.get(id);
    if (!m) return null;
    return {
      id: m.id,
      url: `${opts.baseUrl}${m.url}`,
      alt: m.alt,
      mime: m.mime,
      width: m.width,
      height: m.height,
      focus: { x: m.focusX ?? 0.5, y: m.focusY ?? 0.5 },
      name: m.originalName,
    };
  }

  private resolveFields(
    fields: FieldDef[],
    data: Record<string, unknown>,
    snap: Snapshot,
    opts: DeliveryOptions,
    cache: Map<number, MediaRecord | null>,
    depth = 0,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      const v = data[f.key];
      switch (f.type) {
        case 'media':
          out[f.key] = typeof v === 'number' ? this.resolveMedia(v, opts, cache) : null;
          break;
        case 'record': {
          // Verweise auf Datensätze: nur veröffentlichte (Vorschau: alle); Tiefe begrenzt gegen Zirkelbezüge
          const ids = (Array.isArray(v) ? v : v == null ? [] : [v]).filter((x): x is number => typeof x === 'number');
          const resolved = depth < 3 ? ids.map((id) => this.resolveRecord(id, snap, opts, cache, depth + 1)).filter((x) => x !== null) : [];
          out[f.key] = f.multiple ? resolved : (resolved[0] ?? null);
          break;
        }
        case 'link': {
          if (!isPlainObject(v)) out[f.key] = null;
          else if (v.type === 'page') {
            const target = snap.byId.get(v.pageId as number);
            out[f.key] =
              target && target.kind !== 'folder' && snap.visible.has(target.id)
                ? { type: 'page', pageId: target.id, path: snap.paths.get(target.id), title: this.effective(target, snap).title, newTab: !!v.newTab }
                : null;
          } else if (v.type === 'url' && typeof v.url === 'string' && isSafeUrl(v.url)) {
            out[f.key] = { type: 'url', url: v.url, newTab: !!v.newTab };
          } else out[f.key] = null;
          break;
        }
        case 'repeater':
          out[f.key] = Array.isArray(v)
            ? v.map((item) => {
                const resolved = this.resolveFields(f.fields ?? [], isPlainObject(item) ? item : {}, snap, opts, cache, depth);
                return isPlainObject(item) && typeof item._uid === 'string' ? { _uid: item._uid, ...resolved } : resolved;
              })
            : [];
          break;
        case 'blocks':
          out[f.key] =
            Array.isArray(v) && depth < 4
              ? (v as NestedBlock[]).flatMap((b) => {
                  const type = isPlainObject(b) ? this.contentTypes.get(b.type) : null;
                  if (!type) return [];
                  return [{ id: b._uid, type: b.type, data: this.resolveFields(type.fields, isPlainObject(b.data) ? b.data : {}, snap, opts, cache, depth + 1) }];
                })
              : [];
          break;
        // Gespeicherte Werte können aus einer Zeit stammen, als das Feld eine andere Art hatte (Typ geändert,
        // eingefrorene Version, wiederhergestellter Stand). Ausgeliefert wird nur, was zur heutigen Feldart passt –
        // ein Frontend, das Richtext erwartet, bekommt nie einen rohen String (und umgekehrt).
        case 'text':
        case 'textarea':
        case 'date':
          out[f.key] = typeof v === 'string' ? v : null;
          break;
        case 'richtext':
          out[f.key] = isPlainObject(v) && v.type === 'doc' ? v : null;
          break;
        case 'number':
          out[f.key] = typeof v === 'number' && Number.isFinite(v) ? v : null;
          break;
        case 'boolean':
          out[f.key] = typeof v === 'boolean' ? v : null;
          break;
        case 'select':
          out[f.key] = f.multiple
            ? Array.isArray(v)
              ? v.filter((x): x is string => typeof x === 'string')
              : v == null
                ? null
                : []
            : typeof v === 'string'
              ? v
              : null;
          break;
        default:
          out[f.key] = v ?? null;
      }
    }
    return out;
  }
}

export function normalizePath(raw: string): string {
  let path = raw.split('?')[0] ?? '/';
  try {
    path = decodeURIComponent(path);
  } catch {
    /* ungültige Kodierung → so lassen */
  }
  path = `/${path.split('/').filter(Boolean).join('/')}`.toLowerCase();
  return path.replace(/\.json$/, '') || '/';
}
