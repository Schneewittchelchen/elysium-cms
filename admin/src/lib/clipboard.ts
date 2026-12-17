import { reactive } from 'vue';

/**
 * Zwischenablage für Content-Elemente – gilt über Seiten und Browser-Tabs hinweg (localStorage).
 * Gespeichert werden nur IDs + Anzeige-Infos; kopiert wird beim Einfügen serverseitig
 * (inkl. Einstellungen und Übersetzungen).
 */
export interface ClipItem {
  id: number;
  type: string;
  /** Kurzer Anzeigename, z. B. „Hero · Schön, dass du da bist.“ */
  label: string;
  pageId: number;
}

const KEY = 'elysium:clipboard';

function read(): ClipItem[] {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as { items?: ClipItem[] }) : null;
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

export const clipboard = reactive({ items: read() });

export function copyElements(items: ClipItem[]) {
  clipboard.items = items;
  try {
    localStorage.setItem(KEY, JSON.stringify({ items, at: Date.now() }));
  } catch {
    /* privater Modus o. Ä. – dann nur in diesem Tab */
  }
}

export function clearClipboard() {
  copyElements([]);
}

/** Beim Abmelden: Was diese Person kopiert hat (samt Textanfängen), bleibt nicht für die nächste an diesem Browser stehen */
export function forgetClipboard() {
  clipboard.items = [];
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* privater Modus o. Ä. – dann gab es nur die Liste in diesem Tab */
  }
}

/** Entfernt Einträge, deren Quelle es nicht mehr gibt */
export function forgetElements(ids: number[]) {
  if (clipboard.items.some((i) => ids.includes(i.id))) copyElements(clipboard.items.filter((i) => !ids.includes(i.id)));
}

// In anderen Tabs kopiert → hier übernehmen
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) clipboard.items = read();
  });
}
