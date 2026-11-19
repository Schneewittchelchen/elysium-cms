import fs from 'node:fs';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now } from '../db/connection';
import { badRequest } from '../lib/errors';
import { isPlainObject } from '../lib/text';
import type { FieldDef } from './fields';
import type { PageMeta } from '../core/types';

/**
 * Export/Import aller Inhalte als eine JSON-Datei.
 *  - „replace“: ersetzt Seiten, Elemente, Weiterleitungen (z. B. Staging → Live)
 *  - „merge“:   hängt die importierten Seiten unter eine Zielseite (z. B. Vorlagen übernehmen)
 * IDs werden neu vergeben; Seiten-Links und Medien in den Inhalten werden passend umgeschrieben.
 */

export const EXPORT_FORMAT = 'mediend-export';

const bundleSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  version: z.literal(1),
  exportedAt: z.string(),
  source: z.string().optional(),
  languages: z.array(z.object({ code: z.string(), name: z.string() })).optional(),
  contentTypes: z.array(z.object({ key: z.string(), name: z.string(), description: z.string().default(''), icon: z.string().default('Square'), group: z.string().default(''), kind: z.enum(['element', 'record']).default('element'), fields: z.array(z.any()) })).default([]),
  records: z
    .array(z.object({ id: z.number(), type: z.string(), data: z.record(z.string(), z.unknown()), publishedData: z.record(z.string(), z.unknown()).nullable().default(null), status: z.enum(['draft', 'published']) }))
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
        file: z.string().optional(),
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
      translations: z.array(z.object({ lang: z.string(), title: z.string(), slug: z.string(), meta: z.record(z.string(), z.unknown()), status: z.enum(['draft', 'published']) })).default([]),
      elements: z
        .array(
          z.object({
            id: z.number(),
            type: z.string(),
            sorting: z.number(),
            data: z.record(z.string(), z.unknown()),
            hidden: z.boolean().default(false),
            settings: z.record(z.string(), z.unknown()).default({}),
            translations: z.array(z.object({ lang: z.string(), data: z.record(z.string(), z.unknown()) })).default([]),
          }),
        )
        .default([]),
    }),
  ),
  redirects: z
    .array(z.object({ fromPath: z.string(), toPageId: z.number().nullable(), toLang: z.string().default(''), toUrl: z.string().nullable(), statusCode: z.number(), auto: z.boolean() }))
    .default([]),
});

export type ExportBundle = z.infer<typeof bundleSchema>;

export function exportContent(ctx: AppContext, opts: { withFiles: boolean }): ExportBundle {
  const site = ctx.settings.site();
  const pages = ctx.pages.all();
  const usedMedia = ctx.media.list({ limit: 100_000, offset: 0 }).items;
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
    records: (ctx.db.prepare('SELECT id, type_key, data, published_data, status FROM records ORDER BY id').all() as { id: number; type_key: string; data: string; published_data: string | null; status: string }[]).map(
      (r) => ({
        id: r.id,
        type: r.type_key,
        data: JSON.parse(r.data) as Record<string, unknown>,
        publishedData: r.published_data ? (JSON.parse(r.published_data) as Record<string, unknown>) : null,
        status: r.status === 'published' ? ('published' as const) : ('draft' as const),
      }),
    ),
    media: usedMedia.map((m) => ({
      id: m.id,
      originalName: m.originalName,
      mime: m.mime,
      alt: m.alt,
      focusX: m.focusX,
      focusY: m.focusY,
      ...(opts.withFiles && fs.existsSync(ctx.media.filePath(m)) ? { file: fs.readFileSync(ctx.media.filePath(m)).toString('base64') } : {}),
    })),
    pages: pages.map((p) => {
      const els = ctx.elements.forPage(p.id);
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
}

export function importContent(
  ctx: AppContext,
  raw: unknown,
  opts: { mode: 'replace' | 'merge'; parentId?: number | null; userId: number | null; keepStatus?: boolean },
): ImportResult {
  const parsed = bundleSchema.safeParse(raw);
  if (!parsed.success) throw badRequest('Das ist keine gültige Mediend-Exportdatei.', { issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) });
  const bundle = parsed.data;
  const result: ImportResult = { pages: 0, elements: 0, media: 0, contentTypes: 0, records: 0, redirects: 0 };
  if (opts.mode === 'merge' && opts.parentId != null && !ctx.pages.exists(opts.parentId)) throw badRequest('Zielseite existiert nicht.');

  // 1. Medien (Dateien werden wie beim Upload geprüft – Magic Bytes)
  const mediaMap = new Map<number, number>();
  for (const m of bundle.media) {
    if (!m.file) continue;
    const stored = ctx.media.store(Buffer.from(m.file, 'base64'), m.originalName, opts.userId);
    ctx.media.update(stored.id, { alt: m.alt, focusX: m.focusX ?? null, focusY: m.focusY ?? null });
    mediaMap.set(m.id, stored.id);
    result.media++;
  }

  ctx.db.transaction(() => {
    // 2. Inhaltstypen
    for (const t of bundle.contentTypes) {
      const existing = ctx.contentTypes.get(t.key);
      if (!existing) {
        ctx.contentTypes.create(t.key, { name: t.name, description: t.description, icon: t.icon, group: t.group, fields: t.fields as FieldDef[] });
        result.contentTypes++;
      } else if (opts.mode === 'replace' && !existing.readOnly) {
        ctx.contentTypes.update(t.key, { name: t.name, description: t.description, icon: t.icon, group: t.group, fields: t.fields as FieldDef[] });
        result.contentTypes++;
      }
    }

    if (opts.mode === 'replace') {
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
        let slug = p.slug;
        if (opts.mode === 'merge') slug = ctx.pages.freeSlug(newParent, p.slug);
        const sorting = oldParent === null ? rootOffset++ : p.sorting;
        const res = insertPage.run(
          newParent,
          sorting,
          p.title,
          slug,
          p.kind,
          opts.mode === 'merge' && !opts.keepStatus ? 'draft' : p.status,
          p.hiddenInNav ? 1 : 0,
          opts.mode === 'merge' ? 0 : p.isHome ? 1 : 0,
          JSON.stringify(p.meta),
          p.publishAt ?? null,
          p.unpublishAt ?? null,
          JSON.stringify(p.environments ?? []),
          opts.userId,
          opts.userId,
          ts,
          ts,
          p.status === 'published' && (opts.mode === 'replace' || opts.keepStatus) ? ts : null,
        );
        pageMap.set(p.id, Number(res.lastInsertRowid));
        result.pages++;
        insertLevel(p.id, Number(res.lastInsertRowid));
      }
    };
    insertLevel(null, opts.mode === 'merge' ? (opts.parentId ?? null) : null);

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
      ({ ...meta, ogImage: typeof meta.ogImage === 'number' ? (mediaMap.get(meta.ogImage) ?? null) : null }) as PageMeta;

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

    const updRecord = ctx.db.prepare('UPDATE records SET data = ?, published_data = ?, status = ?, published_at = ? WHERE id = ?');
    for (const r of bundle.records) {
      const newId = recordMap.get(r.id);
      if (!newId) continue;
      const fields = ctx.contentTypes.get(r.type)?.fields ?? [];
      const live = r.status === 'published' && (opts.mode === 'replace' || opts.keepStatus);
      updRecord.run(
        JSON.stringify(remap(fields, r.data)),
        r.publishedData && live ? JSON.stringify(remap(fields, r.publishedData)) : null,
        live ? 'published' : 'draft',
        live ? ts : null,
        newId,
      );
      result.records++;
    }

    for (const p of bundle.pages) {
      const newId = pageMap.get(p.id)!;
      updMeta.run(JSON.stringify(remapMeta(p.meta)), newId);
      for (const t of p.translations) {
        if (!langs.has(t.lang)) continue;
        insertPageTr.run(newId, t.lang, t.title, t.slug, JSON.stringify(remapMeta(t.meta)), opts.mode === 'merge' && !opts.keepStatus ? 'draft' : t.status, opts.userId, ts);
      }
      for (const e of p.elements) {
        const fields = ctx.contentTypes.get(e.type)?.fields ?? [];
        const res = insertEl.run(newId, e.type, e.sorting, JSON.stringify(remap(fields, e.data)), e.hidden ? 1 : 0, JSON.stringify(e.settings), opts.userId, opts.userId, ts, ts);
        result.elements++;
        for (const t of e.translations) if (langs.has(t.lang)) insertElTr.run(Number(res.lastInsertRowid), t.lang, JSON.stringify(remap(fields, t.data)), opts.userId, ts);
      }
    }

    // 6. Weiterleitungen (nur beim Ersetzen – sonst kollidieren Pfade)
    if (opts.mode === 'replace') {
      for (const r of bundle.redirects) {
        const toPageId = r.toPageId ? (pageMap.get(r.toPageId) ?? null) : null;
        if (!toPageId && !r.toUrl) continue;
        ctx.redirects.create({ fromPath: r.fromPath, toPageId, toLang: r.toLang, toUrl: r.toUrl, statusCode: r.statusCode }, true);
        result.redirects++;
      }
    }

    ctx.pages.assertPathsValid([...pageMap.values()]);
    // Veröffentlicht importierte Seiten: Stand als Live-Version einfrieren
    ctx.versions.ensureLive();
  })();

  return result;
}
