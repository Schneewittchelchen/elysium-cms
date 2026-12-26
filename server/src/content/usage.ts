import type { DB } from '../db/connection';
import type { FieldDef } from './fields';
import type { ContentTypeService } from './content-types';
import type { PageService } from './pages';
import type { RecordService } from './records';
import type { SettingsService } from '../core/settings';
import type { PageSnapshot } from './versions';
import { isPlainObject } from '../lib/text';

/** Eine Stelle, an der eine Datei aus der Medienverwaltung eingesetzt ist */
export interface MediaUse {
  kind: 'page' | 'record' | 'setting';
  id: number | null;
  title: string;
  /** Bei Seiten der Pfad, bei Datensätzen die Sammlung */
  info: string;
  /** Wo genau – z. B. „Text mit Bild“, „Social-Media-Bild“, „Hero (en)“ */
  where: string[];
  /** Nur noch im veröffentlichten Stand – im Arbeitsstand ist die Datei schon ersetzt */
  liveOnly: boolean;
  /** Ziel im Backend */
  to: string | null;
}

interface Services {
  db: DB;
  contentTypes: ContentTypeService;
  pages: PageService;
  records: RecordService;
  settings: SettingsService;
}

const parse = (raw: string | null): Record<string, unknown> => {
  try {
    const v: unknown = raw ? JSON.parse(raw) : {};
    return isPlainObject(v) ? v : {};
  } catch {
    return {};
  }
};

/**
 * Wo wird eine Datei verwendet? Durchsucht den Arbeitsstand aller Seiten (samt Übersetzungen und verschachtelten
 * Elementen), den veröffentlichten Stand, die Datensätze, Social-Media-Bilder und Logo/Favicon. Gezählt wird nur,
 * was wirklich in einem Datei-Feld steht – eine zufällig gleiche Zahl in einem Text zählt nicht.
 */
export function mediaUsage(s: Services, mediaId: number): MediaUse[] {
  const fieldsOf = (key: string): FieldDef[] => s.contentTypes.get(key)?.fields ?? [];
  const typeName = (key: string) => s.contentTypes.get(key)?.name ?? key;

  const uses = (fields: FieldDef[], data: Record<string, unknown>, depth = 0): boolean =>
    fields.some((f) => {
      const v = data[f.key];
      if (f.type === 'media') return v === mediaId;
      if (f.type === 'repeater' && Array.isArray(v)) return v.some((item) => isPlainObject(item) && uses(f.fields ?? [], item, depth));
      if (f.type === 'blocks' && Array.isArray(v) && depth < 5) {
        return v.some((b) => isPlainObject(b) && typeof b.type === 'string' && isPlainObject(b.data) && uses(fieldsOf(b.type), b.data, depth + 1));
      }
      return false;
    });

  // Grobe Vorauswahl in SQL, die genaue Prüfung passiert an den Feldern
  const like = `%${mediaId}%`;
  const pages = new Map<number, { where: Set<string>; liveOnly: boolean }>();
  const onPage = (pageId: number, where: string, live = false) => {
    const entry = pages.get(pageId);
    if (entry) {
      if (!live) entry.liveOnly = false;
      if (!live || entry.liveOnly) entry.where.add(where);
    } else pages.set(pageId, { where: new Set([where]), liveOnly: live });
  };

  for (const e of s.db.prepare('SELECT page_id, type_key, data FROM content_elements WHERE data LIKE ?').all(like) as { page_id: number; type_key: string; data: string }[]) {
    if (uses(fieldsOf(e.type_key), parse(e.data))) onPage(e.page_id, typeName(e.type_key));
  }
  for (const t of s.db
    .prepare('SELECT e.page_id, e.type_key, t.lang, t.data FROM element_translations t JOIN content_elements e ON e.id = t.element_id WHERE t.data LIKE ?')
    .all(like) as { page_id: number; type_key: string; lang: string; data: string }[]) {
    if (uses(fieldsOf(t.type_key), parse(t.data))) onPage(t.page_id, `${typeName(t.type_key)} (${t.lang})`);
  }
  for (const p of s.db.prepare("SELECT id, meta FROM pages WHERE meta LIKE '%ogImage%'").all() as { id: number; meta: string }[]) {
    if (parse(p.meta).ogImage === mediaId) onPage(p.id, 'Social-Media-Bild');
  }
  for (const p of s.db.prepare("SELECT page_id, lang, meta FROM page_translations WHERE meta LIKE '%ogImage%'").all() as { page_id: number; lang: string; meta: string }[]) {
    if (parse(p.meta).ogImage === mediaId) onPage(p.page_id, `Social-Media-Bild (${p.lang})`);
  }
  // Veröffentlichter Stand: Besucher sehen die Datei dort noch, auch wenn sie im Arbeitsstand schon ersetzt ist
  for (const v of s.db
    .prepare('SELECT p.id, v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE v.snapshot LIKE ?')
    .all(like) as { id: number; snapshot: string }[]) {
    const snap = parse(v.snapshot) as unknown as Partial<PageSnapshot>;
    for (const el of Array.isArray(snap.elements) ? snap.elements : []) {
      const fields = fieldsOf(el.type);
      const inLive = uses(fields, el.data ?? {}) || Object.values(el.translations ?? {}).some((d) => uses(fields, d));
      if (inLive) onPage(v.id, typeName(el.type), true);
    }
  }
  // Globale Blöcke: Ihr heutiger Inhalt wird ausgeliefert – auch auf Seiten, die ihn nur noch live zeigen
  const inBlock = (s.db.prepare('SELECT type_key, data, translations FROM blocks WHERE data LIKE ? OR translations LIKE ?').all(like, like) as { type_key: string; data: string; translations: string }[]).some((b) => {
    const fields = fieldsOf(b.type_key);
    return uses(fields, parse(b.data)) || Object.values(parse(b.translations)).some((d) => isPlainObject(d) && uses(fields, d));
  });

  const out: MediaUse[] = [];
  for (const [id, entry] of pages) {
    const page = s.pages.get(id);
    if (!page) continue;
    out.push({ kind: 'page', id, title: page.title, info: s.pages.pathOf(id), where: [...entry.where], liveOnly: entry.liveOnly, to: `/pages/${id}` });
  }
  out.sort((a, b) => a.info.localeCompare(b.info, 'de'));

  for (const r of s.db.prepare('SELECT id, type_key, data, published_data FROM records WHERE data LIKE ? OR published_data LIKE ?').all(like, like) as {
    id: number;
    type_key: string;
    data: string;
    published_data: string | null;
  }[]) {
    const fields = fieldsOf(r.type_key);
    const working = uses(fields, parse(r.data));
    const live = !!r.published_data && uses(fields, parse(r.published_data));
    if (!working && !live) continue;
    out.push({
      kind: 'record',
      id: r.id,
      title: s.records.get(r.id)?.title ?? `Datensatz ${r.id}`,
      info: typeName(r.type_key),
      where: [],
      liveOnly: !working,
      to: `/records/${r.type_key}/${r.id}`,
    });
  }

  const site = s.settings.site();
  const brand = [site.logo === mediaId ? 'Logo' : null, site.favicon === mediaId ? 'Favicon' : null].filter((x): x is string => !!x);
  if (brand.length) out.push({ kind: 'setting', id: null, title: 'Einstellungen', info: 'Erscheinungsbild', where: brand, liveOnly: false, to: '/settings' });
  if (inBlock) out.push({ kind: 'setting', id: 0, title: 'Vorlagen', info: 'Globale Blöcke', where: [], liveOnly: false, to: '/library' });
  return out;
}
