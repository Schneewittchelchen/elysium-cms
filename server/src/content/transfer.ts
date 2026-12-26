import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { HttpError, badRequest } from '../lib/errors';
import { SLUG_PATTERN, isPlainObject, isSafeUrl, slugify } from '../lib/text';
import { normalizeDataLoose, type FieldDef } from './fields';
import { contentTypeInputSchema, contentTypeKeySchema } from './content-types';
import { elementSettingsSchema } from './element-settings';
import type { PageMeta } from '../core/types';
import type { PageSnapshot } from './versions';
import { MAX_UPLOAD_BYTES } from './media';

// ---------------------------------------------------------------------------
// Eine Importdatei ist nicht vertrauenswürdig (sie kann von überall stammen). Alles, was sie mitbringt, läuft
// deshalb durch dieselben Prüfungen wie beim normalen Speichern – sonst kämen z. B. „javascript:“-Links,
// unbekannte Richtext-Knoten oder kaputte Felddefinitionen ungeprüft in die Datenbank und über die Delivery-API
// in die Frontends.
// ---------------------------------------------------------------------------

/** So tief darf ein importierter Seitenbaum höchstens sein */
const MAX_TREE_DEPTH = 60;

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const cleanTitle = (v: unknown) => text(v, 200) || 'Ohne Titel';
const cleanSlug = (slug: unknown, title: string) =>
  typeof slug === 'string' && slug.length <= 80 && SLUG_PATTERN.test(slug) ? slug : slugify(text(slug, 200) || title);
const cleanDate = (v: unknown) =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null;

/** Nur bekannte Meta-Schlüssel mit geprüften Werten (ogImage wird separat umgeschrieben). */
function cleanMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (text(meta.seoTitle, 200)) out.seoTitle = text(meta.seoTitle, 200);
  if (text(meta.seoDescription, 500)) out.seoDescription = text(meta.seoDescription, 500);
  if (text(meta.navTitle, 200)) out.navTitle = text(meta.navTitle, 200);
  if (typeof meta.noIndex === 'boolean') out.noIndex = meta.noIndex;
  if (typeof meta.linkNewTab === 'boolean') out.linkNewTab = meta.linkNewTab;
  if (typeof meta.linkUrl === 'string') out.linkUrl = isSafeUrl(meta.linkUrl) ? meta.linkUrl.trim() : '';
  if (typeof meta.ogImage === 'number') out.ogImage = meta.ogImage;
  return out;
}

/** Umgebungsnamen: kurze Texte, höchstens 20 */
const cleanEnvironments = (list: unknown) =>
  Array.isArray(list) ? [...new Set(list.map((e) => text(e, 40)).filter(Boolean))].slice(0, 20) : [];

function cleanSettings(settings: unknown): Record<string, unknown> {
  const parsed = elementSettingsSchema.safeParse(settings);
  if (!parsed.success) return {};
  // Globale Blöcke wandern nicht mit: Die Nummer zeigte hier auf einen fremden Block, dessen Inhalt statt des
  // importierten ausgeliefert würde. Das Element behält seinen eigenen (importierten) Inhalt.
  const { blockId: _blockId, ...rest } = parsed.data as Record<string, unknown>;
  return rest;
}

/**
 * Export/Import aller Inhalte als eine JSON-Datei.
 *  - „replace“: ersetzt Seiten, Elemente, Weiterleitungen (z. B. Staging → Live)
 *  - „merge“:   hängt die importierten Seiten unter eine Zielseite (z. B. Vorlagen übernehmen)
 * IDs werden neu vergeben; Seiten-Links und Medien in den Inhalten werden passend umgeschrieben.
 */

export const EXPORT_FORMAT = 'elysium-export';

/** Längste Base64-Form einer Datei im Import: so groß, wie ein Upload höchstens sein darf */
const MAX_FILE_BASE64 = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4;

const elementSchema = z.object({
  id: z.number(),
  type: z.string(),
  sorting: z.number(),
  data: z.record(z.string(), z.unknown()),
  hidden: z.boolean().default(false),
  settings: z.record(z.string(), z.unknown()).default({}),
  translations: z.array(z.object({ lang: z.string(), data: z.record(z.string(), z.unknown()) })).default([]),
});

const bundleSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  version: z.literal(1),
  exportedAt: z.string(),
  source: z.string().optional(),
  languages: z.array(z.object({ code: z.string(), name: z.string() })).optional(),
  contentTypes: z.array(z.object({ key: z.string(), name: z.string(), description: z.string().default(''), icon: z.string().default('Square'), group: z.string().default(''), kind: z.enum(['element', 'record']).default('element'), fields: z.array(z.any()) })).default([]),
  records: z
    .array(z.object({ id: z.number(), type: z.string(), data: z.record(z.string(), z.unknown()), publishedData: z.record(z.string(), z.unknown()).nullable().default(null), status: z.enum(['draft', 'published']), publishedAt: z.string().nullable().optional() }))
    .default([]),
  media: z
    .array(
      z.object({
        id: z.number(),
        originalName: z.string(),
        mime: z.string(),
        alt: z.string().default(''),
        focusX: z.number().nullable().optional(),
        focusY: z.number().nullable().optional(),
        folder: z.string().max(400).optional(),
        // Name im Ordner „uploads“ – ordnet im Export ohne Dateien vorhandene Dateien wieder zu; fehlt in Exporten vor 0.10
        filename: z.string().max(200).optional(),
        // Höchstens so lang wie die Base64-Form einer Datei mit der Upload-Grenze – geprüft, bevor etwas entschlüsselt wird
        file: z.string().max(MAX_FILE_BASE64, 'Die Datei ist zu groß (max. 25 MB).').optional(),
      }),
    )
    .default([]),
  pages: z.array(
    z.object({
      id: z.number(),
      parentId: z.number().nullable(),
      sorting: z.number(),
      title: z.string(),
      slug: z.string(),
      kind: z.enum(['page', 'folder', 'link']),
      status: z.enum(['draft', 'published']),
      hiddenInNav: z.boolean(),
      isHome: z.boolean(),
      meta: z.record(z.string(), z.unknown()),
      publishAt: z.string().nullable().optional(),
      unpublishAt: z.string().nullable().optional(),
      environments: z.array(z.string()).optional(),
      // Fehlt in Exporten vor 0.10 – dann zählt der Tag des Imports
      publishedAt: z.string().nullable().optional(),
      translations: z.array(z.object({ lang: z.string(), title: z.string(), slug: z.string(), meta: z.record(z.string(), z.unknown()), status: z.enum(['draft', 'published']) })).default([]),
      elements: z.array(elementSchema).default([]),
      // Veröffentlichter Stand, wenn die Seite offene Änderungen hat (`elements` ist die Arbeitskopie); fehlt in Exporten vor 0.10
      liveElements: z.array(elementSchema).optional(),
    }),
  ),
  redirects: z
    .array(z.object({ fromPath: z.string(), toPageId: z.number().nullable(), toLang: z.string().default(''), toUrl: z.string().nullable(), statusCode: z.number(), auto: z.boolean() }))
    .default([]),
});

export type ExportBundle = z.infer<typeof bundleSchema>;

/**
 * Höchstens so viele Bytes an Dateien in einem Export mit Dateien. Er entsteht als ein einziger Text im Speicher
 * (Base64 macht ein Drittel mehr daraus, beim Erzeugen liegen Dateien, Base64 und JSON zugleich im Speicher – grob das
 * Vierfache, bei 150 MB also rund 600 MB). Darüber droht auf kleinen Servern der Speicher überzulaufen.
 */
export const exportLimits = { fileBytes: 150 * 1024 * 1024 };

/** Wirft mit verständlichem Grund, wenn ein Export mit Dateien zu groß würde (auch vorab abfragbar) */
export function assertExportSize(ctx: AppContext) {
  const total = (ctx.db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM media').get() as { n: number }).n;
  if (total > exportLimits.fileBytes) {
    throw new HttpError(
      413,
      'EXPORT_TOO_LARGE',
      'Für einen Export mit Dateien sind es zu viele Dateien (zusammen über 150 MB). Exportiere ohne Dateien und kopiere den Ordner „uploads“ vor dem Import auf den anderen Server – oder lege unter Einstellungen → Sicherungen eine Sicherung an, sie enthält alles.',
    );
  }
}

export function exportContent(ctx: AppContext, opts: { withFiles: boolean }): ExportBundle {
  if (opts.withFiles) assertExportSize(ctx);
  const site = ctx.settings.site();
  const pages = ctx.pages.all();
  const usedMedia = ctx.media.list({ limit: 100_000, offset: 0 }).items;
  const folderPaths = new Map(ctx.media.folders().map((f) => [f.id, f.path.join('/')]));
  return {
    format: EXPORT_FORMAT,
    version: 1,
    exportedAt: now(),
    source: site.name,
    languages: site.languages,
    contentTypes: ctx.contentTypes
      .list()
      .filter((t) => !t.readOnly)
      .map((t) => ({ key: t.key, name: t.name, description: t.description, icon: t.icon, group: t.group, kind: t.kind, fields: t.fields })),
    records: (ctx.db.prepare('SELECT id, type_key, data, published_data, status, published_at FROM records ORDER BY id').all() as { id: number; type_key: string; data: string; published_data: string | null; status: string; published_at: string | null }[]).map(
      (r) => ({
        id: r.id,
        type: r.type_key,
        data: JSON.parse(r.data) as Record<string, unknown>,
        publishedData: r.published_data ? (JSON.parse(r.published_data) as Record<string, unknown>) : null,
        status: r.status === 'published' ? ('published' as const) : ('draft' as const),
        publishedAt: r.published_at,
      }),
    ),
    media: usedMedia.map((m) => ({
      id: m.id,
      originalName: m.originalName,
      filename: m.filename,
      mime: m.mime,
      alt: m.alt,
      focusX: m.focusX,
      focusY: m.focusY,
      ...(m.folderId !== null && folderPaths.has(m.folderId) ? { folder: folderPaths.get(m.folderId) } : {}),
      ...(opts.withFiles && fs.existsSync(ctx.media.filePath(m)) ? { file: fs.readFileSync(ctx.media.filePath(m)).toString('base64') } : {}),
    })),
    pages: pages.map((p) => {
      const els = ctx.elements.forPage(p.id);
      const live = p.status === 'published' && p.contentChanged && p.liveVersionId ? ctx.versions.snapshot(p.liveVersionId).snapshot : null;
      return {
        id: p.id,
        parentId: p.parentId,
        sorting: p.sorting,
        title: p.title,
        slug: p.slug,
        kind: p.kind,
        status: p.status,
        hiddenInNav: p.hiddenInNav,
        isHome: p.isHome,
        meta: p.meta as Record<string, unknown>,
        publishAt: p.publishAt,
        unpublishAt: p.unpublishAt,
        environments: p.environments,
        publishedAt: p.publishedAt,
        translations: ctx.translations.forPage(p.id).map((t) => ({ lang: t.lang, title: t.title, slug: t.slug, meta: t.meta as Record<string, unknown>, status: t.status })),
        elements: els.map((e) => ({
          id: e.id,
          type: e.type,
          sorting: e.sorting,
          data: e.data,
          hidden: e.hidden,
          settings: e.settings as Record<string, unknown>,
          translations: (ctx.db.prepare('SELECT lang, data FROM element_translations WHERE element_id = ?').all(e.id) as { lang: string; data: string }[]).map(
            (t) => ({ lang: t.lang, data: JSON.parse(t.data) as Record<string, unknown> }),
          ),
        })),
        ...(live
          ? {
              liveElements: live.elements.map((e) => {
                // Globaler Block: Besucher sehen seinen heutigen Inhalt, nicht den beim Veröffentlichen eingefrorenen
                const block = e.settings?.blockId ? ctx.library.block(e.settings.blockId) : null;
                return {
                  id: e.id,
                  type: block?.type ?? e.type,
                  sorting: e.sorting,
                  data: block?.data ?? e.data,
                  hidden: e.hidden,
                  settings: (e.settings ?? {}) as Record<string, unknown>,
                  translations: Object.entries(block?.translations ?? e.translations ?? {}).map(([lang, data]) => ({ lang, data })),
                };
              }),
            }
          : {}),
      };
    }),
    redirects: ctx.redirects.list().map((r) => ({ fromPath: r.fromPath, toPageId: r.toPageId, toLang: r.toLang, toUrl: r.toUrl, statusCode: r.statusCode, auto: r.auto })),
  };
}

export interface ImportResult {
  pages: number;
  elements: number;
  media: number;
  contentTypes: number;
  records: number;
  redirects: number;
  /** Übersetzungen, deren Adresse schon belegt war: neue Adresse, als Entwurf */
  translationsMoved: number;
  /** Was nicht mitkam (fehlende Sprachen, Inhaltstypen, Dateien, Weiterleitungen): Satz mit Platzhaltern `{0}` und Werte, damit ihn die Oberfläche übersetzen kann */
  warnings: { text: string; args: string[] }[];
}

/** Felder (auch in Wiederholungen), die es am Ziel nicht gibt */
function missingFields(from: FieldDef[], to: FieldDef[]): string[] {
  return from.flatMap((f) => {
    const there = to.find((x) => x.key === f.key);
    if (!there) return [f.label];
    return f.type === 'repeater' && there.type === 'repeater' ? missingFields(f.fields ?? [], there.fields ?? []).map((label) => `${f.label} → ${label}`) : [];
  });
}

export function importContent(
  ctx: AppContext,
  raw: unknown,
  opts: { mode: 'replace' | 'merge'; parentId?: number | null; userId: number | null; keepStatus?: boolean },
): ImportResult {
  const parsed = bundleSchema.safeParse(raw);
  if (!parsed.success) throw badRequest('Das ist keine gültige Elysium-CMS-Exportdatei.', { issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) });
  const bundle = parsed.data;
  const result: ImportResult = { pages: 0, elements: 0, media: 0, contentTypes: 0, records: 0, redirects: 0, translationsMoved: 0, warnings: [] };
  if (opts.mode === 'merge' && opts.parentId != null && !ctx.pages.exists(opts.parentId)) throw badRequest('Zielseite existiert nicht.');

  // 0. Inhaltstypen prüfen, bevor irgendetwas geschrieben wird (gleiche Regeln wie beim Anlegen im Backend)
  const types = bundle.contentTypes.map((t) => {
    const key = contentTypeKeySchema.safeParse(t.key);
    const def = contentTypeInputSchema.safeParse({ name: t.name, description: t.description, icon: t.icon, group: t.group, kind: t.kind, fields: t.fields });
    if (!key.success || !def.success) {
      const issue = (key.success ? def.error : key.error)?.issues[0];
      throw badRequest(`Der Inhaltstyp „${String(t.key).slice(0, 60)}“ in der Datei ist ungültig${issue ? `: ${issue.path.join('.')} ${issue.message}` : ''}.`);
    }
    return { key: key.data, ...def.data };
  });

  // 1. Medien (Dateien werden wie beim Upload geprüft – Magic Bytes)
  // Seitenbaum vorab prüfen: Jede Seite muss von der Wurzel aus erreichbar sein (kein Zyklus) und der Baum darf
  // nicht absurd tief sein – sonst würde „ersetzen“ erst alles löschen und dann nichts (oder nur einen Teil) einfügen.
  {
    const byId = new Map(bundle.pages.map((p) => [p.id, p]));
    if (byId.size !== bundle.pages.length) throw badRequest('Die Datei enthält Seiten mit doppelter ID.');
    for (const p of bundle.pages) {
      let depth = 0;
      for (let cursor = p; cursor.parentId !== null && byId.has(cursor.parentId); cursor = byId.get(cursor.parentId)!) {
        if (++depth > MAX_TREE_DEPTH) throw badRequest('Der Seitenbaum der Datei ist fehlerhaft (Schleife oder zu tief verschachtelt).');
      }
    }
  }

  const mediaMap = new Map<number, number>();
  /** Nur die in diesem Import angelegten Dateien – beim Aufräumen darf keine vorhandene verschwinden */
  const storedMedia: number[] = [];
  /** Export ohne Dateien: Gibt es die Datei hier schon (in den Medien oder nur im Ordner „uploads“)? */
  const localFile = (m: (typeof bundle.media)[number]): number | Buffer | null => {
    if (!m.filename || !/^[A-Za-z0-9]+\.[a-z0-9]{2,5}$/.test(m.filename)) return null;
    const existing = ctx.media.getByFilename(m.filename);
    if (existing) return existing.mime === m.mime ? existing.id : null;
    const file = path.join(ctx.media.uploadsDir, m.filename);
    try {
      const stat = fs.lstatSync(file);
      return stat.isFile() && stat.size <= MAX_UPLOAD_BYTES ? fs.readFileSync(file) : null;
    } catch {
      return null;
    }
  };
  let filesMissing = 0;
  // Auch das Ablegen der Dateien gehört in den geschützten Teil: Ist die dritte Datei ungültig, dürfen die ersten
  // beiden nicht liegen bleiben (sonst ließe sich mit kaputten Importen der Speicher füllen).
  try {
    for (const m of bundle.media) {
      const source = m.file ? Buffer.from(m.file, 'base64') : localFile(m);
      if (typeof source === 'number') mediaMap.set(m.id, source);
      if (source === null) filesMissing++;
      if (source === null || typeof source === 'number') continue;
      const stored = ctx.media.store(source, m.originalName, opts.userId, m.folder ? ctx.media.folderByPath(m.folder, true) : null);
      storedMedia.push(stored.id);
      ctx.media.update(stored.id, { alt: m.alt, focusX: m.focusX ?? null, focusY: m.focusY ?? null });
      mediaMap.set(m.id, stored.id);
      result.media++;
    }
    ctx.db.transaction(() => importInto())();
  } catch (err) {
    // Die Dateien wurden vor der Transaktion abgelegt – schlägt der Rest fehl, bleiben keine Waisen zurück
    for (const id of storedMedia) {
      try {
        ctx.media.delete(id);
      } catch {
        /* schon weg */
      }
    }
    throw err;
  }
  if (filesMissing) result.warnings.push({ text: '{0} Datei(en) fehlen in der Exportdatei und auf diesem Server – wo sie verwendet wurden, ist das Bild jetzt leer.', args: [String(filesMissing)] });
  return result;

  function importInto() {
    // 2. Inhaltstypen
    for (const { key, ...def } of types) {
      const existing = ctx.contentTypes.get(key);
      if (!existing) {
        ctx.contentTypes.create(key, def);
        result.contentTypes++;
      } else if (opts.mode === 'replace' && !existing.readOnly) {
        ctx.contentTypes.update(key, def);
        result.contentTypes++;
      }
    }

    if (opts.mode === 'replace') {
      // Erst den Baum auflösen: MySQL löscht höchstens 15 Ebenen in einem Zug
      ctx.db.prepare('UPDATE pages SET parent_id = NULL').run();
      ctx.db.prepare('DELETE FROM pages').run();
      ctx.db.prepare('DELETE FROM redirects').run();
      ctx.db.prepare('DELETE FROM records').run();
    }

    // 3. Seiten – Eltern vor Kindern einfügen
    const pageMap = new Map<number, number>();
    const byParent = new Map<number | null, typeof bundle.pages>();
    const ids = new Set(bundle.pages.map((p) => p.id));
    for (const p of bundle.pages) {
      const parent = p.parentId !== null && ids.has(p.parentId) ? p.parentId : null;
      byParent.set(parent, [...(byParent.get(parent) ?? []), p]);
    }
    const insertPage = ctx.db.prepare(
      `INSERT INTO pages (parent_id, sorting, title, slug, kind, status, hidden_in_nav, is_home, meta, publish_at, unpublish_at, environments,
         created_by, updated_by, created_at, updated_at, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const ts = now();
    let rootOffset = opts.mode === 'merge' ? (ctx.db.prepare('SELECT COUNT(*) AS c FROM pages WHERE parent_id IS ?').get(opts.parentId ?? null) as { c: number }).c : 0;

    const insertLevel = (oldParent: number | null, newParent: number | null) => {
      const list = (byParent.get(oldParent) ?? []).sort((a, b) => a.sorting - b.sorting);
      for (const p of list) {
        const title = cleanTitle(p.title);
        let slug = cleanSlug(p.slug, title);
        if (opts.mode === 'merge') slug = ctx.pages.freeSlug(newParent, slug);
        const sorting = oldParent === null ? rootOffset++ : p.sorting;
        const res = insertPage.run(
          newParent,
          sorting,
          title,
          slug,
          p.kind,
          opts.mode === 'merge' && !opts.keepStatus ? 'draft' : p.status,
          p.hiddenInNav ? 1 : 0,
          opts.mode === 'merge' ? 0 : p.isHome ? 1 : 0,
          JSON.stringify(cleanMeta(p.meta)),
          cleanDate(p.publishAt),
          cleanDate(p.unpublishAt),
          JSON.stringify(cleanEnvironments(p.environments)),
          opts.userId,
          opts.userId,
          ts,
          ts,
          p.status === 'published' && (opts.mode === 'replace' || opts.keepStatus) ? (cleanDate(p.publishedAt) ?? ts) : null,
        );
        pageMap.set(p.id, Number(res.lastInsertRowid));
        result.pages++;
        insertLevel(p.id, Number(res.lastInsertRowid));
      }
    };
    insertLevel(null, opts.mode === 'merge' ? (opts.parentId ?? null) : null);
    if (result.pages !== bundle.pages.length) throw badRequest('Der Seitenbaum der Datei ist fehlerhaft – es wurde nichts geändert.');

    // 4. Datensätze: erst anlegen (IDs vergeben), Inhalte werden unten mit umgeschriebenen IDs gesetzt
    const recordMap = new Map<number, number>();
    const insertRecord = ctx.db.prepare(
      "INSERT INTO records (type_key, data, status, created_by, updated_by, created_at, updated_at) VALUES (?, '{}', 'draft', ?, ?, ?, ?)",
    );
    for (const r of bundle.records) {
      if (ctx.contentTypes.get(r.type)?.kind !== 'record') continue;
      recordMap.set(r.id, Number(insertRecord.run(r.type, opts.userId, opts.userId, ts, ts).lastInsertRowid));
    }

    // 5. Inhalte mit umgeschriebenen IDs
    const remap = (fields: FieldDef[], data: Record<string, unknown>, depth = 0): Record<string, unknown> => {
      const out: Record<string, unknown> = { ...data };
      for (const f of fields) {
        const v = data[f.key];
        if (f.type === 'media') out[f.key] = typeof v === 'number' ? (mediaMap.get(v) ?? null) : null;
        else if (f.type === 'record') {
          const ids = (Array.isArray(v) ? v : v == null ? [] : [v]).map((x) => recordMap.get(Number(x))).filter((x): x is number => !!x);
          out[f.key] = f.multiple ? ids : (ids[0] ?? null);
        }
        else if (f.type === 'link' && isPlainObject(v) && v.type === 'page') {
          const id = pageMap.get(Number(v.pageId));
          out[f.key] = id ? { ...v, pageId: id } : null;
        } else if (f.type === 'repeater' && Array.isArray(v)) {
          out[f.key] = v.map((item) => (isPlainObject(item) ? remap(f.fields ?? [], item, depth) : item));
        } else if (f.type === 'blocks' && Array.isArray(v) && depth < 4) {
          out[f.key] = v.map((b) => {
            const t = isPlainObject(b) && typeof b.type === 'string' ? ctx.contentTypes.get(b.type) : null;
            return t && isPlainObject(b) && isPlainObject(b.data) ? { ...b, data: remap(t.fields, b.data, depth + 1) } : b;
          });
        }
      }
      return out;
    };
    const remapMeta = (meta: Record<string, unknown>): PageMeta =>
      ({ ...cleanMeta(meta), ogImage: typeof meta.ogImage === 'number' ? (mediaMap.get(meta.ogImage) ?? null) : null }) as PageMeta;
    /**
     * IDs umschreiben und danach wie beim Speichern säubern: unbekannte Schlüssel fallen weg, Richtext wird gegen
     * die Whitelist neu aufgebaut, Links müssen ein erlaubtes Schema haben. Ohne (aktiven) Inhaltstyp gibt es keine
     * Felder, gegen die geprüft werden könnte – dann wird nichts übernommen.
     */
    const lostValues = new Set<string>();
    const importValues = { ...ctx.values, onLost: (label: string) => void lostValues.add(label) };
    const cleanData = (fields: FieldDef[], data: Record<string, unknown>) => normalizeDataLoose(fields, remap(fields, data), importValues);

    const insertEl = ctx.db.prepare(
      `INSERT INTO content_elements (page_id, type_key, sorting, data, hidden, settings, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertElTr = ctx.db.prepare('INSERT INTO element_translations (element_id, lang, data, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)');
    const insertPageTr = ctx.db.prepare(
      'INSERT INTO page_translations (page_id, lang, title, slug, meta, status, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const updMeta = ctx.db.prepare('UPDATE pages SET meta = ? WHERE id = ?');
    const langs = new Set(ctx.settings.site().languages.map((l) => l.code));
    const lostLanguages = new Set<string>();
    const lostTypes = new Set<string>();
    for (const r of bundle.records) if (!recordMap.has(r.id)) lostTypes.add(r.type);

    type BundleElement = z.infer<typeof elementSchema>;
    /** Elemente einer Seite in die Arbeitskopie schreiben und die neuen IDs nennen */
    const insertElements = (pageId: number, list: BundleElement[]) => {
      const ids = new Map<number, number>();
      for (const e of list) {
        if (!contentTypeKeySchema.safeParse(e.type).success) continue;
        const type = ctx.contentTypes.get(e.type);
        if (!type) lostTypes.add(e.type);
        const fields = type?.fields ?? [];
        const res = insertEl.run(pageId, e.type, e.sorting, JSON.stringify(cleanData(fields, e.data)), e.hidden ? 1 : 0, JSON.stringify(cleanSettings(e.settings)), opts.userId, opts.userId, ts, ts);
        const id = Number(res.lastInsertRowid);
        ids.set(e.id, id);
        for (const t of e.translations) {
          if (langs.has(t.lang)) insertElTr.run(id, t.lang, JSON.stringify(cleanData(fields, t.data)), opts.userId, ts);
          else lostLanguages.add(t.lang);
        }
      }
      return ids;
    };
    /** Veröffentlichter Stand mit denselben Prüfungen und den neuen IDs – was es im Entwurf nicht mehr gibt, bekommt eine freie */
    const liveSnapshot = (list: BundleElement[], ids: Map<number, number>, pageId: number): PageSnapshot => {
      const missing = list.filter((e) => !ids.has(e.id));
      // Nummern holen: kurz anlegen und gleich wieder löschen (die Datenbank vergibt sie nicht noch einmal)
      for (const [old, id] of insertElements(pageId, missing)) {
        ids.set(old, id);
        ctx.db.prepare('DELETE FROM content_elements WHERE id = ?').run(id);
      }
      return {
        elements: list
          .filter((e) => ids.has(e.id))
          .map((e, i) => {
            const fields = ctx.contentTypes.get(e.type)?.fields ?? [];
            return {
              id: ids.get(e.id)!,
              type: e.type,
              sorting: i,
              data: cleanData(fields, e.data),
              hidden: e.hidden,
              settings: cleanSettings(e.settings) as PageSnapshot['elements'][number]['settings'],
              translations: Object.fromEntries(e.translations.filter((t) => langs.has(t.lang)).map((t) => [t.lang, cleanData(fields, t.data)])),
            };
          }),
      };
    };

    const updRecord = ctx.db.prepare('UPDATE records SET data = ?, published_data = ?, status = ?, published_at = ? WHERE id = ?');
    for (const r of bundle.records) {
      const newId = recordMap.get(r.id);
      if (!newId) continue;
      const fields = ctx.contentTypes.get(r.type)?.fields ?? [];
      const live = r.status === 'published' && (opts.mode === 'replace' || opts.keepStatus);
      updRecord.run(
        JSON.stringify(cleanData(fields, r.data)),
        r.publishedData && live ? JSON.stringify(cleanData(fields, r.publishedData)) : null,
        live ? 'published' : 'draft',
        live ? (cleanDate(r.publishedAt) ?? ts) : null,
        newId,
      );
      result.records++;
    }

    for (const p of bundle.pages) {
      const newId = pageMap.get(p.id)!;
      updMeta.run(JSON.stringify(remapMeta(p.meta)), newId);
      for (const t of p.translations) {
        if (!langs.has(t.lang)) {
          lostLanguages.add(t.lang);
          continue;
        }
        const trTitle = cleanTitle(t.title);
        insertPageTr.run(newId, t.lang, trTitle, cleanSlug(t.slug, trTitle), JSON.stringify(remapMeta(t.meta)), opts.mode === 'merge' && !opts.keepStatus ? 'draft' : t.status, opts.userId, ts);
      }
      const ids = insertElements(newId, p.elements);
      result.elements += ids.size;
      // Offene Änderungen bleiben offen: Live geht der veröffentlichte Stand, nicht die Arbeitskopie
      const live = p.status === 'published' && (opts.mode === 'replace' || opts.keepStatus);
      if (live && p.kind === 'page' && p.liveElements) ctx.versions.importLive(newId, liveSnapshot(p.liveElements, ids, newId), opts.userId);
    }

    // 6. Weiterleitungen (nur beim Ersetzen – sonst kollidieren Pfade)
    let redirectsSkipped = 0;
    if (opts.mode === 'replace') {
      for (const r of bundle.redirects) {
        const toPageId = r.toPageId ? (pageMap.get(r.toPageId) ?? null) : null;
        if (!toPageId && !r.toUrl) continue;
        // Unsichere Ziele (z. B. „javascript:“) und ungültige Einträge nicht übernehmen – der übrige Import läuft weiter
        try {
          if (r.toUrl && !isSafeUrl(r.toUrl)) throw badRequest('Unsicheres Ziel');
          // Ältere Exporte können beides enthalten – wie bisher gewinnt die Adresse
          ctx.redirects.create({ fromPath: r.fromPath, toPageId: r.toUrl ? null : toPageId, toLang: r.toLang, toUrl: r.toUrl, statusCode: r.statusCode }, r.auto);
          result.redirects++;
        } catch (err) {
          if (!(err instanceof HttpError)) throw err;
          redirectsSkipped++;
        }
      }
    }
    if (lostLanguages.size) result.warnings.push({ text: 'Übersetzungen in {0} fehlen: Diese Sprache(n) gibt es hier nicht. Lege sie in den Einstellungen an und importiere noch einmal.', args: [[...lostLanguages].sort().join(', ')] });
    if (lostTypes.size) result.warnings.push({ text: 'Inhalte dieser Inhaltstypen fehlen, weil es sie hier nicht gibt (vielleicht ist eine Extension ausgeschaltet): {0}.', args: [[...lostTypes].sort().slice(0, 20).join(', ')] });
    // Beim Hinzufügen gelten die Inhaltstypen von hier – Felder, die nur die Datei kennt, haben keinen Platz
    const used = new Set([...bundle.records.map((r) => r.type), ...bundle.pages.flatMap((p) => [...p.elements, ...(p.liveElements ?? [])].map((e) => e.type))]);
    const lostFields = types.flatMap((t) => {
      const here = ctx.contentTypes.get(t.key);
      return here && used.has(t.key) ? missingFields(t.fields, here.fields).map((label) => `${here.name}: ${label}`) : [];
    });
    if (lostFields.length) result.warnings.push({ text: 'Diese Felder gibt es hier nicht, ihre Inhalte fehlen: {0}.', args: [lostFields.slice(0, 20).join(', ')] });
    if (lostValues.size) result.warnings.push({ text: 'In diesen Feldern passten Inhalte nicht zu den Regeln dieser Website und sind jetzt leer: {0}.', args: [[...lostValues].sort().slice(0, 20).join(', ')] });
    const theirDefault = bundle.languages?.[0]?.code;
    if (theirDefault && theirDefault !== ctx.settings.defaultLanguage()) {
      result.warnings.push({ text: 'Die Standardsprache der Datei ist {0}, hier ist es {1}: Titel und Texte aus {0} stehen jetzt als {1} da. Stell in den Einstellungen dieselbe Standardsprache ein und importiere noch einmal.', args: [theirDefault, ctx.settings.defaultLanguage()] });
    }
    if (redirectsSkipped) result.warnings.push({ text: '{0} Weiterleitung(en) hatten ein ungültiges Ziel und wurden ausgelassen.', args: [String(redirectsSkipped)] });

    // Übersetzte Adressen, die es schon gibt (z. B. beim Hinzufügen des eigenen Exports): Die importierte Übersetzung weicht aus
    const def = ctx.settings.defaultLanguage();
    result.translationsMoved = ctx.translations.makeRoom([...langs].filter((l) => l !== def), [...pageMap.values()]).length;
    ctx.pages.assertPathsValid([...pageMap.values()]);
    // Veröffentlicht importierte Seiten: Stand als Live-Version einfrieren
    ctx.versions.ensureLive();
  }
}
