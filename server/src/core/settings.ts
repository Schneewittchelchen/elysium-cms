import { z } from 'zod';
import type { DB } from '../db/connection';
import { parseJson } from '../db/connection';

/** Wählbare Primärfarben des Backends (Tailwind-Paletten). */
export const BRAND_COLORS = [
  'green', 'emerald', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet',
  'purple', 'fuchsia', 'pink', 'rose', 'red', 'orange', 'amber', 'slate',
] as const;

/**
 * Frameworks, für die es eine Frontend-Vorlage (starters/) und ein Gerüst je Inhaltstyp gibt.
 * Reihenfolge = Reihenfolge in Auswahllisten.
 */
export const FRONTEND_FRAMEWORKS = ['nuxt', 'next', 'react', 'vue', 'angular'] as const;
export type FrontendFramework = (typeof FRONTEND_FRAMEWORKS)[number];

export const siteSettingsSchema = z.object({
  name: z.string().trim().min(1).max(120),
  /** Frontends, die diese Inhalte ausspielen – z. B. Live, Staging, Dev. */
  frontends: z
    .array(
      z.object({
        name: z.string().trim().min(1, 'Name fehlt').max(40),
        url: z.url({ protocol: /^https?$/, error: 'Ungültige URL (http/https)' }).max(2000, 'Die URL ist zu lang').transform((u) => u.replace(/(?<!\/)\/+$/, '')),
      }),
    )
    .max(20)
    .default([]),
  /** Womit das Frontend gebaut ist – bestimmt, für welches Framework das Gerüst eines Inhaltstyps erzeugt wird. */
  framework: z.enum(FRONTEND_FRAMEWORKS).default('nuxt'),
  /** Veröffentlichte Seiten ohne Token ausliefern. */
  deliveryPublic: z.boolean().default(true),
  /** Erlaubte Origins für die Delivery-API (CORS). Leer = alle. */
  corsOrigins: z.array(z.url({ protocol: /^https?$/ })).max(50).default([]),
  /** Sprachen – die erste ist die Standardsprache (ohne URL-Präfix). */
  languages: z
    .array(
      z.object({
        code: z.string().trim().toLowerCase().regex(/^[a-z]{2}(-[a-z]{2})?$/, 'Sprachcode wie „de“, „en“ oder „de-ch“'),
        name: z.string().trim().min(1).max(40),
      }),
    )
    .min(1)
    .max(20)
    .refine((l) => new Set(l.map((x) => x.code)).size === l.length, 'Sprachcodes müssen eindeutig sein')
    .default([{ code: 'de', name: 'Deutsch' }]),
  /** Fehlt eine Übersetzung, Inhalte der Standardsprache ausliefern. */
  languageFallback: z.boolean().default(true),
  /** Inhalt der robots.txt ({sitemap} wird ersetzt). */
  robotsTxt: z.string().max(5000).default('User-agent: *\nAllow: /\n\nSitemap: {sitemap}\n'),
  /** Primärfarbe der Backend-Oberfläche */
  brandColor: z.enum(BRAND_COLORS).default('green'),
  /** Eigenes Logo bzw. Favicon des Projekts (Datei aus der Medienverwaltung); null = Elysium-CMS-Standard */
  logo: z.number().int().positive().nullable().default(null),
  favicon: z.number().int().positive().nullable().default(null),
  /** Seitennavigation in jede Seitenantwort einbetten. */
  includeNavigation: z.boolean().default(true),
  /**
   * So viele Sekunden dürfen CDNs und Proxys öffentliche Antworten der Delivery-API zwischenspeichern, ohne
   * nachzufragen (0 = immer nachfragen). Browser fragen immer nach – per ETag kostet das fast nichts.
   */
  deliveryCacheSeconds: z.number().int().min(0).max(86_400).default(0),
});

export type SiteSettings = z.infer<typeof siteSettingsSchema>;

const DEFAULT_SITE: SiteSettings = {
  name: 'Elysium CMS',
  frontends: [],
  framework: 'nuxt',
  deliveryPublic: true,
  corsOrigins: [],
  includeNavigation: true,
  deliveryCacheSeconds: 0,
  brandColor: 'green',
  logo: null,
  favicon: null,
  languages: [{ code: 'de', name: 'Deutsch' }],
  languageFallback: true,
  robotsTxt: 'User-agent: *\nAllow: /\n\nSitemap: {sitemap}\n',
};

export class SettingsService {
  constructor(private readonly db: DB) {}

  get<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? parseJson<T>(row.value, fallback) : fallback;
  }

  set(key: string, value: unknown) {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  site(): SiteSettings {
    const stored = this.get<Partial<SiteSettings> & { frontendUrl?: string }>('site', {});
    const { frontendUrl, ...rest } = stored;
    // Migration: früher gab es nur eine einzelne Frontend-URL
    if (!rest.frontends && frontendUrl) rest.frontends = [{ name: 'Live', url: frontendUrl.replace(/(?<!\/)\/+$/, '') }];
    return { ...DEFAULT_SITE, ...rest };
  }

  setSite(next: SiteSettings) {
    this.set('site', next);
  }

  defaultLanguage(): string {
    return this.site().languages[0]?.code ?? 'de';
  }

  isInstalled(): boolean {
    return this.get<string | null>('installed_at', null) !== null;
  }
}
