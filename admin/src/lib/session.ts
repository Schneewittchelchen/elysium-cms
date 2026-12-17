import { reactive } from 'vue';
import { ApiError, http, onUnauthorized } from './api';
import type { Frontend, Language, User } from './types';
import { applyBrand } from './theme';
import { applyUiLanguage } from './i18n';
import { reloginState } from './ui';
import { hasUnsaved, unauthorizedAction } from './unsaved';
import { forgetClipboard } from './clipboard';

export const session = reactive({
  ready: false,
  installed: true,
  siteName: '' as string,
  version: '',
  user: null as User | null,
  frontends: [] as Frontend[],
  brandColor: 'green',
  /** Eigenes Logo/Favicon des Projekts (fertige Bild-Adressen); null = Elysium-CMS-Standard */
  /** Eigene Bereiche eingeschalteter Extensions (Menüpunkte unter „Erweiterungen“) */
  modules: [] as { extension: string; extensionTitle: string; key: string; label: string; icon: string; ai?: boolean }[],
  logoUrl: null as string | null,
  faviconUrl: null as string | null,
  languages: [{ code: 'de', name: 'Deutsch' }] as Language[],
  /** Mail-Versand eingerichtet und eingeschaltet – dann gibt es „Passwort vergessen?“ und Einladungen per E-Mail */
  mail: false,
});

const DEFAULT_FAVICON = { href: '/admin/favicon-32.png', type: 'image/png' };
const DEFAULT_TOUCH_ICON = '/admin/apple-touch-icon.png';

/** Logo & Favicon übernehmen; das Favicon wird direkt im Dokument getauscht (ohne Einstellung: Elysium-CMS-Standard). */
function applyBranding(logoUrl?: string | null, faviconUrl?: string | null) {
  session.logoUrl = logoUrl ?? null;
  session.faviconUrl = faviconUrl ?? null;
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (link) {
    link.type = faviconUrl ? 'image/png' : DEFAULT_FAVICON.type;
    link.href = faviconUrl ?? DEFAULT_FAVICON.href;
  }
  // Symbol beim Ablegen auf dem Home-Bildschirm (iOS/iPadOS): ebenfalls das eigene Favicon (der Server liefert es als 180×180-PNG)
  const touch = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
  if (touch) touch.href = faviconUrl ?? DEFAULT_TOUCH_ICON;
}

/**
 * Fragt den Server und wartet kurz, falls er gerade nicht antwortet (Neustart nach einem Update, kurzer Aussetzer):
 * Sonst gälte man beim Neuladen in genau diesem Moment als abgemeldet und landete auf der Anmeldeseite. Eine echte
 * Antwort – auch „nicht angemeldet“ – zählt sofort.
 */
async function patient<T>(get: () => Promise<T>): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await get();
    } catch (err) {
      const unreachable = err instanceof ApiError && (err.status === 0 || err.status >= 500);
      if (!unreachable || attempt >= 12) return null;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

export async function loadSession(force = false) {
  if (session.ready && !force) return;
  const meta = await patient(() =>
    http.get<{ installed: boolean; siteName: string | null; version: string; brandColor?: string; logoUrl?: string | null; faviconUrl?: string | null; mail?: boolean }>('/api/meta'),
  );
  session.brandColor = meta?.brandColor ?? 'green';
  applyBrand(session.brandColor);
  applyBranding(meta?.logoUrl, meta?.faviconUrl);
  session.installed = meta?.installed ?? true;
  session.siteName = meta?.siteName ?? '';
  session.version = meta?.version ?? '';
  session.mail = meta?.mail ?? false;
  session.user = null;
  if (session.installed) {
    const me = await patient(() => http.get<{ user: User }>('/api/auth/me'));
    session.user = me?.user ?? null;
    // Die Oberfläche folgt der Sprache, die diese Person gewählt hat – auch in einem neuen Browser
    applyUiLanguage(session.user?.uiLanguage);
    if (session.user) await loadSite();
  }
  session.ready = true;
}

export async function loadSite() {
  const site = await http
    .get<{ name: string; frontends: Frontend[]; brandColor?: string; languages?: Language[]; logoUrl?: string | null; faviconUrl?: string | null }>('/api/admin/site')
    .catch(() => null);
  if (site) {
    session.siteName = site.name;
    session.frontends = site.frontends;
    session.brandColor = site.brandColor ?? 'green';
    if (site.languages?.length) session.languages = site.languages;
    applyBrand(session.brandColor);
    applyBranding(site.logoUrl, site.faviconUrl);
  }
  await loadModules();
}

/** Menüpunkte der Extensions neu laden (nach Ein-/Ausschalten oder Anlegen) */
export async function loadModules() {
  session.modules = (await http.get<typeof session.modules>('/api/admin/modules').catch(() => null)) ?? [];
}

export function can(permission: string): boolean {
  const perms = session.user?.permissions ?? [];
  return perms.includes('*') || perms.includes(permission);
}

/**
 * Abmelden und die Oberfläche ganz neu laden: Was die Ansichten im Speicher halten (Listen, Gespräch mit der Hilfe,
 * Seiten), sieht die nächste Person an diesem Browser nicht. Die Zwischenablage für Elemente wird ebenfalls geleert.
 */
export async function logout() {
  await http.post('/api/auth/logout').catch(() => null);
  session.user = null;
  forgetClipboard();
  location.assign('/admin/login');
}

/** Anmeldeseite, danach zurück zur aktuellen Seite */
export function loginUrl(): string {
  const next = encodeURIComponent(location.pathname.replace(/^\/admin/, '') || '/');
  return `/admin/login?next=${next}`;
}

onUnauthorized(() => {
  const action = unauthorizedAction({
    loggedIn: !!session.user,
    unsaved: hasUnsaved(),
    asking: reloginState.open || Date.now() < reloginState.snoozedUntil,
  });
  // Ungespeicherte Änderungen: Seite bleiben lassen und erst neu anmelden lassen (ReloginHost)
  if (action === 'ask') reloginState.open = true;
  else if (action === 'login') {
    session.user = null;
    location.assign(loginUrl());
  }
});
