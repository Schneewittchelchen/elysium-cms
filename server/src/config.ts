import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MailSecurity, SmtpConfig } from './core/mail';
import { databaseFromEnv, type DatabaseSettings } from './db/mysql/open';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(here, '..', '..');
/**
 * Stand des Wächters (`server/launcher.mjs`), den er dem Server als `ELYSIUM_LAUNCHER_VERSION` mitgibt – muss zu
 * `LAUNCHER_VERSION` dort passen. 2: ab 0.9 (Übergabe an einen erneuerten Wächter); Wächter davor geben nichts mit.
 */
export const LAUNCHER_VERSION = 2;

/** Elysium CMS hieß früher „Mediend“: alte Variablen (MEDIEND_…) gelten weiter, solange keine neue gesetzt ist */
function adoptLegacyEnv() {
  for (const [key, value] of Object.entries(process.env)) {
    const renamed = key.startsWith('MEDIEND_') ? `ELYSIUM_${key.slice('MEDIEND_'.length)}` : null;
    if (renamed && process.env[renamed] === undefined) process.env[renamed] = value;
  }
}
adoptLegacyEnv();

// Optionale .env im Projektordner (z. B. vom Installer angelegt). Bereits gesetzte Variablen gewinnen.
const envFile = path.join(ROOT_DIR, '.env');
if (fs.existsSync(envFile) && process.env.ELYSIUM_SKIP_ENV_FILE !== '1') process.loadEnvFile(envFile);
adoptLegacyEnv();

/** elysium.sqlite – oder die Datei aus der Zeit, als das Projekt noch „Mediend“ hieß */
function databaseFile(dataDir: string): string {
  const current = path.join(dataDir, 'elysium.sqlite');
  const legacy = path.join(dataDir, 'mediend.sqlite');
  return !fs.existsSync(current) && fs.existsSync(legacy) ? legacy : current;
}

export interface AppConfig {
  dataDir: string;
  dbFile: string;
  /** MySQL/MariaDB statt SQLite (ELYSIUM_DATABASE_URL). `dbFile` benennt dann nur noch Kopien im Datenordner. */
  database?: DatabaseSettings;
  uploadsDir: string;
  extensionsDir: string;
  adminDistDir: string;
  host: string;
  port: number;
  /** Welchen Proxys X-Forwarded-* geglaubt wird: false = keinem, sonst Liste von IPs/Netzen (kommagetrennt) */
  trustProxy: boolean | string;
  /** Produktivbetrieb: immer, außer mit NODE_ENV=development oder test (`npm run dev` setzt development) */
  production: boolean;
  logLevel: string;
  /** Öffentliche Basis-URL des Backends (für absolute Medien-URLs). Ohne: aus dem Request abgeleitet. */
  publicUrl?: string;
  /** Fester Installations-Token (z. B. für automatisierte Deployments). Sonst zufällig erzeugt. */
  installToken?: string;
  /**
   * Darf das Backend das Grundgerüst einer neuen Extension im Extension-Ordner anlegen („Eigene erstellen“)?
   * In der Entwicklung ja; in Produktion nur mit ELYSIUM_ALLOW_SCAFFOLD=true (Code gehört dort ins Deployment).
   */
  allowScaffold: boolean;
  /** Läuft der Server unter dem Wächter (`npm start`)? Nur dann ist ein Update mit einem Klick möglich. */
  launcher: boolean;
  /**
   * Läuft der Server unter einem Wächter von vor 0.9 (ohne `ELYSIUM_LAUNCHER_VERSION`)? Der läuft nach dem Update auf
   * 0.9 weiter, bis der Dienst einmal neu gestartet wird – er kennt die Übergabe an einen neuen Wächter nicht und tauscht
   * das nächste Update noch selbst (ohne die Prüfungen von 0.9). Kein Grund gegen ein Update, nur ein Hinweis.
   */
  launcherOutdated: boolean;
  /** Projektordner der Installation (hier liegen Programmdateien, `.git`, `.elysium/manifest.json`) */
  projectDir: string;
  /** Nach neuen Versionen sehen (ELYSIUM_UPDATE_CHECK=false schaltet jede Anfrage nach außen ab) */
  updateCheck: boolean;
  /**
   * Update-Assistent zum Testen/Entwickeln gelockert – nur mit NODE_ENV=test oder development (nicht schon, wenn
   * NODE_ENV fehlt: In der CLI ist es meist leer): eigene Liste der Releases (ELYSIUM_UPDATE_FEED) und Downloads von
   * jeder https-Adresse. Sonst nur die Releases auf GitHub.
   */
  updateTesting: boolean;
  /** Releases aus dieser JSON-Datei statt von GitHub (ELYSIUM_UPDATE_FEED, nur mit `updateTesting`) */
  updateFeed: string | null;
  /**
   * Probelauf einer neuen Version vor dem Update (ELYSIUM_TRIAL=1, setzt der Update-Ablauf): an einer Kopie der
   * Datenbank, ohne Seiteneffekte – keine Sicherungen, keine geplanten Aufgaben, keine Webhooks, kein `ctx.post`.
   */
  trial: boolean;
  /**
   * Mail-Versand aus der Umgebung (ELYSIUM_SMTP_HOST, _PORT, _SECURE, _USER, _PASSWORD, ELYSIUM_MAIL_FROM). Ganz oder gar
   * nicht: Ist ELYSIUM_SMTP_HOST gesetzt, gelten nur diese Werte, die Einstellungen im Backend nicht.
   */
  smtp?: SmtpConfig;
}

/**
 * ELYSIUM_TRUST_PROXY:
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

/** ELYSIUM_MAIL_FROM: „cms@example.com“ oder „Elysium <cms@example.com>“ */
export function parseMailFrom(value: string | undefined): { fromAddress: string; fromName: string | null } {
  const v = (value ?? '').trim();
  const named = /^(.*?)\s*<([^<>]+)>$/.exec(v);
  if (!named) return { fromAddress: v, fromName: null };
  const name = named[1]!.trim().replace(/^"(.*)"$/, '$1').trim();
  return { fromAddress: named[2]!.trim(), fromName: name || null };
}

function smtpFromEnv(env: NodeJS.ProcessEnv): SmtpConfig | undefined {
  const host = env.ELYSIUM_SMTP_HOST?.trim();
  if (!host) return undefined;
  const secure = env.ELYSIUM_SMTP_SECURE?.trim().toLowerCase();
  const port = Number(env.ELYSIUM_SMTP_PORT);
  const validPort = Number.isInteger(port) && port > 0 && port < 65536;
  // Ohne Angabe: Port 465 heißt TLS, sonst STARTTLS – unbekannte Werte werden nie zu „unverschlüsselt“
  const security: MailSecurity = secure === 'tls' || secure === 'none' || secure === 'starttls' ? secure : validPort && port === 465 ? 'tls' : 'starttls';
  return {
    host,
    port: validPort ? port : security === 'tls' ? 465 : security === 'none' ? 25 : 587,
    security,
    user: env.ELYSIUM_SMTP_USER || null,
    password: env.ELYSIUM_SMTP_PASSWORD || null,
    ...parseMailFrom(env.ELYSIUM_MAIL_FROM),
  };
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const env = process.env;
  // Entwicklung nur ausdrücklich: Alles andere – auch ein fehlendes NODE_ENV oder „staging“ – gilt als Produktion
  // (sonst öffnete ein Tippfehler interne Adressen für Webhooks und das Grundgerüst für Extensions)
  const development = env.NODE_ENV === 'test' || env.NODE_ENV === 'development';
  const updateTesting = development;
  const dataDir = path.resolve(overrides.dataDir ?? env.ELYSIUM_DATA_DIR ?? path.join(ROOT_DIR, 'data'));
  return {
    dataDir,
    // Bestehende Installationen von „Mediend“ behalten ihre Datenbank
    dbFile: databaseFile(dataDir),
    // Probelauf eines Updates: immer die SQLite-Kopie – Versionen vor 0.10 reichen die Adresse der echten Datenbank durch
    database: env.ELYSIUM_TRIAL === '1' ? undefined : databaseFromEnv(env),
    uploadsDir: path.join(dataDir, 'uploads'),
    extensionsDir: path.resolve(env.ELYSIUM_EXTENSIONS_DIR ?? path.join(ROOT_DIR, 'extensions')),
    adminDistDir: path.join(ROOT_DIR, 'admin', 'dist'),
    // Sicherer Default: nur lokal erreichbar – so auch hinter einem Reverse Proxy auf demselben Rechner (dazu
    // ELYSIUM_TRUST_PROXY=loopback). HOST=0.0.0.0 nur, wenn der Proxy auf einem anderen Rechner läuft.
    host: env.HOST ?? '127.0.0.1',
    port: Number(env.PORT ?? 4000),
    trustProxy: parseTrustProxy(env.ELYSIUM_TRUST_PROXY),
    production: !development,
    logLevel: env.LOG_LEVEL ?? 'info',
    installToken: env.ELYSIUM_INSTALL_TOKEN || undefined,
    allowScaffold: env.ELYSIUM_ALLOW_SCAFFOLD ? env.ELYSIUM_ALLOW_SCAFFOLD === 'true' : development,
    publicUrl: env.ELYSIUM_PUBLIC_URL ? env.ELYSIUM_PUBLIC_URL.replace(/(?<!\/)\/+$/, '') : undefined,
    launcher: env.ELYSIUM_LAUNCHER === '1',
    launcherOutdated: env.ELYSIUM_LAUNCHER === '1' && !(Number(env.ELYSIUM_LAUNCHER_VERSION) >= LAUNCHER_VERSION),
    projectDir: ROOT_DIR,
    updateCheck: env.ELYSIUM_UPDATE_CHECK !== 'false',
    updateTesting,
    updateFeed: env.ELYSIUM_UPDATE_FEED && updateTesting ? path.resolve(env.ELYSIUM_UPDATE_FEED) : null,
    trial: env.ELYSIUM_TRIAL === '1',
    smtp: smtpFromEnv(env),
    ...overrides,
  };
}
