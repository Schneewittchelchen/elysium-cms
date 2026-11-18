import { reactive } from 'vue';

/** Zustand der ⌘K-Spotlight-Suche (global erreichbar). */
export const palette = reactive({ open: false, query: '' });

export function openPalette(query = '') {
  palette.query = query;
  palette.open = true;
}
