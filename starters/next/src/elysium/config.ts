import type { ElysiumConfig } from './core';

/**
 * Wo das CMS läuft – aus NEXT_PUBLIC_ELYSIUM_URL und NEXT_PUBLIC_ELYSIUM_ENV (.env). Next setzt beide beim Bauen
 * fest ein, auf dem Server wie im Browser: nach einer Änderung neu bauen.
 */
export const elysiumConfig: ElysiumConfig = {
  url: process.env.NEXT_PUBLIC_ELYSIUM_URL || 'http://localhost:4000',
  env: process.env.NEXT_PUBLIC_ELYSIUM_ENV || undefined,
};

/** Läuft der Entwicklungsserver? (Hinweise, die nur Entwickler sehen sollen) */
export const isDev = process.env.NODE_ENV === 'development';
