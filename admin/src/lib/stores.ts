import { computed, reactive, ref, watch, type Ref } from 'vue';
import { http } from './api';
import type { ContentType, EditorAction, Media, MediaFolder, Page, RecordItem } from './types';

// ---------------------------------------------------------------- Seitenbaum

export const pageStore = reactive({
  pages: [] as Page[],
  loaded: false,
  loading: false,
});

/** Inhalt einer Seite wurde gespeichert → im Baum als „geändert“ markieren (nur relevant, wenn sie schon live war) */
export function markPageChanged(id: number) {
  const p = pageStore.pages.find((x) => x.id === id);
  if (p) p.contentChanged = p.liveVersionId != null;
}

/** Aktualisierte Seite (z. B. nach Veröffentlichen) in den Baum übernehmen */
export function patchPageInStore(page: Partial<Page> & { id: number }) {
  const p = pageStore.pages.find((x) => x.id === page.id);
  if (p) Object.assign(p, page, { translations: p.translations, elementCount: p.elementCount });
}

/**
 * Hält eine geöffnete Seite mit dem Baum synchron: Wird sie (oder ein Vorfahre) verschoben oder umbenannt,
 * stimmen Pfad, Slug und Position im Editor sofort – ohne Neuladen.
 */
export function syncPageWithTree(
  page: Ref<{ id: number; path: string; slug: string; parentId: number | null; sorting: number } | null>,
  onPathChange?: () => void,
) {
  watch(
    () => {
      const p = page.value && pageStore.pages.find((x) => x.id === page.value!.id);
      return p ? `${p.path}|${p.slug}|${p.parentId}|${p.sorting}` : null;
    },
    (key) => {
      const current = page.value;
      const p = current && pageStore.pages.find((x) => x.id === current.id);
      if (!key || !current || !p) return;
      const pathChanged = current.path !== p.path;
      Object.assign(current, { path: p.path, slug: p.slug, parentId: p.parentId, sorting: p.sorting });
      if (pathChanged) onPathChange?.();
    },
  );
}

export async function loadPages() {
  pageStore.loading = true;
  try {
    pageStore.pages = await http.get<Page[]>('/api/admin/pages');
    pageStore.loaded = true;
  } finally {
    pageStore.loading = false;
  }
}

export interface TreeNode {
  page: Page;
  children: TreeNode[];
  depth: number;
}

export function buildTree(pages: Page[]): TreeNode[] {
  const byParent = new Map<number | null, Page[]>();
  for (const p of pages) {
    const list = byParent.get(p.parentId) ?? [];
    list.push(p);
    byParent.set(p.parentId, list);
  }
  for (const list of byParent.values()) list.sort((a, b) => a.sorting - b.sorting || a.id - b.id);
  const build = (parentId: number | null, depth: number): TreeNode[] =>
    (byParent.get(parentId) ?? []).map((page) => ({ page, depth, children: build(page.id, depth + 1) }));
  // Bei Seitenrechten fehlen Eltern außerhalb des Bereichs – solche Seiten werden zu Wurzeln
  const ids = new Set(pages.map((p) => p.id));
  const orphans = pages.filter((p) => p.parentId !== null && !ids.has(p.parentId)).sort((a, b) => a.sorting - b.sorting);
  return [...build(null, 0), ...orphans.map((page) => ({ page, depth: 0, children: build(page.id, 1) }))];
}

/** Flache Liste mit Einrückung – für Seitenauswahl in Selects. */
export const pageOptions = computed(() => {
  const out: { id: number; label: string; depth: number; page: Page }[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      out.push({ id: n.page.id, label: n.page.title, depth: n.depth, page: n.page });
      walk(n.children);
    }
  };
  walk(buildTree(pageStore.pages));
  return out;
});

// ---------------------------------------------------------------- Inhaltstypen

export const typeStore = reactive({ types: [] as ContentType[], loaded: false });

export async function loadTypes(force = false) {
  if (typeStore.loaded && !force) return;
  typeStore.types = await http.get<ContentType[]>('/api/admin/content-types');
  typeStore.loaded = true;
}

export const typeByKey = (key: string) => typeStore.types.find((t) => t.key === key);

/** Inhaltstypen nach Gruppe – „Weitere“ (ohne Gruppe) immer zuletzt */
/** Nur Bausteine für Seiten (keine Datensatz-Typen) */
export const elementTypes = () => typeStore.types.filter((t) => t.kind !== 'record');
export const recordTypes = () => typeStore.types.filter((t) => t.kind === 'record');

export function groupTypes<T extends { group: string }>(types: T[]): { name: string; types: T[] }[] {
  const map = new Map<string, T[]>();
  for (const t of types) map.set(t.group || '', [...(map.get(t.group || '') ?? []), t]);
  return [...map.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'de')))
    .map(([name, list]) => ({ name: name || 'Weitere', types: list }));
}

// ---------------------------------------------------------------- Datensatz-Cache (für Verweis-Felder)

type RecordSummary = Omit<RecordItem, 'data'>;
const recordCache = new Map<string, Promise<RecordSummary[]>>();

export function getRecords(type: string, force = false): Promise<RecordSummary[]> {
  if (force || !recordCache.has(type)) {
    const p = http.get<RecordSummary[]>(`/api/admin/records?type=${encodeURIComponent(type)}`).catch(() => {
      recordCache.delete(type);
      return [] as RecordSummary[];
    });
    recordCache.set(type, p);
  }
  return recordCache.get(type)!;
}

/** Nach Änderungen an Datensätzen Listen neu laden */
export function invalidateRecords(type?: string) {
  if (type) recordCache.delete(type);
  else recordCache.clear();
}

// ---------------------------------------------------------------- Medien-Cache

const mediaCache = new Map<number, Promise<Media | null>>();

export function getMedia(id: number): Promise<Media | null> {
  if (!mediaCache.has(id)) mediaCache.set(id, http.get<Media>(`/api/admin/media/${id}`).catch(() => null));
  return mediaCache.get(id)!;
}

export function rememberMedia(media: Media) {
  mediaCache.set(media.id, Promise.resolve(media));
}

export function forgetMedia(id: number) {
  mediaCache.delete(id);
}

// ---------------------------------------------------------------- Upload

export async function uploadFile(file: File, folderId: number | null = null): Promise<Media> {
  const form = new FormData();
  form.append('file', file);
  const media = await http.post<Media>(`/api/admin/media${folderId ? `?folder=${folderId}` : ''}`, form);
  rememberMedia(media);
  return media;
}

// ---------------------------------------------------------------- Aktionen von Extensions im Seiten-Editor

export const editorActions = ref<EditorAction[]>([]);
/** Läuft gerade eine Aktion? (Schlüssel „extension/key“) – solange sind die anderen gesperrt */
export const editorActionBusy = ref<string | null>(null);

export async function loadEditorActions() {
  // Ohne das Recht „Seiten bearbeiten“ gibt es keine Aktionen – das ist kein Fehler
  editorActions.value = await http.get<EditorAction[]>('/api/admin/editor-actions').catch(() => []);
}

/** Der Editor stellt hierüber bereit, wie er seine Inhalte nach einer Aktion neu lädt */
export const EDITOR_RELOAD = Symbol('editor-reload');

// ---------------------------------------------------------------- Medienordner

export const mediaFolders = ref<MediaFolder[]>([]);

export async function loadMediaFolders() {
  mediaFolders.value = (await http.get<{ folders: MediaFolder[] }>('/api/admin/media/folders')).folders;
}

/** Der Auswahldialog öffnet sich wieder in dem Ordner, in dem zuletzt gewählt wurde */
export const pickerFolder = ref<number | null>(null);

/** Kennungen fürs Ziehen von Dateien und Ordnern innerhalb der Medienverwaltung */
export const MEDIA_DRAG = 'application/x-elysium-media';
export const FOLDER_DRAG = 'application/x-elysium-folder';
