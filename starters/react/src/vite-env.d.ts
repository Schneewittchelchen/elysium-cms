/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Adresse des CMS */
  readonly VITE_ELYSIUM_URL?: string;
  /** Umgebung dieses Frontends wie im CMS unter Einstellungen → Frontends */
  readonly VITE_ELYSIUM_ENV?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
