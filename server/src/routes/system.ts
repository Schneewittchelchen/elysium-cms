import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { authOf, guard } from '../auth/guard';
import { conflict, invalidFields } from '../lib/errors';
import { siteSettingsSchema } from '../core/settings';
import { adminSearch } from '../content/search';
import { APP_VERSION } from '../lib/version';

/** Angaben zur Website, Einstellungen und Suche im Backend */
export async function systemRoutes(app: FastifyInstance, ctx: AppContext) {
  /**
   * Eigenes Logo/Favicon als fertige Bild-Adressen (Uploads sind ohnehin öffentlich). Gibt es die Datei nicht
   * mehr, gilt wieder der Elysium-CMS-Standard. Das Favicon wird immer als PNG ausgeliefert, das Logo verkleinert.
   */
  const branding = () => {
    const site = ctx.settings.site();
    const image = (id: number | null) => {
      const m = id ? ctx.media.get(id) : null;
      return m && m.mime.startsWith('image/') ? m : null;
    };
    const logo = image(site.logo);
    const favicon = image(site.favicon);
    return {
      logoUrl: logo ? `${logo.url}?h=160&fit=inside` : null,
      faviconUrl: favicon ? `${favicon.url}?w=180&h=180&fit=inside&format=png` : null,
    };
  };

  // Öffentlich: nur das Nötigste für Login-Seite & Wizard.
  app.get('/api/meta', async () => ({
    installed: ctx.settings.isInstalled(),
    siteName: ctx.settings.isInstalled() ? ctx.settings.site().name : null,
    brandColor: ctx.settings.site().brandColor,
    ...branding(),
    version: APP_VERSION,
    // Mail-Versand eingerichtet und eingeschaltet: Davon hängt ab, ob die Anmeldeseite „Passwort vergessen?“ zeigt
    mail: ctx.mail.available(),
  }));

  // Für alle Angemeldeten: Basisinfos zur Website (z. B. Frontend-Links im Editor)
  app.get('/api/admin/site', { preHandler: guard() }, async () => {
    const site = ctx.settings.site();
    return { name: site.name, frontends: site.frontends, brandColor: site.brandColor, languages: site.languages, ...branding() };
  });

  // ---------------------------------------------------------------- Einstellungen

  app.get('/api/admin/settings', { preHandler: guard('settings.manage') }, async () => ctx.settings.site());

  app.put('/api/admin/settings', { preHandler: guard('settings.manage') }, async (req) => {
    const input = siteSettingsSchema.parse(req.body);
    input.corsOrigins = [...new Set(input.corsOrigins.map((o) => new URL(o).origin))];
    // Logo & Favicon müssen vorhandene Bilder sein (PDF/Video ergeben kein Logo)
    const fields: Record<string, string> = {};
    for (const key of ['logo', 'favicon'] as const) {
      const id = input[key];
      if (id == null) continue;
      const media = ctx.media.get(id);
      if (!media) fields[key] = 'Diese Datei gibt es nicht mehr.';
      else if (!media.mime.startsWith('image/')) fields[key] = 'Bitte ein Bild wählen (PNG, JPG, WebP, GIF oder AVIF).';
    }
    if (Object.keys(fields).length) throw invalidFields(fields);
    // „/en“ gehört ab dann der Sprache: Eine Seite, die schon so heißt, wäre samt Unterseiten nicht mehr erreichbar
    const known = new Set(ctx.settings.site().languages.map((l) => l.code));
    for (const { code } of input.languages.slice(1).filter((l) => !known.has(l.code))) {
      const clash = [...ctx.pages.paths().values()].some((path) => path === `/${code}` || path.startsWith(`/${code}/`));
      if (clash) throw conflict('Eine Seite hat schon das Kürzel der neuen Sprache als Adresse. Gib ihr zuerst eine andere Adresse, dann lässt sich die Sprache hinzufügen.');
    }
    ctx.settings.setSite(input);
    ctx.audit(req, 'settings.update', 'settings', 'site', 'Website-Einstellungen geändert');
    return ctx.settings.site();
  });

  // ---------------------------------------------------------------- Suche im Backend (Befehlspalette)

  app.get('/api/admin/search', { preHandler: guard() }, async (req) => {
    const { q } = z.object({ q: z.string().trim().max(100).default('') }).parse(req.query);
    const auth = authOf(req);
    const hits = adminSearch(ctx, q, {
      pages: auth.can('pages.view'),
      records: auth.can('pages.view'),
      media: auth.can('media.view'),
      pageAllowed: (id) => ctx.pages.isWithin(id, auth.user.pageMounts),
    });
    return { hits };
  });
}
