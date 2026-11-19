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
  /** Welchen Proxys X-Forwarded-* geglaubt wird: false = keinem, sonst Liste von IPs/Netzen (kommagetrennt) */
  trustProxy: boolean | string;
  production: boolean;
  logLevel: string;
  /** Öffentliche Basis-URL des Backends (für absolute Medien-URLs). Ohne: aus dem Request abgeleitet. */
  publicUrl?: string;
  /** Fester Installations-Token (z. B. für automatisierte Deployments). Sonst zufällig erzeugt. */
  installToken?: string;
  /**
   * Darf das Backend das Grundgerüst einer neuen Extension im Extension-Ordner anlegen („Eigene erstellen“)?
   * In der Entwicklung ja; in Produktion nur mit MEDIEND_ALLOW_SCAFFOLD=true (Code gehört dort ins Deployment).
   */
  allowScaffold: boolean;
}

/**
 * MEDIEND_TRUST_PROXY:
 *   (leer) / false  → X-Forwarded-* wird ignoriert
 *   true            → nur Proxys auf demselben Rechner oder im privaten Netz (Loopback, 10/8, 172.16/12, 192.168/16, fc00::/7 …)
 *   10.0.0.5, …     → genau diese Adressen/Netze
 *
 * Bewusst nie „jedem glauben“: Sonst könnte jeder Client, der den Port direkt erreicht, seine IP (Login-Drosselung,
 * Protokoll) und den Hostnamen (Bild-Adressen, Sitemap) frei erfinden.
 */
export function parseTrustProxy(value: string | undefined): boolean | string {
  const v = (value ?? '').trim();
  if (!v || v.toLowerCase() === 'false' || v === '0') return false;
  if (v.toLowerCase() === 'true' || v === '1') return 'loopback, linklocal, uniquelocal';
  return v;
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
    trustProxy: parseTrustProxy(env.MEDIEND_TRUST_PROXY),
    production: env.NODE_ENV === 'production',
    logLevel: env.LOG_LEVEL ?? 'info',
    installToken: env.MEDIEND_INSTALL_TOKEN || undefined,
    allowScaffold: env.MEDIEND_ALLOW_SCAFFOLD ? env.MEDIEND_ALLOW_SCAFFOLD === 'true' : env.NODE_ENV !== 'production',
    publicUrl: env.MEDIEND_PUBLIC_URL ? env.MEDIEND_PUBLIC_URL.replace(/\/+$/, '') : undefined,
    ...overrides,
  };
}
