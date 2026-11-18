import { reactive } from 'vue';
import { http, onUnauthorized } from './api';
import type { Frontend, Language, User } from './types';
import { applyBrand } from './theme';

export const session = reactive({
  ready: false,
  installed: true,
  siteName: '' as string,
  version: '',
  user: null as User | null,
  frontends: [] as Frontend[],
  brandColor: 'green',
  languages: [{ code: 'de', name: 'Deutsch' }] as Language[],
});

export async function loadSession(force = false) {
  if (session.ready && !force) return;
  const meta = await http.get<{ installed: boolean; siteName: string | null; version: string; brandColor?: string }>('/api/meta').catch(() => null);
  session.brandColor = meta?.brandColor ?? 'green';
  applyBrand(session.brandColor);
  session.installed = meta?.installed ?? true;
  session.siteName = meta?.siteName ?? '';
  session.version = meta?.version ?? '';
  session.user = null;
  if (session.installed) {
    const me = await http.get<{ user: User }>('/api/auth/me').catch(() => null);
    session.user = me?.user ?? null;
    if (session.user) await loadSite();
  }
  session.ready = true;
}

export async function loadSite() {
  const site = await http.get<{ name: string; frontends: Frontend[]; brandColor?: string; languages?: Language[] }>('/api/admin/site').catch(() => null);
  if (site) {
    session.siteName = site.name;
    session.frontends = site.frontends;
    session.brandColor = site.brandColor ?? 'green';
    if (site.languages?.length) session.languages = site.languages;
    applyBrand(session.brandColor);
  }
}

export function can(permission: string): boolean {
  const perms = session.user?.permissions ?? [];
  return perms.includes('*') || perms.includes(permission);
}

export async function logout() {
  await http.post('/api/auth/logout').catch(() => null);
  session.user = null;
}

onUnauthorized(() => {
  if (session.user) {
    session.user = null;
    const next = encodeURIComponent(location.pathname.replace(/^\/admin/, '') || '/');
    location.assign(`/admin/login?next=${next}`);
  }
});
