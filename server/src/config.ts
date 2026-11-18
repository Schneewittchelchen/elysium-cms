import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(here, '..', '..');

// Optionale .env im Projektordner (z. B. vom Installer angelegt). Bereits gesetzte Variablen gewinnen.
const envFile = path.join(ROOT_DIR, '.env');
if (fs.existsSync(envFile) && process.env.MEDIEND_SKIP_ENV_FILE !== '1') process.loadEnvFile(envFile);

export interface AppConfig {
  dataDir: string;
  dbFile: string;
  uploadsDir: string;
  extensionsDir: string;
  adminDistDir: string;
  host: string;
  port: number;
  trustProxy: boolean;
  production: boolean;
  logLevel: string;
  /** Öffentliche Basis-URL des Backends (für absolute Medien-URLs). Ohne: aus dem Request abgeleitet. */
  publicUrl?: string;
  /** Fester Installations-Token (z. B. für automatisierte Deployments). Sonst zufällig erzeugt. */
  installToken?: string;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const env = process.env;
  const dataDir = path.resolve(overrides.dataDir ?? env.MEDIEND_DATA_DIR ?? path.join(ROOT_DIR, 'data'));
  return {
    dataDir,
    dbFile: path.join(dataDir, 'mediend.sqlite'),
    uploadsDir: path.join(dataDir, 'uploads'),
    extensionsDir: path.resolve(env.MEDIEND_EXTENSIONS_DIR ?? path.join(ROOT_DIR, 'extensions')),
    adminDistDir: path.join(ROOT_DIR, 'admin', 'dist'),
    // Sicherer Default: nur lokal erreichbar. Für Server-Betrieb HOST=0.0.0.0 hinter einem Reverse Proxy setzen.
    host: env.HOST ?? '127.0.0.1',
    port: Number(env.PORT ?? 4000),
    trustProxy: env.MEDIEND_TRUST_PROXY === 'true',
    production: env.NODE_ENV === 'production',
    logLevel: env.LOG_LEVEL ?? 'info',
    installToken: env.MEDIEND_INSTALL_TOKEN || undefined,
    publicUrl: env.MEDIEND_PUBLIC_URL ? env.MEDIEND_PUBLIC_URL.replace(/\/+$/, '') : undefined,
    ...overrides,
  };
}
