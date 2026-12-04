import { reactive } from 'vue';
import { http } from './api';
import type { GlobalBlock, Template } from './types';

/** Vorlagen und globale Blöcke – einmal geladen, überall dieselbe Liste (Auswahl beim Einfügen, Karten, Verwaltung) */
export const library = reactive({ templates: [] as Template[], blocks: [] as GlobalBlock[], loaded: false });

let pending: Promise<void> | null = null;
export function loadLibrary(force = false): Promise<void> {
  if (library.loaded && !force) return Promise.resolve();
  pending ??= Promise.all([http.get<Template[]>('/api/admin/templates'), http.get<GlobalBlock[]>('/api/admin/blocks')])
    .then(([templates, blocks]) => {
      Object.assign(library, { templates, blocks, loaded: true });
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

export const blockById = (id: number | null | undefined) => (id ? library.blocks.find((b) => b.id === id) : undefined);
