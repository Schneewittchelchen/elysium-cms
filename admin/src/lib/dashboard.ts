import type { AuditEntry } from './types';

/** Die Übersicht: was die Widgets bekommen – und wie sie im Raster liegen */

export type Size = 's' | 'm' | 'l';
export interface Item {
  key: string;
  size: Size;
  x: number;
  y: number;
}
export interface WidgetInfo {
  key: string;
  title: string;
  description: string;
  /** Größe, mit der das Widget hinzugefügt wird */
  size: Size;
  /** Größen, die das Widget darstellen kann */
  sizes: Size[];
  /** Name der Extension, die das Widget mitbringt */
  source: string | null;
}
export interface PageRow {
  id: number;
  title: string;
  status: string;
  kind: string;
  isHome: boolean;
  contentChanged: boolean;
  updatedAt: string;
  editor: string | null;
  path: string;
}
type Block =
  | { type: 'stats'; items: { label: string; value: string | number; hint?: string }[] }
  | { type: 'text'; text: string; tone?: 'info' | 'success' | 'warning' }
  | { type: 'table'; title?: string; columns: { key: string; label: string }[]; rows: ({ id: string | number } & Record<string, unknown>)[]; empty?: string };
/** Was die einzelnen Widgets vom Server bekommen */
export interface WidgetData {
  stats: { pages: number; published: number; drafts: number; elements: number; media: number };
  recent: { total: number; pages: PageRow[] };
  changes: { total: number; pages: PageRow[] };
  scheduled: { id: number; title: string; path: string; at: string; what: 'online' | 'offline' }[];
  seo: { total: number; pages: { id: number; title: string; path: string; missing: string; lacks?: ('title' | 'description')[] }[] };
  activity: AuditEntry[];
  media: { id: number; url: string; name: string; mime: string; alt: string }[];
  alt: { missing: number; images: number };
  visits: { hasData: boolean; totals: { views: number; visitors: number }; previous: { views: number; visitors: number }; series: { date: string; views: number; visitors: number }[] };
  visitPages: { hasData: boolean; pages: { path: string; pageId: number | null; title: string | null; views: number; visitors: number }[] };
  records: { key: string; name: string; count: number }[];
  trash: { total: number; entries: { id: number; title: string; kind: string; deletedAt: string }[] };
  backups: { auto: boolean; count: number; last: { createdAt: string; kind: string; bytes: number; pages: number } | null };
  webhooks: { id: number; name: string; active: boolean; last: { ok: boolean; at: string; error: string } | null }[];
  team: { id: number; name: string; seenAt: string | null }[];
  note: { text: string };
}
export interface ExtensionView {
  blocks: Block[];
  link?: { label: string; to: string };
}
export interface Dashboard {
  layout: { key: string; size: Size; x: number | null; y: number | null }[];
  custom: boolean;
  available: WidgetInfo[];
  data: Record<string, unknown>;
}

export const COLS = 6;
export const ROW = 176;
export const GAP = 20;
/** Spalten × Reihen je Format */
export const DIMS: Record<Size, { w: number; h: number }> = { s: { w: 2, h: 1 }, m: { w: 4, h: 1 }, l: { w: 4, h: 2 } };
export const SIZE_NAME: Record<Size, string> = { s: 'klein', m: 'mittel', l: 'groß' };

const overlap = (a: Item, b: Item) => {
  const A = DIMS[a.size];
  const B = DIMS[b.size];
  return a.key !== b.key && a.x < b.x + B.w && b.x < a.x + A.w && a.y < b.y + B.h && b.y < a.y + A.h;
};
/**
 * Bringt die Anordnung in Form: Kein Widget ragt über den Rand, keins liegt auf einem anderen, und jedes rutscht in
 * seinen Spalten so weit nach oben wie möglich (keine Lücken). `first` behält an seiner Stelle Vorrang – das ist
 * das Widget, das gerade gezogen oder in der Größe geändert wird; die anderen weichen ihm aus.
 */
export function settle(items: Item[], first?: string): Item[] {
  const rank = (i: Item) => i.y - (i.key === first ? 0.5 : 0);
  const placed: Item[] = [];
  for (const item of [...items].sort((a, b) => rank(a) - rank(b) || a.x - b.x)) {
    const next = { ...item, x: Math.min(Math.max(item.x, 0), COLS - DIMS[item.size].w), y: 0 };
    while (placed.some((p) => overlap(next, p))) next.y++;
    placed.push(next);
  }
  return placed;
}
/** Der erste freie Platz für ein Widget dieser Größe (von oben links gesucht) */
export function firstFit(items: Item[], key: string, size: Size): Item {
  for (let y = 0; ; y++) {
    for (let x = 0; x <= COLS - DIMS[size].w; x++) {
      const candidate = { key, size, x, y };
      if (!items.some((p) => overlap(candidate, p))) return candidate;
    }
  }
}

/** Wie viele Einträge eine Liste je Format zeigt */
export const fit = (size: Size, s: number, m: number, l: number) => ({ s, m, l })[size];
export const amount = new Intl.NumberFormat('de-DE');
