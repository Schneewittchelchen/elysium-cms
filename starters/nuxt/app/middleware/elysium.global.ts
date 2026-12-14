import { isPreview, loadPage } from '~/elysium/core';

/**
 * Lädt vor jeder Navigation die passende Seite aus dem CMS:
 * - nicht gefunden → Fehlerseite (außer in der Vorschau des Backends: dort kommen die Daten aus dem Editor – bis dahin
 *   ohne Zwischenspeicher und, siehe pages/[...slug].vue, mit noindex)
 * - die Seite liegt unter einer anderen Adresse → Browser-Adresse auf den neuen Pfad umstellen
 * - Weiterleitung auf eine andere Website → der Browser wird dorthin geschickt (nie serverseitig abgerufen)
 * - das CMS ist nicht erreichbar → Fehlerseite mit Status 503 (keine 404: die Seite kann es trotzdem geben)
 */
export default defineNuxtRouteMiddleware(async (to) => {
  const nuxtApp = useNuxtApp();
  const state = useElysiumState();
  // Beim Hydrieren liegen die Daten schon aus dem SSR-Payload vor
  if (import.meta.client && nuxtApp.isHydrating && state.value) return;

  // Je Navigation eine Nummer: Antwortet das CMS auf eine ältere Navigation später als auf eine neuere, zählt sie nicht mehr
  const latest = useState('elysium-navigation', () => 0);
  const ticket = ++latest.value;
  const result = await loadPage(useElysiumConfig(), to.path);
  if (ticket !== latest.value) return abortNavigation();
  if (result.kind === 'page') {
    state.value = result.data;
    return;
  }
  if (result.kind === 'redirect') {
    if (result.external) return navigateTo(result.to, { external: true, redirectCode: result.status });
    return navigateTo({ path: result.to, query: to.query, hash: to.hash }, { redirectCode: result.status, replace: true });
  }
  state.value = null;
  if (isPreview(to.query)) {
    // Die Seite wartet auf die Daten aus dem Editor – diese Antwort gehört in keinen Zwischenspeicher
    if (import.meta.server) useResponseHeader('cache-control').value = 'private, no-store';
    return;
  }
  if (result.kind === 'error') return abortNavigation(createError({ statusCode: 503, statusMessage: 'Gerade nicht erreichbar', fatal: true }));
  return abortNavigation(createError({ statusCode: 404, statusMessage: 'Seite nicht gefunden', fatal: true }));
});
