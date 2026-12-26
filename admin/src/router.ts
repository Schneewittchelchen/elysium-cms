import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import { can, loadSession, session } from './lib/session';
import { noteReload, sessionStore, staleAppAction } from './lib/stale-app';
import { toast } from './lib/ui';

declare module 'vue-router' {
  interface RouteMeta {
    public?: boolean;
    perm?: string;
    title?: string;
    treeBase?: string;
  }
}

const routes: RouteRecordRaw[] = [
  { path: '/install', name: 'install', component: () => import('./views/InstallView.vue'), meta: { public: true, title: 'Installation' } },
  { path: '/login', name: 'login', component: () => import('./views/LoginView.vue'), meta: { public: true, title: 'Anmelden' } },
  // Passwort setzen über einen Link aus einer Mail (Zurücksetzen bzw. Einladung) – auch wer schon angemeldet ist, kommt hierher
  { path: '/reset', name: 'reset', component: () => import('./views/LinkPasswordView.vue'), meta: { public: true, title: 'Passwort setzen' } },
  { path: '/invite', name: 'invite', component: () => import('./views/LinkPasswordView.vue'), meta: { public: true, title: 'Passwort setzen' } },
  {
    path: '/',
    component: () => import('./components/AppShell.vue'),
    children: [
      { path: '', name: 'dashboard', component: () => import('./views/DashboardView.vue'), meta: { title: 'Übersicht' } },
      { path: 'visits', name: 'visits', component: () => import('./views/VisitsView.vue'), meta: { perm: 'stats.view', title: 'Statistiken' } },
      {
        path: 'pages',
        component: () => import('./views/PagesLayout.vue'),
        meta: { perm: 'pages.view', title: 'Seiten' },
        children: [
          { path: '', name: 'pages', component: () => import('./views/PagesIndex.vue'), meta: { perm: 'pages.view', title: 'Seiten' } },
          { path: ':id(\\d+)', name: 'page', component: () => import('./views/PageEditor.vue'), meta: { perm: 'pages.view', title: 'Seite' } },
        ],
      },
      {
        path: 'visual',
        component: () => import('./views/PagesLayout.vue'),
        meta: { perm: 'pages.view', title: 'Visuell bearbeiten', treeBase: '/visual' },
        children: [
          { path: '', name: 'visual', component: () => import('./views/VisualIndex.vue'), meta: { perm: 'pages.view', title: 'Visuell bearbeiten', treeBase: '/visual' } },
          { path: ':id(\\d+)', name: 'visual-page', component: () => import('./views/VisualEditor.vue'), meta: { perm: 'pages.view', title: 'Visuell bearbeiten', treeBase: '/visual' } },
        ],
      },
      {
        path: 'records',
        component: () => import('./views/records/RecordsLayout.vue'),
        meta: { perm: 'pages.view', title: 'Datensätze' },
        children: [
          { path: ':type', name: 'records', component: () => import('./views/records/RecordList.vue'), meta: { perm: 'pages.view', title: 'Datensätze' } },
          // Neuer Eintrag: wird angelegt, dann öffnet sich der Editor (Ziel für Links wie „Neues Formular“)
          { path: ':type/new', name: 'record-new', component: () => import('./views/records/RecordCreate.vue'), meta: { perm: 'records.edit', title: 'Neuer Datensatz' } },
          { path: ':type/:id(\\d+)', name: 'record', component: () => import('./views/records/RecordEditor.vue'), meta: { perm: 'pages.view', title: 'Datensatz' } },
        ],
      },
      { path: 'content-types', name: 'content-types', component: () => import('./views/ContentTypesView.vue'), meta: { perm: 'contentTypes.manage', title: 'Inhaltstypen' } },
      { path: 'content-types/new', name: 'content-type-new', component: () => import('./views/ContentTypeEditor.vue'), meta: { ownInstance: true, perm: 'contentTypes.manage', title: 'Neuer Inhaltstyp' } },
      { path: 'content-types/:key', name: 'content-type', component: () => import('./views/ContentTypeEditor.vue'), meta: { ownInstance: true, perm: 'contentTypes.manage', title: 'Inhaltstyp' } },
      { path: 'redirects', name: 'redirects', component: () => import('./views/RedirectsView.vue'), meta: { perm: 'redirects.manage', title: 'Weiterleitungen' } },
      { path: 'library', name: 'library', component: () => import('./views/LibraryView.vue'), meta: { perm: 'pages.view', title: 'Vorlagen' } },
      { path: 'releases/:id(\\d+)?', name: 'releases', component: () => import('./views/ReleasesView.vue'), meta: { perm: 'pages.view', title: 'Veröffentlichungen' } },
      { path: 'qm', name: 'qm', component: () => import('./views/QualityView.vue'), meta: { perm: 'pages.view', title: 'Qualitätssicherung' } },
      { path: 'trash', name: 'trash', component: () => import('./views/TrashView.vue'), meta: { perm: 'pages.view', title: 'Papierkorb' } },
      { path: 'media', name: 'media', component: () => import('./views/MediaView.vue'), meta: { perm: 'media.view', title: 'Medien' } },
      { path: 'users', name: 'users', component: () => import('./views/UsersView.vue'), meta: { perm: 'users.manage', title: 'Benutzer' } },
      { path: 'roles', name: 'roles', component: () => import('./views/RolesView.vue'), meta: { perm: 'roles.manage', title: 'Rollen' } },
      { path: 'api', name: 'tokens', component: () => import('./views/TokensView.vue'), meta: { perm: 'tokens.manage', title: 'API' } },
      // Eigene Bereiche von Extensions (Rechte prüft der Server je Modul)
      { path: 'ext/:ext/:key', name: 'extension-module', component: () => import('./views/ExtensionModuleView.vue'), meta: { title: 'Erweiterung' } },
      { path: 'extensions', name: 'extensions', component: () => import('./views/ExtensionsView.vue'), meta: { perm: 'extensions.manage', title: 'Extensions' } },
      { path: 'ki', name: 'ai-settings', component: () => import('./views/AiSettingsView.vue'), meta: { perm: 'extensions.manage', title: 'KI' } },
      { path: 'settings', name: 'settings', component: () => import('./views/SettingsView.vue'), meta: { perm: 'settings.manage', title: 'Einstellungen' } },
      { path: 'settings/mail', name: 'mail-settings', component: () => import('./views/MailSettingsView.vue'), meta: { perm: 'settings.manage', title: 'E-Mail' } },
      { path: 'settings/update', name: 'update', component: () => import('./views/UpdateView.vue'), meta: { perm: 'settings.manage', title: 'Update' } },
      { path: 'activity', name: 'activity', component: () => import('./views/ActivityView.vue'), meta: { perm: 'audit.view', title: 'Aktivität' } },
      { path: 'account', name: 'account', component: () => import('./views/AccountView.vue'), meta: { title: 'Mein Konto' } },
      { path: 'docs/:chapter?', name: 'docs', component: () => import('./views/DocsView.vue'), meta: { title: 'Dokumentation' } },
      { path: 'assistant', name: 'assistant', component: () => import('./views/AssistantView.vue'), meta: { title: 'Hilfs-Assistent' } },
      { path: 'license', name: 'license', component: () => import('./views/LicenseView.vue'), meta: { title: 'Lizenz' } },
    ],
  },
  { path: '/:pathMatch(.*)*', redirect: '/' },
];

export const router = createRouter({
  history: createWebHistory('/admin/'),
  routes,
});

router.beforeEach(async (to) => {
  await loadSession();
  if (!session.installed) return to.name === 'install' ? true : { name: 'install', query: to.query };
  if (to.name === 'install') return { name: session.user ? 'dashboard' : 'login' };
  if (to.meta.public) return to.name === 'login' && session.user ? { name: 'dashboard' } : true;
  if (!session.user) return { name: 'login', query: { next: to.fullPath } };
  if (to.meta.perm && !can(to.meta.perm)) return { name: 'dashboard' };
  return true;
});

/** Zuletzt um Neuladen gebeten – Router und Vite melden denselben Fehler oft beide */
let askedAt = 0;
/** Neuladen läuft schon (ein zweiter Fehler derselben Ursache soll nicht mehr um Neuladen bitten) */
let reloading = false;

/**
 * Nach einem Update läuft ein schon offener Tab noch mit der alten Oberfläche; die Datei einer noch nicht geladenen
 * Ansicht gibt es dann nicht mehr. Statt eines Klicks ohne Wirkung: einmal mit der neuen Oberfläche neu laden
 * (`target`: direkt auf die gewünschte Seite, sonst die aktuelle; danach erscheint ein Hinweis, siehe main.ts).
 * Ging das gerade erst schief, wird um Neuladen von Hand gebeten. Nur im fertig gebauten Backend, nicht unter Vite.
 * Rückgabe: true, wenn neu geladen wird.
 */
export function recoverStaleApp(err: unknown, target?: string): boolean {
  if (reloading) return true;
  const action = staleAppAction(err, { prod: import.meta.env.PROD, store: sessionStore(), now: Date.now() });
  if (action === 'reload') {
    reloading = true;
    noteReload(sessionStore());
    if (target) location.assign(target);
    else location.reload();
    return true;
  }
  if (action === 'ask' && Date.now() - askedAt > 5_000) {
    askedAt = Date.now();
    toast.error('Bitte lade die Seite neu.');
  }
  return false;
}

router.onError((err, to) => {
  recoverStaleApp(err, router.resolve(to.fullPath).href);
});

router.afterEach((to) => {
  const site = session.siteName ? ` · ${session.siteName}` : '';
  document.title = `${to.meta.title ?? 'Elysium CMS'}${site} — Elysium CMS`;
});
