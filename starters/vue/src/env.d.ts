/// <reference types="vite/client" />

/** Einstellungen aus der .env (siehe env.example) – Vite gibt nur Variablen mit VITE_ an den Browser weiter */
interface ImportMetaEnv {
  /** Adresse des CMS */
  readonly VITE_ELYSIUM_URL?: string;
  /** Umgebung dieses Frontends wie im CMS unter Einstellungen → Frontends */
  readonly VITE_ELYSIUM_ENV?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
