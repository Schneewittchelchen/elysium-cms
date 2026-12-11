import type { ElysiumConfig } from './core';

/** Wo das CMS läuft – aus VITE_ELYSIUM_URL und VITE_ELYSIUM_ENV (.env, beim Bauen fest eingesetzt) */
export const elysiumConfig: ElysiumConfig = {
  url: import.meta.env.VITE_ELYSIUM_URL || 'http://localhost:4000',
  env: import.meta.env.VITE_ELYSIUM_ENV || undefined,
};

/** Läuft der Entwicklungsserver? (Hinweise, die nur Entwickler sehen sollen) */
export const isDev = import.meta.env.DEV;
