import { createRouter, createWebHistory } from 'vue-router';
import { isCurrentUrl, isPreview, linkPageTarget, loadPage } from '@/elysium/core';
import { useElysiumConfig, useElysiumState } from '@/composables/elysium';
import Page from '@/pages/Page.vue';
import NotFound from '@/pages/NotFound.vue';

/**
 * Jede Adresse ist eine Seite aus dem CMS – es gibt nur eine Route für alles.
 * „not-found“ und „error“ haben dasselbe Muster und werden nur gezielt angesteuert: die Adresse im Browser bleibt,
 * gezeigt wird die Fehlerseite – 404, wenn das CMS die Seite nicht kennt, 503, wenn das CMS nicht erreichbar ist.
 */
export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/:slug(.*)*', name: 'page', component: Page },
    { path: '/:slug(.*)*', name: 'not-found', component: NotFound, props: { status: 404 }, meta: { errorPage: true } },
    { path: '/:slug(.*)*', name: 'error', component: NotFound, props: { status: 503 }, meta: { errorPage: true } },
  ],
  scrollBehavior(to, _from, saved) {
    if (saved) return saved;
    if (to.hash) return { el: to.hash };
    return { top: 0 };
  },
});

/** Zählt die Navigationen mit – so erkennt ein langsamer Abruf, dass inzwischen schon eine neuere Seite dran ist */
let ticket = 0;
export const currentTicket = () => ticket;

/**
 * Lädt vor jeder Navigation die passende Seite aus dem CMS:
 * - nicht gefunden → Fehlerseite (außer in der Vorschau des Backends: dort kommen die Daten aus dem Editor)
 * - CMS nicht erreichbar oder gestört → Fehlerseite „Etwas ist schiefgelaufen.“ (in der Vorschau ebenso warten)
 * - die Seite liegt unter einer anderen Adresse → Browser-Adresse auf den neuen Pfad umstellen
 * - Weiterleitung auf eine andere Website → der Browser wird dorthin geschickt
 */
router.beforeEach(async (to) => {
  // Die Fehlerseite selbst braucht keine Daten
  if (to.meta.errorPage) return;
  const state = useElysiumState();

  const mine = ++ticket;
  const result = await loadPage(useElysiumConfig(), to.path);
  // Inzwischen hat eine neuere Navigation begonnen – deren Seite gilt, diese hier darf nichts mehr überschreiben
  if (mine !== ticket) return false;

  if (result.kind === 'page') {
    // Eine Seite der Art „Link“, die wieder hierher führt, schickte den Browser endlos im Kreis – dafür die Fehlerseite
    const target = linkPageTarget(result.data);
    if (target && isCurrentUrl(target, new URL(to.fullPath, window.location.origin).href)) {
      state.value = null;
      return { name: 'not-found', params: to.params, query: to.query, hash: to.hash, replace: true };
    }
    state.value = result.data;
    return;
  }
  if (result.kind === 'redirect') {
    if (!result.external) return { path: result.to, query: to.query, hash: to.hash, replace: true };
    // Ohne Server kann die App keinen Statuscode senden – der Browser wird direkt weitergeschickt
    window.location.replace(result.to);
    return false;
  }
  state.value = null;
  if (isPreview(to.query)) return;
  return { name: result.kind === 'error' ? 'error' : 'not-found', params: to.params, query: to.query, hash: to.hash, replace: true };
});
